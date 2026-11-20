import assert from "node:assert/strict";
import { test } from "node:test";
import { editDistance, isBlock, namesSecret, normalize, sameWord } from "../server/match.js";

test("normalize keeps only letters", () => {
  assert.equal(normalize("  Can-dle! "), "candle");
  assert.equal(normalize("café"), "cafe");
  assert.equal(normalize(null), "");
});

test("editDistance counts a swap of neighbours as one slip", () => {
  assert.equal(editDistance("candle", "candle"), 0);
  assert.equal(editDistance("cnadle", "candle"), 1);
  assert.equal(editDistance("candl", "candle"), 1);
  assert.equal(editDistance("kandel", "candle"), 2);
  assert.equal(editDistance("abcdef", "ghijkl", 2), 3);
});

test("sameWord sees through inflection and regional spelling", () => {
  assert.ok(sameWord("candles", "candle"));
  assert.ok(sameWord("baked", "bake"));
  assert.ok(sameWord("stopping", "stop"));
  assert.ok(sameWord("carries", "carry"));
  assert.ok(sameWord("colour", "color"));
  assert.ok(sameWord("theatre", "theater"));
  assert.ok(sameWord("realise", "realize"));
  assert.ok(!sameWord("candle", "candy"));
  assert.ok(!sameWord("seed", "see"));
  assert.ok(!sameWord("four", "for"));
});

test("a block accepts the word, its forms, and slips of the fingers", () => {
  assert.ok(isBlock("candle", "candle"));
  assert.ok(isBlock("CANDLE ", "candle"));
  assert.ok(isBlock("candles", "candle"));
  assert.ok(isBlock("candel", "candle"));
  assert.ok(isBlock("cnadle", "candle"));
  assert.ok(isBlock("cnadel", "candle"));
  assert.ok(isBlock("definately", "definitely"));
  assert.ok(isBlock("rythm", "rhythm"));
  assert.ok(isBlock("cahs", "cash"));
});

test("an obscure dictionary word one slip from the target is a misspelling", () => {
  assert.ok(isBlock("calender", "calendar"));
  assert.ok(!isBlock("candela", "candle"));
});

test("a short word has to be typed in full", () => {
  assert.ok(!isBlock("cas", "cash"));
  assert.ok(!isBlock("cand", "candy"));
  assert.ok(isBlock("candl", "candle"));
});

test("a block rejects a different real word, however close", () => {
  assert.ok(!isBlock("stomp", "stamp"));
  assert.ok(!isBlock("carbon", "carton"));
  assert.ok(!isBlock("handle", "candle"));
  assert.ok(!isBlock("car", "cat"));
});

test("a block rejects typing that is nearer some other word", () => {
  // One slip from "mangle", two from "mantle"
  assert.ok(!isBlock("manglee", "mantle"));
  assert.ok(!isBlock("xyz", "candle"));
  assert.ok(!isBlock("", "candle"));
});

test("naming the secret takes the word itself, give or take a spelling or a person's typo", () => {
  assert.ok(namesSecret("castle", "castle"));
  assert.ok(namesSecret("colour", "color"));
  assert.ok(!namesSecret("castles", "castle"), "another form of the word is not the word");
  assert.ok(!namesSecret("castel", "castle"), "a bot is held to the letter");
  assert.ok(namesSecret("castel", "castle", { forgiving: true }));
  assert.ok(!namesSecret("castles", "castle", { forgiving: true }));
  assert.ok(!namesSecret(null, "castle"));
});
