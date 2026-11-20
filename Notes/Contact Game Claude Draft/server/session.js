// One browser connection's run of rounds: who is at the table, who holds the word next,
// and how many words each player has found.

import {
  BOT_SECRET_MAX_LENGTH,
  BOT_SECRET_MIN_LENGTH,
  CLUE_WINDOW_SECONDS,
  CONTACT_BEAT_MS,
  COUNTDOWN_SECONDS,
  DEFAULT_DIFFICULTY,
  DEFENDER_REACTION_SECONDS,
  DIFFICULTIES,
  SECRET_MAX_LENGTH,
  SECRET_MIN_LENGTH,
} from "./config.js";
import { Game } from "./game.js";
import { isWord, sample } from "./words.js";

const YOU = { id: "you", name: "You", kind: "human" };

function checkSecret(raw) {
  const typed = String(raw ?? "").trim().toLowerCase();
  if (!/^[a-z]+$/.test(typed)) return { problem: "Use a single word, letters only." };
  if (typed.length < SECRET_MIN_LENGTH || typed.length > SECRET_MAX_LENGTH) {
    return { problem: `Pick a word of ${SECRET_MIN_LENGTH} to ${SECRET_MAX_LENGTH} letters.` };
  }
  if (!isWord(typed)) {
    return { problem: `"${typed}" is not in the game's dictionary. Try another word.` };
  }
  return { secret: typed };
}

export class Session {
  #send;
  #makeBots;
  #players = [];
  #tally = {};
  #usedSecrets = [];
  #round = 0;
  #difficulty = DEFAULT_DIFFICULTY;
  #game = null;
  // Who holds the word next, once a round is over and the next has not begun.
  #nextHolder = null;

  constructor({ send, makeBots }) {
    this.#send = send;
    this.#makeBots = makeBots;
  }

  handle(message) {
    switch (message?.type) {
      case "start":
        return this.#start(message);
      case "next_round":
        return this.#nextRound(message);
      case "quit":
        this.close();
        this.#game = null;
        this.#nextHolder = null;
        return;
      case "block":
        return this.#game?.block(message.text);
      case "contact":
        return this.#game?.contact(message.text);
      case "sit_out":
        return this.#game?.sitOut();
      case "clue":
        return this.#game?.clue({ word: message.word, clue: message.clue });
      case "skip_clue":
        return this.#game?.skipClue();
      case "guess_secret":
        return this.#game?.guessSecret(message.text);
      case "pass_guess":
        return this.#game?.passGuess();
      case "next":
        return this.#game?.next();
    }
  }

  close() {
    this.#game?.abort();
  }

  // A fresh table. `holder` says whether the person or a bot holds the first word.
  #start({ holder, secret, difficulty }) {
    let word = null;
    if (holder !== "bot") {
      const checked = checkSecret(secret);
      if (checked.problem) return this.#send({ type: "setup_error", message: checked.problem });
      word = checked.secret;
    }
    this.close();
    this.#players = [YOU, ...this.#makeBots()];
    this.#tally = {};
    this.#usedSecrets = [];
    this.#round = 0;
    this.#difficulty = Object.hasOwn(DIFFICULTIES, difficulty) ? difficulty : DEFAULT_DIFFICULTY;
    const [someBot] = sample(this.#players.slice(1), 1);
    this.#beginRound(word ? YOU.id : someBot.id, word);
  }

  // The round is over and whoever found the word holds the next one.
  #nextRound({ secret }) {
    if (!this.#nextHolder) return;
    let word = null;
    if (this.#nextHolder === YOU.id) {
      const checked = checkSecret(secret);
      if (checked.problem) return this.#send({ type: "setup_error", message: checked.problem });
      if (this.#usedSecrets.includes(checked.secret)) {
        return this.#send({ type: "setup_error", message: "That word has been used already. Pick another." });
      }
      word = checked.secret;
    }
    this.#beginRound(this.#nextHolder, word);
  }

  #beginRound(defenderId, secret) {
    this.#nextHolder = null;
    this.#round += 1;
    const { reaction } = DIFFICULTIES[this.#difficulty];
    const inMilliseconds = ([soonest, latest]) => [soonest * reaction * 1000, latest * reaction * 1000];
    this.#game = new Game({
      players: this.#players,
      defenderId,
      secret,
      difficulty: this.#difficulty,
      round: this.#round,
      tally: this.#tally,
      usedSecrets: this.#usedSecrets,
      timing: {
        countdownMs: COUNTDOWN_SECONDS * 1000,
        contactBeatMs: CONTACT_BEAT_MS,
        clueWindowMs: CLUE_WINDOW_SECONDS * 1000,
        reactionMs: Object.fromEntries(
          Object.entries(DEFENDER_REACTION_SECONDS).map(([level, range]) => [level, inMilliseconds(range)]),
        ),
        secretLength: { min: BOT_SECRET_MIN_LENGTH, max: BOT_SECRET_MAX_LENGTH },
      },
      emit: this.#send,
      onOver: ({ winner }, word) => {
        this.#tally[winner] = (this.#tally[winner] ?? 0) + 1;
        this.#usedSecrets.push(word);
        this.#nextHolder = winner;
      },
    });
    this.#game.start();
  }
}
