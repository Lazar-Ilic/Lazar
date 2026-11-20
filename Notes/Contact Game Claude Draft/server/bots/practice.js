// Offline bots, for playing without Claude. One clues with a fill-in-the-blanks pattern
// and the others solve it from the same dictionary, so a contact fails honestly whenever
// the pattern fits more than one word. They cannot read a clue a person writes.

import { setTimeout as sleep } from "node:timers/promises";
import { BOT_SECRET_MAX_LENGTH, BOT_SECRET_MIN_LENGTH, DIFFICULTIES } from "../config.js";
import { MAX_TIER, randomWord, sample, tier, wordsWithPrefix } from "../words.js";

const BLANK = "_";
const CLUE_LEAD = "Fill in the blanks:";

const between = (low, high) => low + Math.random() * (high - low);
const pause = (low, high, signal) => sleep(between(low, high), undefined, { signal });

function pattern(word, prefixLength, hiddenShare) {
  const letters = [...word.toUpperCase()];
  const open = letters.length - prefixLength;
  const hide = Math.min(open, Math.max(1, Math.round(open * hiddenShare)));
  const positions = sample(
    Array.from({ length: open }, (_, i) => prefixLength + i),
    hide,
  );
  for (const position of positions) letters[position] = BLANK;
  // Non-breaking spaces, so the pattern stays on one line where it fits.
  return letters.join(" ");
}

function solve(clue, view) {
  if (!clue.startsWith(CLUE_LEAD)) return { word: "", confidence: "no_idea" };
  const shape = clue
    .slice(CLUE_LEAD.length)
    .trim()
    .split(/\s+/)
    .map((letter) => (letter === BLANK ? "." : letter.toLowerCase()))
    .join("");
  const fits = new RegExp(`^${shape}$`);
  const ruledOut = new Set(view.eliminated);
  const matches = wordsWithPrefix(view.prefix).filter((word) => fits.test(word) && !ruledOut.has(word));
  if (!matches.length) return { word: "", confidence: "no_idea" };
  // Among the words that fit, a solver reaches for the most familiar.
  const commonest = Math.min(...matches.map(tier));
  const [word] = sample(
    matches.filter((match) => tier(match) === commonest),
    1,
  );
  return { word, confidence: matches.length === 1 ? "certain" : "likely" };
}

export function createPracticeBot(spec) {
  return {
    id: spec.id,
    name: spec.name,
    kind: "bot",
    model: "offline",

    async pickSecret(view, { signal, letter, avoid }) {
      await pause(600, 1200, signal);
      const word = randomWord({
        prefix: letter,
        maxTier: DIFFICULTIES[view.difficulty].wordTier,
        minLength: BOT_SECRET_MIN_LENGTH,
        maxLength: BOT_SECRET_MAX_LENGTH,
        except: avoid,
      });
      return word && { word };
    },

    async defend(view, { clue }, { signal }) {
      await pause(900, 2600, signal);
      return solve(clue, view);
    },

    async giveClue(view, { signal }) {
      await pause(700, 1500, signal);
      const { wordTier, hidden } = DIFFICULTIES[view.difficulty];
      const spent = new Set([...view.eliminated, ...view.history.map((turn) => turn.word)]);
      const usable = (maxTier) =>
        wordsWithPrefix(view.prefix, maxTier).filter(
          (word) => word.length >= 4 && word.length > view.prefix.length && !spent.has(word),
        );
      let candidates = usable(wordTier);
      if (!candidates.length) candidates = usable(MAX_TIER);
      if (!candidates.length) return null;
      const [word] = sample(candidates, 1);
      return { word, clue: `${CLUE_LEAD} ${pattern(word, view.prefix.length, hidden)}` };
    },

    async guess(view, { clue }, { signal }) {
      await pause(900, 2600, signal);
      return solve(clue, view);
    },

    async guessSecret(view, _window, { signal }) {
      await pause(700, 1800, signal);
      const word =
        randomWord({ prefix: view.prefix, maxTier: DIFFICULTIES[view.difficulty].wordTier, except: view.eliminated }) ??
        randomWord({ prefix: view.prefix, except: view.eliminated });
      return word && { word };
    },
  };
}
