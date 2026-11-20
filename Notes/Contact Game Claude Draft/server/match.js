// Deciding whether two typed words are "the same word": used both for bot-to-bot contact
// and for the defender's block, where a fast typist's near-miss should still count.

import { isWord, tier, wordsNearLength } from "./words.js";

export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z]/g, "");
}

// British and American spellings collapse to one key: colour/color, centre/center,
// realise/realize, defence/defense, catalogue/catalog.
function spellingKey(word) {
  let key = word;
  if (key.length >= 5) key = key.replace(/our(s|ed|ing|ful|ite|ites|able|less)?$/, "or$1");
  key = key.replace(/(t|fib)re(s|d)?$/, "$1er$2");
  key = key.replace(/is(e|es|ed|ing|ation|ations)$/, "iz$1");
  key = key.replace(/ys(e|es|ed|ing)$/, "yz$1");
  key = key.replace(/ence(s)?$/, "ense$1");
  if (key.length >= 7) key = key.replace(/ogue(s)?$/, "og$1");
  return key;
}

// The word itself plus whatever it is an inflection of: candles -> candle, baked -> bake,
// stopping -> stop. A stripped form only counts if the dictionary knows it.
function baseForms(word) {
  const forms = new Set([word]);
  const add = (base, minLength) => {
    if (base.length >= minLength && isWord(base)) forms.add(base);
  };
  const undoubled = (stem) => (/([^aeiou])\1$/.test(stem) ? stem.slice(0, -1) : stem);

  if (word.endsWith("ies")) add(word.slice(0, -3) + "y", 3);
  if (word.endsWith("es")) add(word.slice(0, -2), 3);
  if (word.endsWith("s") && !word.endsWith("ss")) add(word.slice(0, -1), 3);
  if (word.endsWith("ied")) add(word.slice(0, -3) + "y", 3);
  if (word.endsWith("ed")) {
    const stem = word.slice(0, -2);
    add(stem, 3);
    add(stem + "e", 4);
    add(undoubled(stem), 3);
  }
  if (word.endsWith("ing")) {
    const stem = word.slice(0, -3);
    add(stem, 3);
    add(stem + "e", 4);
    add(undoubled(stem), 3);
  }
  return forms;
}

// True for the same word allowing for inflection and regional spelling.
export function sameWord(a, b) {
  if (a === b) return true;
  const keysOfB = new Set([...baseForms(b)].map(spellingKey));
  return [...baseForms(a)].some((form) => keysOfB.has(spellingKey(form)));
}

// Edit distance where swapping two adjacent letters costs one, like any other slip.
// Gives up and returns `limit + 1` once the distance is certain to exceed `limit`.
export function editDistance(a, b, limit = Infinity) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let twoBack = null;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  let previousBest = 0;
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowBest = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, twoBack[j - 2] + 1);
      }
      current[j] = best;
      if (best < rowBest) rowBest = best;
    }
    // A swap reaches two rows back, so both of the last two rows must be past the limit.
    if (rowBest > limit && previousBest > limit) return limit + 1;
    twoBack = previous;
    previous = current;
    previousBest = rowBest;
  }
  return Math.min(previous[b.length], limit + 1);
}

// Does a guess name the secret word itself? Naming it is stricter than blocking: CASTLES
// does not name CASTLE. A regional spelling does, and so does a person's typo, as long as
// what they typed is not some other word.
export function namesSecret(guess, secret, { forgiving = false } = {}) {
  const typed = normalize(guess);
  if (!typed) return false;
  if (typed === secret || spellingKey(typed) === spellingKey(secret)) return true;
  return forgiving && !isWord(typed) && isBlock(typed, secret);
}

// How many slips are forgiven for a target of this length.
export function typoBudget(length) {
  if (length <= 3) return 0;
  if (length <= 5) return 1;
  if (length <= 8) return 2;
  return 3;
}

// A word this short has to be typed in full: CAS is not a slip for CASH.
const SHORT_WORD = 5;

// Dictionary words above this tier are rare enough that typing one is more likely a
// misspelling than an answer.
const EVERYDAY_TIER = 50;

// CALENDER is in the dictionary, but against CALENDAR it is a misspelling.
function isMisspelling(typed, wanted) {
  const rarity = tier(typed);
  return (
    rarity > EVERYDAY_TIER &&
    rarity > (tier(wanted) ?? Infinity) &&
    editDistance(typed, wanted, 1) === 1
  );
}

// Does what the defender typed count as naming `target`?
//
// The same word always does. A different real word does not: typing STOMP against STAMP
// is a wrong answer, not a typo. Anything else is treated as a slip of the fingers and is
// forgiven when it is within the typo budget and no real word sits closer to it than the
// target does.
export function isBlock(guess, target) {
  const typed = normalize(guess);
  const wanted = normalize(target);
  if (!typed || !wanted) return false;
  if (sameWord(typed, wanted)) return true;
  if (isWord(typed) && !isMisspelling(typed, wanted)) return false;
  if (wanted.length <= SHORT_WORD && typed.length < wanted.length) return false;

  const distance = editDistance(typed, wanted, typoBudget(wanted.length));
  if (distance > typoBudget(wanted.length)) return false;
  if (distance <= 1) return true;

  const closer = distance - 1;
  return !wordsNearLength(typed.length, closer).some(
    (word) => editDistance(typed, word, closer) <= closer && !sameWord(word, wanted),
  );
}
