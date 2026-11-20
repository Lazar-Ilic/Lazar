// What the Claude bots are told. `view` is one bot's view of the table, built by the game:
// who holds the word, who is seeking, the prefix, the turns so far, and the words ruled
// out. A bot holding the word also gets `view.secret`.

import {
  BOT_SECRET_MAX_LENGTH,
  BOT_SECRET_MIN_LENGTH,
  COUNTDOWN_SECONDS,
  DIFFICULTIES,
} from "../config.js";
import { sample, wordsWithPrefix } from "../words.js";

// Below this many candidate words the bot can list them itself, and a random handful
// would only steer it.
const SPARKS_NEED_CANDIDATES = 40;
const SPARK_COUNT = 4;

const upper = (word) => String(word ?? "").toUpperCase();
const capital = (text) => text[0].toUpperCase() + text.slice(1);

function list(items) {
  if (items.length <= 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

const CONFIDENCE_SCALE = [
  "- certain: it can only be this word",
  "- likely: this is the best fit, though another word is possible",
  "- longshot: a guess",
  "- no_idea: nothing comes to mind (leave the word empty)",
];

export function systemPrompt(bot, view) {
  const holding = view.role === "defender";
  const others = view.seekers.map((seeker) => seeker.name).filter((name) => name !== bot.name);
  const cast = holding
    ? `This round you hold the secret word, and ${list(others)} are the seekers.`
    : `This round ${view.defender.name} holds the secret word. ${list(["You", ...others])} are the seekers.`;

  const rules = `How a round works:
- The holder of the secret word is the defender. The word's opening letters are public: that is the prefix. Its length is not public.
- The seekers take turns giving a clue for a word of their own choosing that starts with the prefix. Everyone reads the clue. Nobody is told the word.
- Any other seeker who thinks they know the clued word calls "Contact!", which starts a ${COUNTDOWN_SECONDS}-second countdown. More than one seeker may call it.
- The defender blocks the contact by naming the clued word before the countdown ends.
- If the countdown ends unblocked and a seeker who called contact has the clue-giver's word, the defender must reveal the next letter. Otherwise nothing is revealed.
- Each time a letter is revealed or a contact is blocked, every seeker gets one guess at the secret word itself. The guesses are made at the same moment and are announced afterwards.
- The round ends when a seeker names the secret word in one of those guesses, when seekers make contact on the secret word itself (the defender cannot block that), or when its last letter is revealed. Whoever found the word holds the secret word in the next round.`;

  return [`You are ${bot.name}, playing the word game Contact.`, cast, rules, holding ? holderBrief(view) : seekerBrief(bot, view)].join(
    "\n\n",
  );
}

function seekerBrief(bot, view) {
  const mates = view.seekers.filter((seeker) => seeker.name !== bot.name);
  const people = mates.filter((seeker) => seeker.person).map((seeker) => seeker.name);
  const models = mates.filter((seeker) => !seeker.person).map((seeker) => seeker.name);
  const aboutMates = people.length
    ? `Of your fellow seekers, ${list(people)} is a person${models.length ? ` and ${list(models)} is a Claude model like you` : ""}. A clue only a model would follow is half wasted.`
    : "Your fellow seekers are Claude models with the same broad knowledge you have, so they can follow a reference or an oblique angle.";
  const aboutDefender = view.defender.person
    ? "The defender is a person reading against the clock."
    : "The defender is a Claude model too. It knows what you know, but it answers on a person's clock: the plainer the clue, the sooner it blocks. An oblique clue that still has only one answer is what gets through.";

  return `The whole game is that one clue has two readers: your fellow seekers, who must land on exactly your word, and the defender, who must not get there in time. ${aboutMates} ${aboutDefender}

The seekers work together to force letters out, but only one of you can be first to name the secret word.

${bot.style}`;
}

function holderBrief(view) {
  if (!view.secret) return "You are about to choose the secret word you will hold.";
  return `Your secret word is ${upper(view.secret)}. The seekers know only the prefix.

When a seeker gives a clue, you block it by naming the word they mean. You get one answer per clue. A wrong answer is announced to the table as a word that is not yours, so report your confidence honestly: if you are less than fairly sure, nothing will be said for you.

You cannot block a clue for your own secret word. If a clue really does describe it, answer with that word anyway and nothing will be announced.`;
}

function describeTurn(turn, defender) {
  if (turn.outcome === "pass") return `${turn.n}. ${capital(turn.giver)} gave no clue.`;
  const lines = [`${turn.n}. ${capital(turn.giver)} clued "${turn.clue}" for ${upper(turn.word)}.`];
  switch (turn.outcome) {
    case "blocked":
      lines.push(`${capital(defender)} blocked it.`);
      break;
    case "contact":
      lines.push(
        turn.revealedLetter
          ? `${capital(list(turn.contactors))} made contact, and the letter ${upper(turn.revealedLetter)} was revealed.`
          : `${capital(list(turn.contactors))} made contact.`,
      );
      break;
    case "mismatch":
      lines.push(
        `${capital(list(turn.said.map((entry) => `${entry.name} answered ${upper(entry.word)}`)))}, so nothing was revealed.`,
      );
      break;
    default:
      lines.push("Nobody called contact.");
  }
  if (turn.guesses?.length) {
    lines.push(
      `Guesses at the secret: ${turn.guesses.map((guess) => `${guess.name} ${upper(guess.word)}`).join(", ")}. None was right.`,
    );
  }
  return lines.join(" ");
}

function tableTalk(view) {
  const lines = [];
  if (view.history.length) {
    lines.push("The turns so far:", ...view.history.map((turn) => describeTurn(turn, view.defender.name)), "");
  }
  if (view.eliminated.length) {
    lines.push(`These words have been ruled out as the secret: ${view.eliminated.map(upper).join(", ")}.`, "");
  }
  return lines;
}

function sparks(view) {
  const { wordTier } = DIFFICULTIES[view.difficulty];
  const ruledOut = new Set(view.eliminated);
  const candidates = wordsWithPrefix(view.prefix, wordTier).filter(
    (word) => word.length >= 4 && !ruledOut.has(word),
  );
  if (candidates.length < SPARKS_NEED_CANDIDATES) return [];
  return sample(candidates, SPARK_COUNT);
}

// A seeker's turn to give a clue.
export function cluePrompt(view, feedback) {
  const prefix = upper(view.prefix);
  const starters = sparks(view);
  const lines = [
    `The prefix is "${prefix}".`,
    "",
    ...tableTalk(view),
    `It is your turn to give a clue. Choose a word that starts with "${prefix}" and write a clue for it.`,
    "",
    "Your word must be a single ordinary English word that a dictionary would list: letters only, with no proper nouns, abbreviations, or hyphens. Do not reuse a word that has been ruled out.",
    "Your clue must be one sentence of at most 25 words. It cannot contain your word or a form of it, and it cannot describe how the word is spelled.",
    "",
    DIFFICULTIES[view.difficulty].guidance,
    "",
    "Only one word should fit your clue. If your fellow seekers could reasonably answer with a different word, the contact fails and the clue is wasted.",
    `Any word with the prefix will do for forcing a letter. But the secret is itself a word starting with "${prefix}", and once the prefix is long enough that only a few words fit, the likeliest candidate is worth cluing: contact on the secret word ends the round and makes you the next holder.`,
  ];
  if (starters.length) {
    lines.push(
      "",
      `If you want a starting point, here are a few words picked at random that fit the prefix: ${starters.join(", ")}. You are free to ignore them.`,
    );
  }
  if (feedback) {
    lines.push("", `Your previous attempt was rejected: ${feedback} Give a new word and clue that fix this.`);
  }
  return lines.join("\n");
}

function whichWord(view, { giver, clue }, opening) {
  const prefix = upper(view.prefix);
  return [
    ...opening,
    "",
    ...tableTalk(view),
    `${capital(giver)} has just given this clue:`,
    "",
    `"${clue}"`,
    "",
    `Which word starting with "${prefix}" does ${giver} mean? Give your single best answer and say how confident you are:`,
    ...CONFIDENCE_SCALE,
  ].join("\n");
}

// A seeker deciding whether to call contact on another seeker's clue.
export function guessPrompt(view, turn) {
  return whichWord(view, turn, [`The prefix is "${upper(view.prefix)}".`]);
}

// The holder deciding whether it can block a clue.
export function defendPrompt(view, turn) {
  return whichWord(view, turn, [
    `The prefix is "${upper(view.prefix)}". Your secret word is ${upper(view.secret)}.`,
  ]);
}

// A seeker's one guess at the secret after a letter is revealed or a contact is blocked.
export function secretGuessPrompt(view, { opened }) {
  const prefix = upper(view.prefix);
  const why = opened === "contact" ? "A letter has just been revealed" : "A contact has just been blocked";
  const chooser = view.defender.person ? "a person" : "a Claude model";
  return [
    `The prefix is "${prefix}".`,
    "",
    ...tableTalk(view),
    `${why}, so every seeker gets one guess at the secret word ${view.defender.name} is holding.`,
    "",
    `The secret is an ordinary dictionary word starting with "${prefix}", chosen by ${chooser} to be hard to pin down. It is none of the words already ruled out. Your fellow seekers are guessing at the same moment, so the first word that comes to mind is likely to be theirs too.`,
    "",
    "Name your single best guess.",
  ].join("\n");
}

// The next holder choosing a secret word.
export function secretPrompt(view, { letter, avoid, feedback }) {
  const lines = [
    "You hold the secret word for the next round. Choose it now.",
    "",
    `It must be a single ordinary English word of ${BOT_SECRET_MIN_LENGTH} to ${BOT_SECRET_MAX_LENGTH} letters that a dictionary would list, with no proper nouns, abbreviations, or hyphens. It must start with the letter "${upper(letter)}".`,
    "",
    "The seekers will try the obvious words first, so pass over the first few that come to mind. A good secret is a word everyone knows and nobody thinks of.",
  ];
  if (avoid.length) lines.push("", `Words already used in this session: ${avoid.map(upper).join(", ")}.`);
  if (feedback) lines.push("", `Your previous choice was rejected: ${feedback} Choose again.`);
  return lines.join("\n");
}
