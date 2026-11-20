import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { claudeCodeLogin, createClaudeCodeBot } from "../server/bots/claude-code.js";
import { BOTS } from "../server/config.js";
import { FatalBotError } from "../server/errors.js";

// Point the bots at a stand-in `claude` command. The wrapper is written here, executable,
// so the test does not depend on the fixture keeping its file mode.
const scratch = mkdtempSync(path.join(tmpdir(), "contact-test-"));
const fixture = fileURLToPath(new URL("../test-support/fake-claude.mjs", import.meta.url));
const fakeClaude = path.join(scratch, "claude");
writeFileSync(fakeClaude, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o755 });
const callLog = path.join(scratch, "calls.jsonl");

const calls = () =>
  readFileSync(callLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const printed = () => calls().filter((call) => call.call === "print");

beforeEach(() => {
  writeFileSync(callLog, "");
  process.env.CLAUDE_BIN = fakeClaude;
  process.env.FAKE_CLAUDE_LOG = callLog;
  delete process.env.FAKE_CLAUDE_FAILS;
  delete process.env.FAKE_CLAUDE_SIGNED_OUT;
});

// The table as a seeker sees it: Opus holds the word, the person and two bots seek.
const view = {
  role: "seeker",
  defender: { name: "Opus", person: false },
  seekers: [
    { name: "the human", person: true },
    { name: "Haiku", person: false },
    { name: "Sonnet", person: false },
  ],
  prefix: "ca",
  difficulty: "standard",
  history: [],
  eliminated: [],
};
const holding = { ...view, role: "defender", secret: "castle" };
const idle = () => ({ signal: new AbortController().signal, feedback: null });
const botNamed = (id) => createClaudeCodeBot(BOTS.find((spec) => spec.id === id));

test("a move is one Claude Code call that returns the structured answer", async () => {
  const haiku = botNamed("haiku");
  assert.deepEqual(await haiku.giveClue(view, idle()), { word: "candle", clue: "A wick runs through it" });
  assert.deepEqual(await haiku.guess(view, { giver: "Opus", clue: "A wick runs through it" }, idle()), {
    word: "candle",
    confidence: "certain",
  });
  assert.equal(haiku.model, "claude-haiku-5-5", "the bot reports the model that answered");

  const [clueCall, guessCall] = printed();
  assert.equal(clueCall.model, "haiku");
  assert.match(clueCall.prompt, /The prefix is "CA"/);
  assert.match(guessCall.prompt, /Which word starting with "CA" does Opus mean/);
  const system = clueCall.args[clueCall.args.indexOf("--system-prompt") + 1];
  assert.match(system, /You are Haiku/);
  assert.match(system, /This round Opus holds the secret word\. You, the human and Sonnet are the seekers\./);
  assert.doesNotMatch(system, /castle/i);
});

test("a bot is told its role: the holder knows the word, a seeker guesses at it", async () => {
  const opus = botNamed("opus");
  assert.deepEqual(await opus.defend(holding, { giver: "Haiku", clue: "A wick runs through it" }, idle()), {
    word: "candle",
    confidence: "certain",
  });
  assert.deepEqual(await opus.pickSecret({ ...holding, secret: undefined, prefix: "" }, { ...idle(), letter: "c", avoid: ["cobalt"] }), {
    word: "candle",
  });
  assert.deepEqual(await botNamed("sonnet").guessSecret(view, { opened: "blocked" }, idle()), { word: "candle" });

  const [defend, pick, guess] = printed();
  const systemOf = (call) => call.args[call.args.indexOf("--system-prompt") + 1];
  assert.match(systemOf(defend), /Your secret word is CASTLE/);
  assert.match(defend.prompt, /Your secret word is CASTLE/);
  assert.match(systemOf(pick), /You are about to choose the secret word/);
  assert.match(pick.prompt, /must start with the letter "C"/);
  assert.match(pick.prompt, /already used in this session: COBALT/);
  assert.match(guess.prompt, /A contact has just been blocked, so every seeker gets one guess/);
  assert.doesNotMatch(systemOf(guess), /castle/i);
});

test("a bot process gets no tools, no player setup, and not this project's folder", async () => {
  await botNamed("haiku").giveClue(view, idle());
  const [{ args, cwd }] = printed();
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.equal(args[args.indexOf("--disallowedTools") + 1], "mcp__*");
  for (const flag of ["--safe-mode", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]) {
    assert.ok(args.includes(flag), `${flag} is passed`);
  }
  assert.ok(!cwd.startsWith(process.cwd()), "it runs outside the game's own folder");
});

test("an API key or session marker in the environment is not handed to Claude Code", async () => {
  process.env.ANTHROPIC_API_KEY = "sk-ant-must-not-leak";
  process.env.CLAUDECODE = "1";
  try {
    await botNamed("haiku").giveClue(view, idle());
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.CLAUDECODE;
  }
  const [call] = printed();
  assert.equal(call.sawApiKey, false);
  assert.equal(call.sawSessionMarker, false);
});

test("a plan without a bot's model steps it down, and it stays down for the game", async () => {
  process.env.FAKE_CLAUDE_FAILS = JSON.stringify({ opus: 403 });
  const opus = botNamed("opus");
  assert.ok(await opus.giveClue(view, idle()));
  assert.equal(opus.model, "claude-sonnet-5-5");
  assert.ok(await opus.giveClue(view, idle()));
  assert.deepEqual(
    printed().map((call) => call.model),
    ["opus", "sonnet", "sonnet"],
  );
});

test("a plan with none of a bot's models stops the game", async () => {
  process.env.FAKE_CLAUDE_FAILS = JSON.stringify({ sonnet: 404, haiku: 404 });
  await assert.rejects(botNamed("sonnet").giveClue(view, idle()), (error) => {
    assert.ok(error instanceof FatalBotError);
    assert.match(error.message, /Sonnet could not get an answer from Claude Code/);
    return true;
  });
});

test("a signed-out Claude Code stops the game with how to sign in", async () => {
  process.env.FAKE_CLAUDE_SIGNED_OUT = "1";
  await assert.rejects(botNamed("haiku").giveClue(view, idle()), (error) => {
    assert.ok(error instanceof FatalBotError);
    assert.match(error.message, /not signed in.*\/login/);
    return true;
  });
});

test("a usage limit stops the game with Claude Code's own message", async () => {
  process.env.FAKE_CLAUDE_FAILS = JSON.stringify({ haiku: 429 });
  await assert.rejects(botNamed("haiku").giveClue(view, idle()), (error) => {
    assert.ok(error instanceof FatalBotError);
    assert.match(error.message, /session limit · resets 3pm/);
    return true;
  });
});

test("a server-side failure costs the bot one move, not the game", async () => {
  process.env.FAKE_CLAUDE_FAILS = JSON.stringify({ opus: 529 });
  const opus = botNamed("opus");
  assert.equal(await opus.giveClue(view, idle()), null);
  assert.equal(opus.model, "opus", "it does not step down for an overloaded model");
});

test("cancelling a move stops the process", async () => {
  process.env.FAKE_CLAUDE_FAILS = JSON.stringify({ haiku: "hang" });
  const cancel = new AbortController();
  const move = botNamed("haiku").giveClue(view, { signal: cancel.signal, feedback: null });
  setTimeout(() => cancel.abort(), 150);
  await assert.rejects(move, { name: "AbortError" });
});

test("the login check reports the plan, a signed-out install, and a missing one", async () => {
  assert.deepEqual(await claudeCodeLogin(), { installed: true, signedIn: true, onPlan: true, plan: "pro" });

  process.env.FAKE_CLAUDE_SIGNED_OUT = "1";
  assert.deepEqual(await claudeCodeLogin(), { installed: true, signedIn: false, onPlan: false, plan: null });

  process.env.CLAUDE_BIN = path.join(scratch, "no-such-command");
  assert.deepEqual(await claudeCodeLogin(), { installed: false, signedIn: false });
});
