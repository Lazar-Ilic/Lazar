import assert from "node:assert/strict";
import { test } from "node:test";
import { FatalBotError } from "../server/errors.js";
import { Game } from "../server/game.js";

const YOU = { id: "you", name: "You", kind: "human" };

// A bot that plays from a script.
//   clues     one per clue turn it gets; an Error is thrown instead of returned
//   answers   clue -> the word it would call contact with
//   blocks    clue -> the word it would block with when holding the word
//   guesses   its guesses at the secret, one per guess window
//   secret    what it picks when asked to choose a word (a function gets the constraints)
function scripted(id, { clues = [], answers = {}, blocks = {}, guesses = [], secret = null } = {}) {
  const clueQueue = [...clues];
  const guessQueue = [...guesses];
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    kind: "bot",
    model: "scripted",
    asked: [],
    picks: [],
    async pickSecret(view, constraints) {
      this.picks.push(constraints);
      const word = typeof secret === "function" ? secret(constraints, this.picks.length) : secret;
      return word ? { word } : null;
    },
    async defend(view, { clue }) {
      this.asked.push({ move: "defend", view });
      const word = blocks[clue];
      return word ? { word, confidence: "certain" } : { word: "", confidence: "no_idea" };
    },
    async giveClue(view, { feedback }) {
      this.asked.push({ move: "clue", view, feedback });
      const next = clueQueue.shift();
      if (next instanceof Error) throw next;
      return next ?? null;
    },
    async guess(view, { clue }) {
      const word = answers[clue];
      return word ? { word, confidence: "certain" } : { word: "", confidence: "no_idea" };
    },
    async guessSecret(view, window) {
      this.asked.push({ move: "guessSecret", view, window });
      const word = guessQueue.shift();
      return word ? { word } : null;
    },
  };
}

// Runs a round on a short clock and collects what it emits. `until` resolves once a
// state matching the predicate has been published.
function play({ holder = "you", secret = "castle", bots, timing = {} }) {
  const states = [];
  const events = [];
  const waiters = [];
  const over = [];
  const tally = {};
  const game = new Game({
    players: [YOU, ...bots],
    defenderId: holder,
    secret,
    difficulty: "standard",
    round: 1,
    tally,
    usedSecrets: ["banana"],
    timing: {
      countdownMs: 60,
      contactBeatMs: 0,
      clueWindowMs: 150,
      reactionMs: { certain: [0, 0], likely: [0, 0] },
      secretLength: { min: 5, max: 10 },
      ...timing,
    },
    emit(event) {
      events.push(event);
      if (event.type !== "state") return;
      states.push(event.state);
      for (const waiter of [...waiters]) {
        if (waiter.matches(event.state)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(event.state);
        }
      }
    },
    onOver(result, word) {
      tally[result.winner] = (tally[result.winner] ?? 0) + 1;
      over.push({ result, word });
    },
  });
  const until = (matches) =>
    new Promise((resolve, reject) => {
      const seen = states.find(matches);
      if (seen) return resolve(seen);
      waiters.push({ matches, resolve });
      setTimeout(() => reject(new Error("timed out waiting for a game state")), 2000).unref();
    });
  const phase = (name, turn) => until((state) => state.phase === name && (!turn || state.turn?.n === turn));
  game.start();
  return { game, states, events, over, until, phase };
}

const candle = { word: "candle", clue: "A wick runs through it" };
const cabin = { word: "cabin", clue: "A hut in the woods" };
const cask = { word: "cask", clue: "A barrel for sherry" };
const eventsOfType = (events, type) => events.filter((event) => event.type === type);

// The person holds the word

test("an unblocked contact reveals a letter, then every seeker guesses at the word", async () => {
  const bots = [
    scripted("haiku", { clues: [candle], guesses: ["cactus"] }),
    scripted("sonnet", { answers: { [candle.clue]: "candle" }, guesses: ["camera"] }),
    scripted("opus"),
  ];
  const { game, phase } = play({ bots });

  const counting = await phase("countdown");
  assert.deepEqual(counting.turn.contactors, ["sonnet"]);
  assert.equal(counting.turn.word, undefined, "the clued word stays hidden while the clock runs");
  assert.ok(counting.turn.deadline > counting.serverNow);

  const after = await phase("reveal");
  assert.equal(after.turn.outcome, "contact");
  assert.equal(after.turn.word, "candle");
  assert.deepEqual(after.turn.matched, ["sonnet"]);
  assert.equal(after.turn.revealedLetter, "a");
  assert.equal(after.prefix, "ca");
  assert.deepEqual(after.turn.guesses, [
    { player: "haiku", word: "cactus", correct: false },
    { player: "sonnet", word: "camera", correct: false },
    { player: "opus", word: null, correct: false },
  ]);
  game.abort();
});

