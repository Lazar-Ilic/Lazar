// The five things a bot can be asked to do, turned into prompts.
//
// A backend supplies `ask(shape, system, prompt, { signal, patient })`, which resolves with
// an answer of the named shape, or null when the bot has to sit the move out:
//
//   "clue"   { word, clue }
//   "guess"  { word, confidence }   confidence: certain | likely | longshot | no_idea
//   "word"   { word }
//
// `patient` marks a move made while nobody is on a clock, which may take longer.

import {
  cluePrompt,
  defendPrompt,
  guessPrompt,
  secretGuessPrompt,
  secretPrompt,
  systemPrompt,
} from "./prompts.js";

export const CONFIDENCE_LEVELS = ["certain", "likely", "longshot", "no_idea"];

export function createBot(spec, model, ask) {
  const system = (view) => systemPrompt(spec, view);
  return {
    id: spec.id,
    name: spec.name,
    kind: "bot",
    model,

    // As the holder of the word
    pickSecret: (view, { signal, ...constraints }) =>
      ask("word", system(view), secretPrompt(view, constraints), { signal, patient: true }),
    defend: (view, turn, { signal }) => ask("guess", system(view), defendPrompt(view, turn), { signal }),

    // As a seeker
    giveClue: (view, { signal, feedback }) =>
      ask("clue", system(view), cluePrompt(view, feedback), { signal, patient: true }),
    guess: (view, turn, { signal }) => ask("guess", system(view), guessPrompt(view, turn), { signal }),
    guessSecret: (view, window, { signal }) =>
      ask("word", system(view), secretGuessPrompt(view, window), { signal, patient: true }),
  };
}
