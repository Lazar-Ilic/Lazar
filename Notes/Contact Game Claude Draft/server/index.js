// Serves the page and runs one game per browser connection.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { claudeCodeLogin, createClaudeCodeBot } from "./bots/claude-code.js";
import { createPracticeBot } from "./bots/practice.js";
import {
  BOTS,
  COUNTDOWN_SECONDS,
  DEFAULT_DIFFICULTY,
  DIFFICULTIES,
  SECRET_MAX_LENGTH,
  SECRET_MIN_LENGTH,
} from "./config.js";
import { Session } from "./session.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const publicDir = path.join(root, "public");

const envFile = path.join(root, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const HOST = process.env.HOST ?? "127.0.0.1";
const PORT = Number(process.env.PORT ?? 3210);

// Who plays the bots. Left unset, it is Claude Code under this computer's own login.
// CONTACT_BOTS=practice forces the offline bots, and CONTACT_BOTS=api bills an Anthropic
// API key instead of a Claude plan.
const wanted = process.env.CONTACT_BOTS;

let createApiBot = null;
if (wanted === "api") {
  const api = await import("./bots/api.js");
  if (!api.hasCredentials()) {
    console.error("CONTACT_BOTS=api needs ANTHROPIC_API_KEY, in the environment or in a .env file.");
    process.exit(1);
  }
  createApiBot = api.createApiBot;
}

// Bots are made fresh for each table, so nothing one learned about a model carries over.
const practiceBots = () => BOTS.map(createPracticeBot);

// The login is checked each time this is called, so signing in to Claude Code takes
// effect on a page reload without restarting the server.
async function chooseBots() {
  if (wanted === "practice") return { mode: "practice", reason: "requested", makeBots: practiceBots };
  if (wanted === "api") {
    return { mode: "api", makeBots: () => BOTS.map(createApiBot) };
  }
  const login = await claudeCodeLogin();
  if (!login.installed) return { mode: "practice", reason: "not_installed", makeBots: practiceBots };
  if (!login.signedIn) return { mode: "practice", reason: "signed_out", makeBots: practiceBots };
  return {
    mode: "claude-code",
    onPlan: login.onPlan,
    plan: login.plan,
    makeBots: () => BOTS.map(createClaudeCodeBot),
  };
}

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  const file = path.join(publicDir, path.normalize(pathname === "/" ? "/index.html" : pathname));
  if (request.method !== "GET" || !file.startsWith(publicDir + path.sep)) {
    response.writeHead(404).end("Not found");
    return;
  }
  try {
    const body = await readFile(file);
    response.writeHead(200, {
      "content-type": CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404).end("Not found");
  }
});

// Only the page this server served may open a game. Another site's script must not be
// able to start one and spend the player's Claude usage.
function fromOwnPage(request) {
  try {
    return new URL(request.headers.origin).host === request.headers.host;
  } catch {
    return false;
  }
}

const sockets = new WebSocketServer({ server, path: "/ws" });

sockets.on("connection", (socket, request) => {
  if (!fromOwnPage(request)) {
    socket.close(1008, "Cross-origin connections are not allowed");
    return;
  }

  let session = null;
  const send = (message) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  const choosing = chooseBots().then((choice) => {
    const { makeBots, ...about } = choice;
    send({
      type: "hello",
      ...about,
      bots: BOTS.map(({ id, name }) => ({ id, name })),
      countdownSeconds: COUNTDOWN_SECONDS,
      secretMinLength: SECRET_MIN_LENGTH,
      secretMaxLength: SECRET_MAX_LENGTH,
      difficulties: Object.entries(DIFFICULTIES).map(([id, { label, blurb }]) => ({ id, label, blurb })),
      defaultDifficulty: DEFAULT_DIFFICULTY,
    });
    return choice;
  });

  socket.on("message", async (data) => {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    const { makeBots } = await choosing;
    session ??= new Session({ send, makeBots });
    session.handle(message);
  });

  socket.on("close", () => session?.close());
});

function describeBots({ mode, reason, onPlan, plan }) {
  if (mode === "claude-code") {
    if (!onPlan) return "Claude Code, on this computer's login (which is not a Claude plan)";
    return `Claude Code, on this computer's Claude ${plan ? `${plan} ` : ""}plan`;
  }
  if (mode === "api") return `the Anthropic API (${BOTS.map((bot) => bot.apiModel).join(", ")})`;
  if (reason === "not_installed") {
    return "offline practice bots. Claude Code was not found: install it, sign in, and reload the page.";
  }
  if (reason === "signed_out") {
    return "offline practice bots. Claude Code is not signed in: run `claude`, type /login, and reload the page.";
  }
  return "offline practice bots";
}

function openInBrowser(url) {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  spawn(command, args, { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Start with another one: PORT=3211 npm start`);
    process.exit(1);
  }
  throw error;
});

server.listen(PORT, HOST, async () => {
  const url = `http://${HOST === "127.0.0.1" ? "localhost" : HOST}:${PORT}`;
  console.log(`Contact is running at ${url}`);
  console.log(`Bots: ${describeBots(await chooseBots())}`);
  if (process.env.CONTACT_OPEN === "1") openInBrowser(url);
});