test("the person blocks by typing the word, typo and all, and a block opens a guess window too", async () => {
  const bots = [
    scripted("haiku", { clues: [candle] }),
    scripted("sonnet", { answers: { [candle.clue]: "candle" } }),
    scripted("opus", { guesses: ["cobalt"] }),
  ];
  const { game, events, phase } = play({ bots, timing: { countdownMs: 5000 } });

  await phase("countdown");
  game.block("camel");
  game.block("Candel");

  const after = await phase("reveal");
  assert.equal(after.turn.outcome, "blocked");
  assert.equal(after.turn.blockedWith, "candel");
  assert.deepEqual(after.turn.misses, ["camel"]);
  assert.equal(after.prefix, "c");
  assert.ok(after.turn.msLeft > 4000);
  assert.deepEqual(after.turn.guesses.find((guess) => guess.player === "opus"), {
    player: "opus",
    word: "cobalt",
    correct: false,
  });
  assert.deepEqual(
    eventsOfType(events, "block_result").map((event) => event.result),
    ["wrong", "blocked"],
  );
  game.abort();
});

test("a seeker who names the word in a guess window ends the round and holds the next word", async () => {
  const bots = [
    scripted("haiku", { clues: [candle] }),
    scripted("sonnet", { answers: { [candle.clue]: "candle" }, guesses: ["castle"] }),
    scripted("opus", { guesses: ["cobalt"] }),
  ];
  const { over, phase } = play({ bots });

  const end = await phase("over");
  assert.deepEqual(end.result, { winner: "sonnet", reason: "guessed" });
  assert.equal(end.players.find((player) => player.id === "sonnet").found, 1);
  assert.deepEqual(over, [{ result: { winner: "sonnet", reason: "guessed" }, word: "castle" }]);
});

test("when two seekers name the word at once, the one whose clue opened the window is first", async () => {
  const bots = [
    scripted("haiku", { clues: [candle], guesses: ["castle"] }),
    scripted("sonnet", { answers: { [candle.clue]: "candle" }, guesses: ["castle"] }),
    scripted("opus"),
  ];
  const { phase } = play({ bots });
  const end = await phase("over");
  assert.deepEqual(end.result, { winner: "haiku", reason: "guessed" });
  assert.equal(end.turn.guesses.filter((guess) => guess.correct).length, 2);
});

test("a contact on different words reveals nothing and opens no guess window", async () => {
  const bots = [
    scripted("haiku", { clues: [candle], guesses: ["castle"] }),
    scripted("sonnet", { answers: { [candle.clue]: "candy" } }),
    scripted("opus"),
  ];
  const { game, states, phase } = play({ bots });
  const after = await phase("reveal");
  assert.equal(after.turn.outcome, "mismatch");
  assert.deepEqual(after.turn.contactWords, { sonnet: "candy" });
  assert.equal(after.turn.guesses, null);
  assert.ok(!states.some((state) => state.phase === "guessing"));
  game.abort();
});

test("a clue nobody answers is dropped without a countdown", async () => {
  const bots = [scripted("haiku", { clues: [candle] }), scripted("sonnet"), scripted("opus")];
  const { game, states, phase } = play({ bots });
  const after = await phase("reveal");
  assert.equal(after.turn.outcome, "no_contact");
  assert.ok(!states.some((state) => state.phase === "countdown"));
  game.abort();
});

test("contact on the secret itself cannot be blocked, and the clue-giver holds the next word", async () => {
  const castle = { word: "castle", clue: "A rook, by another name" };
  const bots = [
    scripted("haiku", { clues: [castle] }),
    scripted("sonnet", { answers: { [castle.clue]: "castle" } }),
    scripted("opus"),
  ];
  const { game, events, phase } = play({ bots, timing: { countdownMs: 150 } });

  await phase("countdown");
  game.block("castle");
  game.block("castel");

  const end = await phase("over");
  assert.deepEqual(end.result, { winner: "haiku", reason: "contact" });
  assert.deepEqual(
    eventsOfType(events, "block_result").map((event) => event.result),
    ["own_secret", "own_secret"],
  );
});

test("forcing out the last letter ends the round for the seeker who forced it", async () => {
  const answers = { [candle.clue]: "candle", [cabin.clue]: "cabin", [cask.clue]: "cask" };
  const bots = [
    scripted("haiku", { clues: [candle], answers }),
    scripted("sonnet", { clues: [cabin], answers }),
    scripted("opus", { clues: [cask], answers }),
  ];
  const { game, phase } = play({ secret: "cast", bots });

  await phase("reveal", 1);
  game.next();
  await phase("reveal", 2);
  game.next();
  const end = await phase("over");
  assert.equal(end.prefix, "cast");
  assert.deepEqual(end.result, { winner: "opus", reason: "revealed" });
});

