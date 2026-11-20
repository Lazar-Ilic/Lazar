// The dictionary: SCOWL word lists, bucketed by size. A word's tier is the smallest list it
// appears in, so a lower tier means a more common word (10 is "the", 70 is "aardwolf").

import wordlist from "wordlist-english";

const LETTERS_ONLY = /^[a-z]+$/;

const tierOf = new Map();
for (const [key, list] of Object.entries(wordlist)) {
  // Keys look like "english/35" or "english/british/35"; the unnumbered ones are unions.
  const size = Number(key.split("/").pop());
  if (!Number.isFinite(size)) continue;
  for (const raw of list) {
    const word = raw.toLowerCase();
    if (!LETTERS_ONLY.test(word)) continue;
    if (size < (tierOf.get(word) ?? Infinity)) tierOf.set(word, size);
  }
}

const allWords = [...tierOf.keys()];

export const MAX_TIER = 70;

export function isWord(word) {
  return tierOf.has(word);
}

export function tier(word) {
  return tierOf.get(word) ?? null;
}

export function wordsWithPrefix(prefix, maxTier = MAX_TIER) {
  return allWords.filter((word) => word.startsWith(prefix) && tierOf.get(word) <= maxTier);
}

// Every dictionary word whose length is within `slack` letters of `length`.
export function wordsNearLength(length, slack) {
  return allWords.filter((word) => Math.abs(word.length - length) <= slack);
}

export function sample(items, count) {
  const pool = [...items];
  const picked = [];
  while (pool.length && picked.length < count) {
    const index = Math.floor(Math.random() * pool.length);
    picked.push(pool.splice(index, 1)[0]);
  }
  return picked;
}

// One word at random that fits, or null if none does.
export function randomWord({ prefix = "", maxTier = MAX_TIER, minLength = 1, maxLength = Infinity, except = [] } = {}) {
  const barred = new Set(except);
  const [word] = sample(
    wordsWithPrefix(prefix, maxTier).filter(
      (candidate) => candidate.length >= minLength && candidate.length <= maxLength && !barred.has(candidate),
    ),
    1,
  );
  return word ?? null;
}
