// One round of Contact: a player holding a secret word against the other three, the seekers.
//
// The round owns the rules and the clock and knows nothing about sockets or models. A bot
// at the table is an object with five methods (see bots/moves.js). The one person at the
// table has none: their moves arrive through the methods at the top of this class, and
// everything the round has to say to them goes out through `emit`.

import { setTimeout as sleep } from "node:timers/promises";
import { FatalBotError } from "./errors.js";
import { isBlock, namesSecret, normalize, sameWord } from "./match.js";
import { isWord, randomWord } from "./words.js";

const CONFIDENCE = { certain: 3, likely: 2, longshot: 1, no_idea: 0 };
// A seeker this sure calls contact at once instead of waiting to hear from the others.
const SURE = CONFIDENCE.likely;
const CLUE_ATTEMPTS = 2;
const SECRET_ATTEMPTS = 2;
const MAX_CLUE_LENGTH = 240;
// A bot's secret comes from words at least this common, so a person stands a chance.
const SECRET_TIER = 35;
// After these outcomes every seeker gets a guess at the secret word.
const OPENS_GUESSING = new Set(["blocked", "contact"]);

function deferred() {
  let resolve;
  const promise = new Promise((done) => (resolve = done));
  return { promise, resolve };
}

// What the bots call a player. The person's own screen says "You"; the bots need a name.
function tableName(player) {
  return player.kind === "human" ? "the human" : player.name;
}

function clueLeaks(clue, word) {
  const tokens = clue.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  return tokens.some(
    (token) => sameWord(token, word) || (word.length >= 4 && token.includes(word)),
  );
}

export class Game {
  #players;
  #human;
  #defender;
  #seekers;
  #secret;
  #difficulty;
  #round;
  #tally;
  #usedSecrets;
  #emit;
  #onOver;
  #countdownMs;
  #contactBeatMs;
  #clueWindowMs;
  #reactionMs;
  #secretLength;

  #abort = new AbortController();
  #phase = "picking";
  #revealed = 1;
  #turnCount = 0;
  #turn = null;
  #history = [];
  #eliminated = new Set();
  #statuses = new Map();
  #result = null;

  // What is said only at the end of a turn stays out of `#turn`, and so out of every
  // published state, until then: the clued word and the words of those who called contact.
  #word = null;
  #contactWords = new Map();
  // What the person has put in this turn. Published, but only ever to them.
  #mine = {};
  #turnAbort = null;
  #pendingClue = null;
  #advance = null;

  // Hooks for the person's moves, set while the round is waiting on one.
  #awaitingClue = null;
  #awaitingGuess = null;
  #attemptBlock = null;
  #humanContact = null;

  // `players` is the table in seating order. `secret` is given when a person holds the
  // word; a bot chooses its own once the round starts. `tally` and `usedSecrets` belong to
  // the session and are only read here.
  constructor({ players, defenderId, secret = null, difficulty, round, tally, usedSecrets, timing, emit, onOver }) {
    this.#players = players;
    this.#human = players.find((player) => player.kind === "human");
    const seat = players.findIndex((player) => player.id === defenderId);
    this.#defender = players[seat];
    // Clues go round the table starting with the player after the holder.
    this.#seekers = players.slice(seat + 1).concat(players.slice(0, seat));
    this.#secret = secret;
    this.#difficulty = difficulty;
    this.#round = round;
    this.#tally = tally;
    this.#usedSecrets = usedSecrets;
    this.#emit = emit;
    this.#onOver = onOver;
    this.#countdownMs = timing.countdownMs;
    this.#contactBeatMs = timing.contactBeatMs;
    this.#clueWindowMs = timing.clueWindowMs;
    this.#reactionMs = timing.reactionMs;
    this.#secretLength = timing.secretLength;
  }

  get prefix() {
    return this.#secret.slice(0, this.#revealed);
  }

  start() {
    this.#run();
  }

  abort() {
    this.#abort.abort();
  }

