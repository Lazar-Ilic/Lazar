// Tunables for a game of Contact. Anything a balance pass would touch lives here.

// How long the defender has to block once a seeker calls "Contact!"
export const COUNTDOWN_SECONDS = 10;

// A word a person chooses to hold.
export const SECRET_MIN_LENGTH = 4;
export const SECRET_MAX_LENGTH = 15;

// A word a bot chooses to hold.
export const BOT_SECRET_MIN_LENGTH = 5;
export const BOT_SECRET_MAX_LENGTH = 10;

// The least time a clue sits on screen before a bot may call contact, so it can be read first.
export const CONTACT_BEAT_MS = 1800;

// How long a person seeking has to call contact on a clue no bot is sure of, before the
// clue is dropped.
export const CLUE_WINDOW_SECONDS = 20;

// A bot holding the word reads a clue as fast as its teammates do, and left alone would
// block nearly everything. So it answers on a person's clock: this many seconds after the
// clue appears, picked at random between the two numbers, depending on how sure it is.
// It keeps quiet about anything it is less sure of than "likely".
export const DEFENDER_REACTION_SECONDS = {
  certain: [6, 16],
  likely: [10, 22],
};

// The three bots. Each is played by the Claude model it is named after.
//
// `models` is what Claude Code is asked for, best first: a plan that lacks the first falls
// to the next. Keep these to explicit names. Leaving the choice to a player's default model
// could bill them usage credits without asking. `apiModel` is the model ID the Anthropic
// API backend uses instead.
export const BOTS = [
  {
    id: "haiku",
    name: "Haiku",
    models: ["haiku"],
    apiModel: "claude-haiku-5-5",
    effort: "low",
    style:
      "Your own style as a clue-giver: spare and concrete. You favor a single vivid image over an explanation.",
  },
  {
    id: "sonnet",
    name: "Sonnet",
    models: ["sonnet", "haiku"],
    apiModel: "claude-sonnet-5-5",
    effort: "low",
    style:
      "Your own style as a clue-giver: playful and lateral. You like double meanings and unexpected associations.",
  },
  {
    id: "opus",
    name: "Opus",
    models: ["opus", "sonnet", "haiku"],
    apiModel: "claude-opus-5-5",
    effort: "low",
    style:
      "Your own style as a clue-giver: erudite. You reach for history, science, literature, and etymology.",
  },
];

// `guidance` is read by the Claude bots when they write a clue. `reaction` scales how long
// a bot holding the word takes to answer (above 1 is slower). `wordTier` caps how rare a
// word may be (a SCOWL size, see words.js) and `hidden` is the share of letters blanked out
// in a practice bot's clue.
export const DIFFICULTIES = {
  gentle: {
    label: "Gentle",
    blurb: "Everyday words, plain clues, slow blocks.",
    guidance:
      "Difficulty for this game: gentle. Pick a familiar, everyday word and clue it fairly plainly. The defender should have a real chance of blocking.",
    reaction: 1.3,
    wordTier: 20,
    hidden: 0.4,
  },
  standard: {
    label: "Standard",
    blurb: "Sideways clues that take a second.",
    guidance:
      "Difficulty for this game: standard. Come at the word sideways: a secondary sense, an association, a piece of general knowledge. Avoid a plain dictionary definition, which the defender will solve instantly.",
    reaction: 1,
    wordTier: 35,
    hidden: 0.55,
  },
  ruthless: {
    label: "Ruthless",
    blurb: "Obscure words, cryptic angles, fast blocks.",
    guidance:
      "Difficulty for this game: ruthless. Make the defender's seconds as hard as you can. Less common words, specialist knowledge, and cryptic angles are all fair, as long as you are still confident a well-read teammate lands on exactly your word.",
    reaction: 0.75,
    wordTier: 50,
    hidden: 0.7,
  },
};

export const DEFAULT_DIFFICULTY = "standard";
