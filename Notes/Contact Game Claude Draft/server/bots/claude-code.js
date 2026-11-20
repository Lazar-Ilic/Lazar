// A bot played through Claude Code, under whatever login this computer has.
//
// Each move is one short `claude --print` process. The game never reads or stores a
// credential: it runs the player's own installed Claude Code, which signs in the way it
// always does, so the moves count against that person's Claude plan.

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FatalBotError } from "../errors.js";
import { CONFIDENCE_LEVELS, createBot } from "./moves.js";

const text = (description) => ({ type: "string", description });
const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

// The answer shapes named in moves.js, as JSON Schema.
const SHAPES = {
  clue: object({
    word: text("The single word you are cluing, in lowercase letters"),
    clue: text("The clue the table will read"),
  }),
  guess: object({
    word: text("The word you think is meant, in lowercase letters"),
    confidence: { type: "string", enum: CONFIDENCE_LEVELS },
  }),
  word: object({ word: text("A single word, in lowercase letters") }),
};

// A move made with someone on the clock gets less time than one made while the table waits.
const QUICK_TIMEOUT_MS = 20_000;
const PATIENT_TIMEOUT_MS = 45_000;
const STATUS_TIMEOUT_MS = 10_000;

// Left in place, the first two groups would make Claude Code bill an API key or a cloud
// provider rather than use the login. The last group ties a child to the Claude Code
// session this server may itself have been started from.
const DROPPED_VARIABLES = [
  /^ANTHROPIC_(API_KEY|AUTH_TOKEN)$/,
  /^CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY)$/,
  /^CLAUDECODE$/,
  /^CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SESSION_ID|CHILD_SESSION|SESSION_ATTENDED|MESSAGING_SOCKET|MESSAGING_TOKEN)$/,
];

const HOW_TO_SIGN_IN = "Run `claude` in a terminal, type /login, then start a new game.";

function childEnvironment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !DROPPED_VARIABLES.some((dropped) => dropped.test(name))),
  );
}

// An empty folder of the game's own, so no project's CLAUDE.md or settings come along.
function workingDirectory() {
  const directory = path.join(tmpdir(), "contact-game");
  mkdirSync(directory, { recursive: true });
  return directory;
}

// Runs Claude Code and resolves with what it printed. Rejects if it could not be started
// or was cancelled.
function run(args, { input = "", signal, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.CLAUDE_BIN || "claude", args, {
      cwd: workingDirectory(),
      env: childEnvironment(),
      signal,
      timeout: timeoutMs,
      windowsHide: true,
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.resume();
    child.stdin.on("error", () => {}); // it may exit before reading the prompt
    child.on("error", reject);
    child.on("close", (code) => resolve({ stdout, code }));
    child.stdin.end(input);
  });
}

// Whether Claude Code is installed and signed in here, and on what plan.
export async function claudeCodeLogin() {
  let printed;
  try {
    printed = await run(["auth", "status", "--json"], { timeoutMs: STATUS_TIMEOUT_MS });
  } catch {
    // Most often ENOENT: there is no `claude` command on this computer.
    return { installed: false, signedIn: false };
  }
  try {
    const status = JSON.parse(printed.stdout);
    return {
      installed: true,
      signedIn: Boolean(status.loggedIn),
      // "claude.ai" and "oauth_token" are a Claude plan; anything else is billed elsewhere.
      onPlan: status.authMethod === "claude.ai" || status.authMethod === "oauth_token",
      plan: status.subscriptionType ?? null,
    };
  } catch {
    // A Claude Code too old to report its status. Let the first move find out.
    return { installed: true, signedIn: true, onPlan: true, plan: null };
  }
}

function moveArguments(model, system, schema, effort) {
  return [
    "--print",
    "--model", model,
    "--effort", effort,
    "--system-prompt", system,
    "--json-schema", JSON.stringify(schema),
    "--output-format", "json",
    // A bot only has to answer. It gets no tools, none of the player's own Claude Code
    // setup (CLAUDE.md, hooks, plugins, MCP servers, skills), and leaves no session behind.
    "--tools", "",
    "--disallowedTools", "mcp__*",
    "--safe-mode",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
  ];
}

// Reads the one JSON object `--output-format json` prints.
function readReply(stdout) {
  let reply;
  try {
    reply = JSON.parse(stdout);
  } catch {
    return { failure: { status: null, message: "Claude Code printed nothing readable." } };
  }
  if (reply.is_error || reply.subtype !== "success") {
    const message = reply.result || reply.errors?.join("; ") || reply.subtype || "unknown error";
    return { failure: { status: reply.api_error_status ?? null, message: String(message) } };
  }
  const answer = reply.structured_output;
  if (!answer || typeof answer !== "object") {
    return { failure: { status: null, message: "The reply had no structured answer." } };
  }
  // The model that did the work, which is not always the one asked for.
  const [model] = Object.entries(reply.modelUsage ?? {})
    .sort(([, a], [, b]) => (b.outputTokens ?? 0) - (a.outputTokens ?? 0))
    .map(([name]) => name);
  return { answer, model };
}

export function createClaudeCodeBot(spec) {
  // How far down `spec.models` this bot has had to go.
  let rung = 0;
  const bot = createBot(spec, spec.models[0], ask);

  async function ask(shape, system, prompt, { signal, patient = false }) {
    let failure = null;
    while (rung < spec.models.length) {
      const model = spec.models[rung];
      let printed;
      try {
        printed = await run(moveArguments(model, system, SHAPES[shape], spec.effort), {
          input: prompt,
          signal,
          timeoutMs: patient ? PATIENT_TIMEOUT_MS : QUICK_TIMEOUT_MS,
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        if (error.code === "ENOENT") {
          throw new FatalBotError("Claude Code is no longer installed here: the `claude` command was not found.");
        }
        throw error;
      }
      // Killed by the timeout: no exit code, and usually nothing printed.
      if (printed.code === null) {
        console.warn(`[${spec.name}] ${model} took too long, sitting this move out`);
        return null;
      }

      const reply = readReply(printed.stdout);
      if (reply.answer) {
        bot.model = reply.model ?? model;
        return reply.answer;
      }

      failure = reply.failure;
      const { status, message } = failure;
      if (status === 401 || (status === null && !(await claudeCodeLogin()).signedIn)) {
        throw new FatalBotError(`Claude Code is not signed in. ${HOW_TO_SIGN_IN}`);
      }
      if (status === 429) {
        throw new FatalBotError(`Claude Code would not take another request: ${message}`);
      }
      if (status >= 500) {
        console.warn(`[${spec.name}] ${model} failed (${status}): ${message}`);
        return null;
      }
      // Anything else is taken to mean this plan cannot use this model. Step down for as
      // long as this bot lives.
      console.warn(`[${spec.name}] ${model} is not usable here: ${message}`);
      rung += 1;
    }
    const reason = failure?.message ?? "none of its models is available on this plan";
    throw new FatalBotError(`${spec.name} could not get an answer from Claude Code: ${reason}`);
  }

  return bot;
}