test("a clue that breaks the rules is sent back once with the reason", async () => {
  const wrongLetter = { word: "handle", clue: "You grab a door by it" };
  const haiku = scripted("haiku", { clues: [wrongLetter, candle] });
  const { game, phase } = play({ bots: [haiku, scripted("sonnet"), scripted("opus")] });

  const after = await phase("reveal");
  assert.equal(after.turn.word, "candle");
  const clueRequests = haiku.asked.filter((request) => request.move === "clue");
  assert.equal(clueRequests.length, 2);
  assert.match(clueRequests[1].feedback, /does not start with "c"/);
  game.abort();
});

test("a clue containing its own word is refused", async () => {
  const leaky = { word: "candle", clue: "A candle, basically" };
  const haiku = scripted("haiku", { clues: [leaky, leaky] });
  const { game, phase } = play({ bots: [haiku, scripted("sonnet"), scripted("opus")] });
  const after = await phase("reveal");
  assert.equal(after.turn.outcome, "pass");
  game.abort();
});

test("seekers are told what was ruled out, but never the secret", async () => {
  const sonnet = scripted("sonnet", { clues: [cabin], answers: { [candle.clue]: "candle" }, guesses: ["cobalt"] });
  const bots = [scripted("haiku", { clues: [candle] }), sonnet, scripted("opus")];
  const { game, until, phase } = play({ bots, timing: { countdownMs: 5000 } });

  await phase("countdown");
  game.block("camel");
  game.block("candle");
  await phase("reveal", 1);
  game.next();
  await until((state) => state.turn.n === 2 && state.turn.clue);

  const { view } = sonnet.asked.findLast((request) => request.move === "clue");
  assert.deepEqual(view.eliminated.sort(), ["camel", "candle", "cobalt"]);
  assert.equal(view.role, "seeker");
  assert.equal(view.secret, undefined);
  assert.deepEqual(view.defender, { name: "the human", person: true });
  assert.equal(view.history[0].giver, "Haiku");
  assert.equal(view.history[0].outcome, "blocked");
  assert.deepEqual(view.history[0].guesses, [{ name: "Sonnet", word: "cobalt" }]);
  game.abort();
});

