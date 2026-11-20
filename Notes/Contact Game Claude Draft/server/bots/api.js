// A bot played through the Anthropic API, billed to an API key. The game only uses this
// when started with CONTACT_BOTS=api; otherwise the bots run through Claude Code.

import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { FatalBotError } from "../errors.js";
import { CONFIDENCE_LEVELS, createBot } from "./moves.js";

// The answer shapes named in moves.js.
const SHAPES = {
  clue: z.object({
    word: z.string().describe("The single word you are cluing, in lowercase letters"),
    clue: z.string().describe("The clue the table will read"),
  }),
  guess: z.object({
    word: z.string().describe("The word you think is meant, in lowercase letters"),
    confidence: z.enum(CONFIDENCE_LEVELS),
  }),
  word: z.object({ word: z.string().describe("A single word, in lowercase letters") }),
};

// A move made while the table waits can afford a retry. One made with someone on the
// clock cannot.
const PATIENT_REQUEST = { timeout: 30_000, maxRetries: 1 };
const QUICK_REQUEST = { timeout: 15_000, maxRetries: 0 };

let client = null;

function getClient() {
  try {
    return (client ??= new Anthropic());
  } catch (error) {
    throw new FatalBotError(`Could not set up the Anthropic client: ${error.message}`);
  }
}

export function hasCredentials() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

export function createApiBot(spec) {
  async function ask(shape, system, prompt, { signal, patient = false }) {
    const anthropic = getClient();
    try {
      const response = await anthropic.messages.parse(
        {
          model: spec.apiModel,
          max_tokens: 4096,
          system,
          messages: [{ role: "user", content: prompt }],
          output_config: { effort: spec.effort, format: zodOutputFormat(SHAPES[shape]) },
        },
        { ...(patient ? PATIENT_REQUEST : QUICK_REQUEST), signal },
      );
      // A declined request has no answer to read. Losing the move is all it costs here.
      if (response.stop_reason === "refusal") {
        console.warn(`[${spec.name}] request declined (${response.stop_details?.category ?? "no category"})`);
        return null;
      }
      return response.parsed_output ?? null;
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
        throw new FatalBotError(
          `Anthropic rejected the API credentials (HTTP ${error.status}). Check ANTHROPIC_API_KEY and restart.`,
        );
      }
      if (error instanceof Anthropic.NotFoundError) {
        throw new FatalBotError(`The model "${spec.apiModel}" (${spec.name}) is not available to this API key.`);
      }
      if (error instanceof Anthropic.BadRequestError) {
        throw new FatalBotError(`The API rejected ${spec.name}'s request: ${error.message}`);
      }
      if (error instanceof Anthropic.RateLimitError) {
        console.warn(`[${spec.name}] rate limited, sitting this move out`);
        return null;
      }
      if (error instanceof Anthropic.APIConnectionError) {
        console.warn(`[${spec.name}] could not reach the API: ${error.message}`);
        return null;
      }
      if (error instanceof Anthropic.APIError) {
        console.warn(`[${spec.name}] API error ${error.status ?? ""}: ${error.message}`);
        return null;
      }
      // The reply came back but could not be read as the answer we asked for.
      console.warn(`[${spec.name}] unreadable reply: ${error.message}`);
      return null;
    }
  }

  return createBot(spec, spec.apiModel, ask);
}