  // The person is ready for the next clue.
  next() {
    if (this.#phase === "reveal") this.#advance.resolve();
  }

  // The person, holding the word, tries to name the clued word.
  block(text) {
    const open = this.#phase === "clue" || this.#phase === "countdown";
    if (!open || !this.#attemptBlock) return;
    if (this.#phase === "countdown" && Date.now() > this.#turn.deadline) return;
    const typed = normalize(text);
    if (!typed) return;
    const result = this.#attemptBlock(typed);
    if (result) this.#emit({ type: "block_result", text: typed, result });
  }

  // The person, seeking, calls contact on someone else's clue or joins one already called.
  contact(text) {
    const open = this.#phase === "clue" || this.#phase === "countdown";
    if (!open || !this.#humanContact || this.#mine.word !== undefined) return;
    const typed = normalize(text);
    if (!typed) return;
    if (!typed.startsWith(this.prefix)) {
      this.#emit({ type: "input_error", message: `It has to start with ${this.prefix.toUpperCase()}.` });
      return;
    }
    this.#mine.word = typed;
    this.#humanContact.call(typed);
  }

  // The person, seeking, has no answer for this clue.
  sitOut() {
    if (this.#phase !== "clue" || !this.#humanContact || this.#mine.word !== undefined) return;
    this.#mine.satOut = true;
    this.#humanContact.sitOut();
    this.#publish();
  }

  // The person gives a clue on their turn, or skips it.
  clue(proposal) {
    if (this.#phase === "compose") this.#awaitingClue?.resolve(proposal);
  }

  skipClue() {
    if (this.#phase === "compose") this.#awaitingClue?.resolve(null);
  }

  // The person's one guess at the secret word, or their pass.
  guessSecret(text) {
    if (this.#phase !== "guessing" || !this.#awaitingGuess || this.#mine.guess !== undefined) return;
    const typed = normalize(text);
    if (!typed) return;
    if (!typed.startsWith(this.prefix)) {
      this.#emit({ type: "input_error", message: `It has to start with ${this.prefix.toUpperCase()}.` });
      return;
    }
    this.#mine.guess = typed;
    this.#awaitingGuess.resolve(typed);
  }

  passGuess() {
    if (this.#phase !== "guessing" || !this.#awaitingGuess || this.#mine.guess !== undefined) return;
    this.#mine.guess = null;
    this.#awaitingGuess.resolve(null);
  }

  // Everything the person may see. The secret is in here only while they hold it, or once
  // the round is over.
  view() {
    const holding = this.#defender === this.#human;
    return {
      phase: this.#phase,
      round: this.#round,
      difficulty: this.#difficulty,
      you: this.#human.id,
      role: holding ? "defender" : "seeker",
      defender: this.#defender.id,
      secret: holding || this.#phase === "over" ? this.#secret : null,
      prefix: this.#secret ? this.prefix : "",
      countdownSeconds: this.#countdownMs / 1000,
      players: this.#players.map((player) => ({
        id: player.id,
        name: player.name,
        kind: player.kind,
        model: player.model ?? null,
        status: this.#statuses.get(player.id) ?? "idle",
        found: this.#tally[player.id] ?? 0,
      })),
      turn: this.#turn && { ...this.#turn, mine: { ...this.#mine } },
      history: this.#history,
      result: this.#result,
      serverNow: Date.now(),
    };
  }

  async #run() {
    try {
      await this.#chooseSecret();
      while (!this.#result) {
        await this.#playTurn();
        if (this.#result) break;
        await this.#advance.promise;
      }
    } catch (error) {
      if (this.#abort.signal.aborted) return;
      const fatal = error instanceof FatalBotError;
      if (!fatal) console.error(error);
      this.#emit({
        type: "error",
        message: fatal ? error.message : "Something went wrong while running the game.",
      });
    }
  }

  // A bot holding the word chooses it. It is handed a starting letter so that rounds vary.
  async #chooseSecret() {
    if (this.#secret) return;
    const holder = this.#defender;
    this.#phase = "picking";
    this.#setStatuses({ [holder.id]: "picking" });
    this.#publish();

    const { min, max } = this.#secretLength;
    const fits = { maxTier: SECRET_TIER, minLength: min, maxLength: max };
    const letter = randomWord(fits)[0];
    let feedback = null;
    for (let attempt = 0; attempt < SECRET_ATTEMPTS; attempt++) {
      const answer = await holder.pickSecret(this.#tableFor(holder), {
        signal: this.#abort.signal,
        letter,
        avoid: this.#usedSecrets,
        feedback,
      });
      if (!answer) break;
      const word = normalize(answer.word);
      if (!isWord(word)) feedback = `"${word}" is not in the game's dictionary.`;
      else if (word.length < min || word.length > max) feedback = `"${word}" is not ${min} to ${max} letters long.`;
      else if (!word.startsWith(letter)) feedback = `"${word}" does not start with "${letter}".`;
      else if (this.#usedSecrets.includes(word)) feedback = `"${word}" has been used already.`;
      else {
        this.#secret = word;
        return;
      }
    }
    // The bot could not settle on a usable word, so the dictionary picks one for it.
    this.#secret =
      randomWord({ ...fits, prefix: letter, except: this.#usedSecrets }) ?? randomWord({ ...fits, prefix: letter });
  }

  async #playTurn() {
    const giver = this.#seekers[this.#turnCount % this.#seekers.length];
    const others = this.#seekers.filter((seeker) => seeker !== giver);
    this.#turnCount += 1;
    this.#word = null;
    this.#contactWords = new Map();
    this.#mine = {};
    this.#turn = {
      n: this.#turnCount,
      giver: giver.id,
      clue: null,
      contactors: [],
      deadline: null,
      misses: [],
      outcome: null,
      guesses: null,
    };
    this.#turnAbort = new AbortController();
    const signal = AbortSignal.any([this.#abort.signal, this.#turnAbort.signal]);
    this.#phase = giver.kind === "human" ? "compose" : "thinking";
    this.#setStatuses({ [giver.id]: "cluing" });
    this.#publish();

    const proposal = await this.#clueFrom(giver);
    let outcome = "pass";
    if (proposal) {
      // The clue is out. From here the holder may block at any moment.
      this.#word = proposal.word;
      this.#turn.clue = proposal.clue;
      if (giver === this.#human) this.#mine.word = proposal.word;
      this.#phase = "clue";
      this.#setStatuses({
        [giver.id]: "clued",
        ...Object.fromEntries(others.filter((seeker) => seeker.kind === "bot").map((bot) => [bot.id, "thinking"])),
      });
      this.#publish();
      outcome = await this.#contest(giver, others, signal);
    }

    this.#settle(outcome, giver);
    if (!this.#result && OPENS_GUESSING.has(outcome)) await this.#guessWindow(giver, outcome);

    this.#setStatuses({});
    if (this.#result) {
      this.#phase = "over";
      this.#onOver?.(this.#result, this.#secret);
    } else {
      this.#phase = "reveal";
      this.#advance = deferred();
      this.#prepareNextClue();
    }
    this.#publish();
  }

  // Runs a clue from the moment it is shown until it is blocked, the countdown ends, or
  // nobody takes it up. Resolves with the outcome.
  #contest(giver, others, signal) {
    const turn = this.#turn;
    return new Promise((resolve, reject) => {
      let open = true;
      const finish = (outcome) => {
        if (!open) return;
        open = false;
        resolve(outcome);
      };
      const fail = (error) => {
        if (!open) return;
        open = false;
        reject(error);
      };

      // The holder's attempts to name the word. A person's typing is forgiven its slips.
      const attempt = (typed, forgiving) => {
        if (!open) return null;
        const names = forgiving ? isBlock(typed, this.#word) : sameWord(typed, this.#word);
        // "It's not CASTLE" is no defence when the word is CASTLE.
        if (typed === this.#secret || (names && this.#word === this.#secret)) return "own_secret";
        if (names) {
          turn.blockedWith = typed;
          finish("blocked");
          return "blocked";
        }
        // A wrong answer still tells the table one word the secret is not.
        if (isWord(typed) && typed.startsWith(this.prefix)) this.#eliminated.add(typed);
        if (!turn.misses.includes(typed)) turn.misses.push(typed);
        this.#publish();
        return "wrong";
      };
      if (this.#defender === this.#human) {
        this.#attemptBlock = (typed) => attempt(typed, true);
      } else {
        this.#botBlock(giver, signal)
          .then((word) => word && attempt(word, false))
          .catch(fail);
      }

      // Calling contact. The first call starts the clock; later ones join it.
      const call = (seeker, word) => {
        this.#contactWords.set(seeker.id, word);
        turn.contactors.push(seeker.id);
        if (!turn.deadline) {
          turn.deadline = Date.now() + this.#countdownMs;
          this.#phase = "countdown";
          sleep(this.#countdownMs, undefined, { signal })
            .then(() => finish(this.#matched().length ? "contact" : "mismatch"))
            .catch(fail);
        }
        this.#statuses.set(seeker.id, "contact");
        this.#publish();
      };

      let unanswered = others.length;
      let longshot = null;
      // Once every other seeker has answered and none was sure, the best long shot takes
      // it. With no guess at all, the clue is dropped.
      const answered = () => {
        unanswered -= 1;
        if (unanswered > 0 || turn.deadline || !open) return;
        if (longshot) call(longshot.seeker, longshot.word);
        else finish("no_contact");
      };

      for (const bot of others.filter((seeker) => seeker.kind === "bot")) {
        Promise.all([this.#askGuess(bot, giver, signal), sleep(this.#contactBeatMs, undefined, { signal })])
          .then(([offer]) => {
            if (!open) return;
            if (offer?.rank >= SURE) {
              call(bot, offer.word);
            } else {
              if (offer && offer.rank > (longshot?.rank ?? 0)) longshot = { seeker: bot, word: offer.word, rank: offer.rank };
              this.#statuses.set(bot.id, "idle");
              this.#publish();
            }
            answered();
          })
          .catch(fail);
      }

      if (others.includes(this.#human)) {
        let done = false;
        const settle = () => {
          if (done) return;
          done = true;
          answered();
        };
        this.#humanContact = {
          call: (word) => {
            if (!open) return;
            call(this.#human, word);
            settle();
          },
          sitOut: () => open && settle(),
        };
        // A person gets this long to call contact on a clue nobody else is sure of.
        sleep(this.#clueWindowMs, undefined, { signal })
          .then(() => this.#humanContact?.sitOut())
          .catch(fail);
      }
    });
  }

  // The seekers who called contact and have the clue-giver's word.
  #matched() {
    return [...this.#contactWords]
      .filter(([id, said]) => (id === this.#human.id ? isBlock(said, this.#word) : sameWord(said, this.#word)))
      .map(([id]) => id);
  }

  // A bot holding the word gets one answer per clue, on a person's clock. Resolves with
  // the word once it is time to say it, or null if it has nothing it is willing to say.
  async #botBlock(giver, signal) {
    const started = Date.now();
    const answer = await this.#defender.defend(
      this.#tableFor(this.#defender),
      { giver: tableName(giver), clue: this.#turn.clue },
      { signal },
    );
    const word = normalize(answer?.word);
    const range = this.#reactionMs[answer?.confidence];
    if (!word || !range || !word.startsWith(this.prefix)) return null;
    const [soonest, latest] = range;
    const wait = soonest + Math.random() * (latest - soonest) - (Date.now() - started);
    if (wait > 0) await sleep(wait, undefined, { signal });
    return word;
  }

  // Closes the turn: what was hidden is now said aloud, and its consequences applied.
  #settle(outcome, giver) {
    const turn = this.#turn;
    if (turn.deadline) turn.msLeft = Math.max(0, turn.deadline - Date.now());
    turn.matched = this.#matched();
    this.#turnAbort.abort();
    this.#attemptBlock = null;
    this.#humanContact = null;
    turn.outcome = outcome;
    turn.word = this.#word;
    turn.contactWords = Object.fromEntries(this.#contactWords);

    if (outcome === "blocked") {
      this.#eliminated.add(this.#word);
    } else if (outcome === "contact") {
      if (this.#word === this.#secret) {
        this.#result = { winner: giver.id, reason: "contact" };
      } else {
        this.#eliminated.add(this.#word);
        this.#revealed += 1;
        turn.revealedLetter = this.#secret[this.#revealed - 1];
        if (this.#revealed >= this.#secret.length) this.#result = { winner: giver.id, reason: "revealed" };
      }
    }
    this.#history.push(turn);
  }

  // Every seeker gets one guess at the secret, all at once. If more than one is right,
  // the seeker whose clue opened the window is heard first, then the rest in turn order.
  async #guessWindow(giver, opened) {
    const turn = this.#turn;
    const first = this.#seekers.indexOf(giver);
    const order = this.#seekers.map((_, offset) => this.#seekers[(first + offset) % this.#seekers.length]);
    this.#phase = "guessing";
    this.#setStatuses(Object.fromEntries(order.map((seeker) => [seeker.id, "guessing"])));
    this.#publish();

    const words = await Promise.all(order.map((seeker) => this.#secretGuessFrom(seeker, opened)));
    turn.guesses = order.map((seeker, index) => {
      const word = words[index];
      return { player: seeker.id, word, correct: namesSecret(word, this.#secret, { forgiving: seeker === this.#human }) };
    });
    for (const { word, correct } of turn.guesses) {
      if (word && !correct && isWord(word)) this.#eliminated.add(word);
    }
    const winner = turn.guesses.find((guess) => guess.correct);
    if (winner) this.#result = { winner: winner.player, reason: "guessed" };
  }

  // Resolves with the seeker's guess at the secret, or null if they pass.
  async #secretGuessFrom(seeker, opened) {
    let word;
    if (seeker === this.#human) {
      this.#awaitingGuess = deferred();
      word = await this.#awaitingGuess.promise;
      this.#awaitingGuess = null;
    } else {
      const answer = await seeker.guessSecret(this.#tableFor(seeker), { opened }, { signal: this.#abort.signal });
      word = normalize(answer?.word);
      if (!word.startsWith(this.prefix) || this.#eliminated.has(word)) word = null;
    }
    this.#statuses.set(seeker.id, "guessed");
    this.#publish();
    return word || null;
  }

  async #clueFrom(giver) {
    if (giver.kind === "bot") return this.#takeClue(giver);
    // A person: wait for their clue, handing it back with the reason until it is in order.
    for (;;) {
      this.#awaitingClue = deferred();
      const proposal = await this.#awaitingClue.promise;
      this.#awaitingClue = null;
      if (!proposal) return null;
      const problem = this.#clueProblem(proposal);
      if (!problem) return { word: normalize(proposal.word), clue: String(proposal.clue).trim() };
      this.#emit({ type: "clue_error", message: problem });
    }
  }

  // Have the next clue written while the person reads this turn's result.
  #prepareNextClue() {
    const giver = this.#seekers[this.#turnCount % this.#seekers.length];
    if (giver.kind !== "bot") return;
    this.#pendingClue = {
      giver,
      settled: this.#requestClue(giver).then(
        (value) => ({ value }),
        (error) => ({ error }),
      ),
    };
  }

  async #takeClue(giver) {
    const pending = this.#pendingClue;
    this.#pendingClue = null;
    if (pending?.giver !== giver) return this.#requestClue(giver);
    const { value, error } = await pending.settled;
    if (error) throw error;
    return value;
  }

  // Ask a bot for a clue, sending it back once with the reason if it breaks the rules.
  async #requestClue(giver) {
    const signal = this.#abort.signal;
    let feedback = null;
    for (let attempt = 0; attempt < CLUE_ATTEMPTS; attempt++) {
      const proposal = await giver.giveClue(this.#tableFor(giver), { signal, feedback });
      if (!proposal) return null;
      feedback = this.#clueProblem(proposal);
      if (!feedback) return { word: normalize(proposal.word), clue: proposal.clue.trim() };
    }
    return null;
  }

  #clueProblem({ word: rawWord, clue: rawClue }) {
    const prefix = this.prefix;
    const typed = String(rawWord ?? "").trim().toLowerCase();
    const word = normalize(typed);
    const clue = String(rawClue ?? "").trim();
    if (!word || word !== typed) return `"${typed}" is not a single word made only of letters.`;
    if (!word.startsWith(prefix)) return `"${word}" does not start with "${prefix}".`;
    if (this.#eliminated.has(word)) return `"${word}" has already been ruled out.`;
    if (!clue) return "The clue was empty.";
    if (clue.length > MAX_CLUE_LENGTH) return "The clue was too long.";
    if (clueLeaks(clue, word)) return `The clue gives "${word}" away by using it or a form of it.`;
    return null;
  }

  async #askGuess(bot, giver, signal) {
    const guess = await bot.guess(this.#tableFor(bot), { giver: tableName(giver), clue: this.#turn.clue }, { signal });
    const word = normalize(guess?.word);
    const rank = CONFIDENCE[guess?.confidence] ?? 0;
    if (!rank || !word.startsWith(this.prefix)) return null;
    return { word, rank };
  }

  // What a bot is allowed to know: who is who, the prefix, and everything said aloud so
  // far. Only the holder is given the secret.
  #tableFor(bot) {
    const labelOf = (id) => tableName(this.#players.find((player) => player.id === id));
    const describe = (player) => ({ name: tableName(player), person: player.kind === "human" });
    return {
      role: bot === this.#defender ? "defender" : "seeker",
      defender: describe(this.#defender),
      seekers: this.#seekers.map(describe),
      prefix: this.#secret ? this.prefix : "",
      difficulty: this.#difficulty,
      secret: bot === this.#defender ? this.#secret : undefined,
      history: this.#history.map((turn) => ({
        n: turn.n,
        giver: labelOf(turn.giver),
        clue: turn.clue,
        word: turn.word,
        outcome: turn.outcome,
        contactors: turn.contactors.map(labelOf),
        said: Object.entries(turn.contactWords).map(([id, word]) => ({ name: labelOf(id), word })),
        revealedLetter: turn.revealedLetter,
        guesses: (turn.guesses ?? [])
          .filter((guess) => guess.word)
          .map((guess) => ({ name: labelOf(guess.player), word: guess.word })),
      })),
      eliminated: [...this.#eliminated],
    };
  }

  #setStatuses(statuses) {
    this.#statuses = new Map(Object.entries(statuses));
  }

  #publish() {
    this.#emit({ type: "state", state: this.view() });
  }
}