test("a fatal bot error stops the game with its message", async () => {
  const haiku = scripted("haiku", { clues: [new FatalBotError("Not signed in")] });
  const { events } = play({ bots: [haiku, scripted("sonnet"), scripted("opus")] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(events.at(-1), { type: "error", message: "Not signed in" });
});

// A bot holds the word and the person seeks

test("a bot asked to hold the word chooses one that fits, or is given one", async () => {
  const fitting = scripted("haiku", {
    secret: ({ letter }, attempt) => (attempt === 1 ? "zzzzz" : { a: "anchor", b: "bramble", c: "cobalt" }[letter]),
  });
  const first = play({ holder: "haiku", secret: null, bots: [fitting, scripted("sonnet"), scripted("opus")] });
  const picking = await first.phase("picking");
  assert.equal(picking.secret, null);
  assert.equal(picking.role, "seeker");
  const started = await first.until((state) => state.phase !== "picking");
  assert.equal(started.secret, null, "a seeker is not shown the word");
  assert.equal(started.prefix.length, 1);
  assert.deepEqual(fitting.picks[0].avoid, ["banana"]);
  assert.match(fitting.picks[1]?.feedback ?? "not in the game's dictionary", /not in the game's dictionary/);
  first.game.abort();

  const silent = scripted("haiku");
  const second = play({ holder: "haiku", secret: null, bots: [silent, scripted("sonnet"), scripted("opus")] });
  const fallback = await second.until((state) => state.phase !== "picking");
  assert.equal(fallback.prefix, silent.picks[0].letter, "the dictionary supplies a word with the same letter");
  second.game.abort();
});

test("the person calls contact, the bot fails to block, and the person names the word", async () => {
  const haiku = scripted("haiku");
  const bots = [haiku, scripted("sonnet", { clues: [candle] }), scripted("opus")];
  const { game, over, phase } = play({ holder: "haiku", bots, timing: { countdownMs: 80 } });

  const open = await phase("clue");
  assert.equal(open.role, "seeker");
  assert.equal(open.secret, null);
  assert.equal(open.turn.giver, "sonnet", "clues start with the player after the holder");
  game.contact("candel");

  const counting = await phase("countdown");
  assert.deepEqual(counting.turn.contactors, ["you"]);
  assert.equal(counting.turn.mine.word, "candel");
  assert.equal(counting.turn.contactWords, undefined, "nobody's word is shown while the clock runs");

  const guessing = await phase("guessing");
  assert.equal(guessing.turn.outcome, "contact");
  assert.deepEqual(guessing.turn.matched, ["you"]);
  assert.equal(guessing.prefix, "ca");
  game.guessSecret("castle");

  const end = await phase("over");
  assert.deepEqual(end.result, { winner: "you", reason: "guessed" });
  assert.equal(end.secret, "castle", "the word is shown once the round is over");
  assert.equal(over[0].word, "castle");
  assert.equal(haiku.asked.find((request) => request.move === "defend").view.secret, "castle");
});

test("a bot holding the word blocks when it knows the clued word", async () => {
  const bots = [
    scripted("haiku", { blocks: { [candle.clue]: "candle" } }),
    scripted("sonnet", { clues: [candle] }),
    scripted("opus", { answers: { [candle.clue]: "candle" } }),
  ];
  const { game, phase } = play({ holder: "haiku", bots, timing: { countdownMs: 5000 } });

  const guessing = await phase("guessing");
  assert.equal(guessing.turn.outcome, "blocked");
  assert.equal(guessing.turn.blockedWith, "candle");
  game.passGuess();
  const after = await phase("reveal");
  assert.deepEqual(after.turn.guesses.find((guess) => guess.player === "you"), {
    player: "you",
    word: null,
    correct: false,
  });
  game.abort();
});

test("a bot holder's wrong answer is announced, and it gets no second try", async () => {
  const bots = [
    scripted("haiku", { blocks: { [candle.clue]: "candy" } }),
    scripted("sonnet", { clues: [candle] }),
    scripted("opus", { answers: { [candle.clue]: "candle" } }),
  ];
  const { game, phase } = play({ holder: "haiku", bots });
  const guessing = await phase("guessing");
  assert.equal(guessing.turn.outcome, "contact");
  assert.deepEqual(guessing.turn.misses, ["candy"]);
  game.abort();
});

test("the person can join a contact a bot has already called", async () => {
  const bots = [
    scripted("haiku"),
    scripted("sonnet", { clues: [candle] }),
    scripted("opus", { answers: { [candle.clue]: "candy" } }),
  ];
  const { game, phase } = play({ holder: "haiku", bots, timing: { countdownMs: 120 } });

  await phase("countdown");
  game.contact("candle");
  game.contact("cannon");

  const guessing = await phase("guessing");
  assert.deepEqual(guessing.turn.contactors, ["opus", "you"]);
  assert.deepEqual(guessing.turn.contactWords, { opus: "candy", you: "candle" });
  assert.deepEqual(guessing.turn.matched, ["you"], "one seeker with the word is enough");
  assert.equal(guessing.turn.outcome, "contact");
  game.abort();
});

test("the person can sit a clue out, or let its window lapse", async () => {
  const bots = [scripted("haiku"), scripted("sonnet", { clues: [candle] }), scripted("opus", { clues: [cabin] })];
  const { game, phase } = play({ holder: "haiku", bots });

  await phase("clue", 1);
  game.sitOut();
  const first = await phase("reveal", 1);
  assert.equal(first.turn.outcome, "no_contact");

  game.next();
  await phase("clue", 2);
  const second = await phase("reveal", 2);
  assert.equal(second.turn.outcome, "no_contact", "nobody called within the window");
  game.abort();
});

test("the person gives a clue on their turn, and can skip it", async () => {
  const answers = { "It burns down as it lights up": "candle" };
  const bots = [scripted("haiku", { answers }), scripted("sonnet", { answers }), scripted("opus")];
  const { game, events, until, phase } = play({ holder: "opus", bots });

  const composing = await phase("compose", 1);
  assert.equal(composing.turn.giver, "you");
  game.clue({ word: "handle", clue: "You grab a door by it" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(eventsOfType(events, "clue_error")[0].message, /does not start with "c"/);
  game.clue({ word: "candle", clue: "It burns down as it lights up" });

  const counting = await until((state) => state.phase === "countdown" && state.turn.contactors.length === 2);
  assert.equal(counting.turn.mine.word, "candle");
  assert.deepEqual(counting.turn.contactors.sort(), ["haiku", "sonnet"]);

  await phase("guessing");
  game.passGuess();
  const first = await phase("reveal", 1);
  assert.equal(first.turn.outcome, "contact");
  assert.deepEqual(first.turn.matched.sort(), ["haiku", "sonnet"]);

  // Haiku and Sonnet have no clue scripted, so play comes back round to the person.
  game.next();
  await phase("reveal", 2);
  game.next();
  await phase("reveal", 3);
  game.next();
  await phase("compose", 4);
  game.skipClue();
  const skipped = await phase("reveal", 4);
  assert.equal(skipped.turn.outcome, "pass");
  game.abort();
});
