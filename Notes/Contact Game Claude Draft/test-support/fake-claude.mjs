// Stands in for the `claude` command in tests. It answers `auth status` and `--print`
// the way Claude Code does, and logs how it was called.
//
//   FAKE_CLAUDE_LOG        file to append one JSON line per call to
//   FAKE_CLAUDE_SIGNED_OUT set to "1" to behave as a logged-out install
//   FAKE_CLAUDE_FAILS      JSON map of model -> HTTP status to fail with, or "hang"

import { appendFileSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const valueOf = (flag) => args[args.indexOf(flag) + 1];
const signedOut = process.env.FAKE_CLAUDE_SIGNED_OUT === "1";

function log(entry) {
  if (!process.env.FAKE_CLAUDE_LOG) return;
  appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(entry) + "\n");
}

function finish(reply, code = 0) {
  process.stdout.write(JSON.stringify(reply));
  process.exit(code);
}

if (args[0] === "auth") {
  log({ call: "auth" });
  finish(
    signedOut
      ? { loggedIn: false, authMethod: "none" }
      : { loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro" },
    signedOut ? 1 : 0,
  );
}

const model = valueOf("--model");
log({
  call: "print",
  model,
  args,
  cwd: process.cwd(),
  prompt: readFileSync(0, "utf8"),
  sawApiKey: "ANTHROPIC_API_KEY" in process.env,
  sawSessionMarker: "CLAUDECODE" in process.env,
});

const failed = (status, result) =>
  finish({ type: "result", subtype: "success", is_error: true, api_error_status: status, result }, 1);

if (signedOut) failed(null, "Not logged in · Please run /login");

const failure = JSON.parse(process.env.FAKE_CLAUDE_FAILS ?? "{}")[model];
if (failure === "hang") {
  setInterval(() => {}, 1000);
} else if (failure === 429) {
  failed(429, "You've hit your session limit · resets 3pm");
} else if (failure) {
  failed(failure, `There's an issue with the selected model (${model}).`);
} else {
  const asked = JSON.parse(valueOf("--json-schema")).properties;
  const answer = { word: "candle" };
  if ("clue" in asked) answer.clue = "A wick runs through it";
  if ("confidence" in asked) answer.confidence = "certain";
  finish({
    type: "result",
    subtype: "success",
    is_error: false,
    api_error_status: null,
    structured_output: answer,
    modelUsage: { [`claude-${model}-5-5`]: { outputTokens: 40 } },
  });
}
