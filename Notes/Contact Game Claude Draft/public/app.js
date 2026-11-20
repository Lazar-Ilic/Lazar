// The player's screen. The server owns the game; this renders each state it publishes
// and sends back what the player types.

const $ = (id) => document.getElementById(id);

const ui = {
  quit: $("quit"),
  offline: $("offline"),
  setup: $("setup"),
  roster: $("roster"),
  notice: $("notice"),
  setupForm: $("setup-form"),
  secretField: $("secret-field"),
  secret: $("secret"),
  secretHint: $("secret-hint"),
  difficulties: $("difficulties"),
  start: $("start"),
  rules: $("rules"),
  table: $("table"),
  wordLabel: $("word-label"),
  tiles: $("tiles"),
  exposed: $("exposed"),
  roundLabel: $("round-label"),
  roundNote: $("round-note"),
  players: $("players"),
  clueFrom: $("clue-from"),
  clue: $("clue"),
  clock: $("clock"),
  clockRing: $("clock-ring"),
  clockNumber: $("clock-number"),
  composeForm: $("compose-form"),
  clueWord: $("clue-word"),
  clueText: $("clue-text"),
  composeNote: $("compose-note"),
  skipClue: $("skip-clue"),
  answer: $("answer"),
  call: $("call"),
  guessForm: $("guess-form"),
  guess: $("guess"),
  guessButton: $("guess-button"),
  sitOut: $("sit-out"),
  note: $("note"),
  misses: $("misses"),
  verdict: $("verdict"),
  verdictTitle: $("verdict-title"),
  verdictBody: $("verdict-body"),
  window: $("window"),
  guesses: $("guesses"),
  secretForm: $("secret-form"),
  secretGuess: $("secret-guess"),
  passGuess: $("pass-guess"),
  windowNote: $("window-note"),
  wordForm: $("word-form"),
  nextSecret: $("next-secret"),
  nextSecretHint: $("next-secret-hint"),
  next: $("next"),
  log: $("log"),
  logEmpty: $("log-empty"),
};

// A word that has to start with the exposed letters comes with them already in its box:
// they sit locked in front of the input, and the player types only the rest.
const forcedLetters = document.querySelectorAll(".forced-letters");

// How long the button under a verdict stays inert, so an Enter meant for the box above
// does not skip the result.
const NEXT_GUARD_MS = 700;
const URGENT_MS = 3000;

const STATUS_TEXT = {
  picking: "choosing a word…",
  cluing: "writing a clue…",
  clued: "gave the clue",
  thinking: "thinking…",
  contact: "Contact!",
  guessing: "guessing…",
  guessed: "has guessed",
};

const OUTCOME_TAG = {
  blocked: "Blocked",
  contact: "Contact",
  mismatch: "Missed",
  no_contact: "No takers",
  pass: "Skipped",
};

let socket = null;
let hello = null;
let playing = false; // false on the setup screen, where a stale game message is ignored
let state = null;
let clockSkew = 0; // the server's clock minus ours
let ticking = false;
let shownTurn = null;
let guardedFor = null;
let confirmingBare = null; // the box whose forced letters, alone, the next Enter will send

function h(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value == null || value === false) continue;
    node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children.flat().filter((child) => child != null && child !== false));
  return node;
}

// Shows or hides an element, and says whether it has just appeared.
function show(element, visible) {
  const appeared = element.hidden && visible;
  element.hidden = !visible;
  return appeared;
}

const said = (word) => h("b", { class: "said" }, word);
const plural = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

// Talking about the players. The person reading is "you"; everyone else has a name.
const isMe = (id) => id === state.you;
const playerOf = (id) => state.players.find((player) => player.id === id);
const who = (id) => (isMe(id) ? "you" : playerOf(id).name);
const Who = (id) => (isMe(id) ? "You" : playerOf(id).name);
const whose = (id) => (isMe(id) ? "your" : `${playerOf(id).name}'s`);
const Whose = (id) => (isMe(id) ? "Your" : `${playerOf(id).name}'s`);
const holds = (id) => (isMe(id) ? "you hold" : `${playerOf(id).name} holds`);
const has = (id) => (isMe(id) ? "You have" : `${playerOf(id).name} has`);

function listOf(ids, { start = false } = {}) {
  // "You" reads best at the front of a list.
  const names = [...ids].sort((a, b) => isMe(b) - isMe(a)).map((id, index) => (index === 0 && start ? Who(id) : who(id)));
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// Connection

function connect() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  socket = new WebSocket(`${scheme}://${location.host}/ws`);
  socket.addEventListener("message", (event) => receive(JSON.parse(event.data)));
  socket.addEventListener("close", () => {
    ui.offline.hidden = false;
    for (const control of document.querySelectorAll("main button, main input")) control.disabled = true;
  });
}

function send(message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function receive(message) {
  if (message.type === "hello") {
    hello = message;
    renderSetup();
    return;
  }
  if (!playing) return;
  switch (message.type) {
    case "setup_error":
      showWordProblem(message.message);
      break;
    case "state":
      applyState(message.state);
      break;
    case "block_result":
      showBlockResult(message);
      break;
    case "input_error":
      (state?.phase === "guessing" ? ui.windowNote : ui.note).textContent = message.message;
      break;
    case "clue_error":
      ui.composeNote.textContent = message.message;
      break;
    case "error":
      showFailure(message.message);
      break;
  }
}

// Setup

function wordHint() {
  return `${hello.secretMinLength} to ${hello.secretMaxLength} letters, and a word a dictionary would list.`;
}

function showHint(element, text, isProblem = false) {
  element.textContent = text;
  element.toggleAttribute("data-problem", isProblem);
}

// A word was refused: on the setup screen, or when choosing one for the next round.
function showWordProblem(text) {
  if (ui.table.hidden) {
    playing = false;
    ui.start.disabled = false;
    showHint(ui.secretHint, text, true);
    ui.secret.focus();
  } else {
    showHint(ui.nextSecretHint, text, true);
    ui.wordForm.querySelector("button").disabled = false;
    ui.nextSecret.focus();
  }
}

// Who is playing the bots, and whose account their moves land on.
function describeBots() {
  const practice = "these are the offline practice bots, which clue with fill-in-the-blank patterns instead of riddles and cannot read a clue you write.";
  if (hello.mode === "claude-code" && hello.onPlan) {
    const plan = hello.plan ? `Claude ${hello.plan[0].toUpperCase()}${hello.plan.slice(1)} plan` : "Claude plan";
    return {
      kind: "info",
      text: `The bots run through Claude Code on this computer, signed in as you. Their moves count toward your ${plan}'s usage limits.`,
    };
  }
  if (hello.mode === "claude-code") {
    return {
      kind: "info",
      text: "The bots run through Claude Code on this computer. It is signed in with an API key or a cloud provider rather than a Claude plan, so their moves are billed there.",
    };
  }
  if (hello.mode === "api") {
    return { kind: "info", text: "The bots call the Anthropic API and are billed to the key in ANTHROPIC_API_KEY." };
  }
  if (hello.reason === "not_installed") {
    return {
      kind: "warn",
      text: `Claude Code was not found on this computer, so ${practice} To play against Claude, install Claude Code, sign in with your Claude plan, and reload this page.`,
    };
  }
  if (hello.reason === "signed_out") {
    return {
      kind: "warn",
      text: `Claude Code is installed but not signed in, so ${practice} To play against Claude, run "claude" in a terminal, type /login, and reload this page.`,
    };
  }
  return { kind: "info", text: `You asked for practice mode, so ${practice}` };
}

function renderSetup() {
  const names = hello.bots.map((bot) => bot.name);
  ui.roster.textContent =
    hello.mode === "practice" ? "three bots" : `three Claude models (${names.join(", ")})`;
  const { kind, text } = describeBots();
  ui.notice.textContent = text;
  ui.notice.dataset.kind = kind;
  ui.notice.hidden = false;

  ui.secret.maxLength = hello.secretMaxLength;
  ui.nextSecret.maxLength = hello.secretMaxLength;
  showHint(ui.secretHint, `${wordHint()} The bots see only the first letter.`);

  ui.difficulties.replaceChildren(
    ...hello.difficulties.map((level) =>
      h(
        "label",
        { class: "level" },
        h("input", {
          type: "radio",
          name: "difficulty",
          value: level.id,
          checked: level.id === hello.defaultDifficulty,
        }),
        h("strong", {}, level.label),
        h("span", {}, level.blurb),
      ),
    ),
  );

  ui.rules.replaceChildren(
    ...[
      "The seekers take turns giving a clue for a word that starts with the letters exposed so far.",
      `Any other seeker who knows the word calls contact, and the clock starts at ${hello.countdownSeconds}.`,
      "The holder blocks by typing the clued word before zero. Typos and near-misses count.",
      "If the block fails and a seeker who called contact has the word, the holder exposes the next letter.",
      "After every exposed letter and every block, each seeker gets one guess at the secret word.",
      "Name the word and the round is yours: you hold the next one.",
    ].map((rule) => h("li", {}, h("span", {}, rule))),
  );

  ui.start.disabled = false;
  ui.secret.focus();
}

function chosenHolder() {
  return new FormData(ui.setupForm).get("holder");
}

ui.setupForm.addEventListener("change", () => {
  ui.secretField.hidden = chosenHolder() === "bot";
});

ui.secret.addEventListener("input", () =>
  showHint(ui.secretHint, `${wordHint()} The bots see only the first letter.`),
);

ui.setupForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const holder = chosenHolder();
  const secret = ui.secret.value.trim();
  if (holder === "you" && !secret) {
    ui.secret.focus();
    return;
  }
  ui.start.disabled = true;
  playing = true;
  send({ type: "start", holder, secret, difficulty: new FormData(ui.setupForm).get("difficulty") });
});

function showSetup() {
  playing = false;
  state = null;
  shownTurn = null;
  guardedFor = null;
  ui.table.hidden = true;
  ui.quit.hidden = true;
  ui.setup.hidden = false;
  ui.secret.value = "";
  ui.start.disabled = false;
  showHint(ui.secretHint, `${wordHint()} The bots see only the first letter.`);
  (ui.secretField.hidden ? ui.start : ui.secret).focus();
}

ui.quit.addEventListener("click", () => {
  send({ type: "quit" });
  showSetup();
});

// The table

function applyState(next) {
  const previous = state;
  state = next;
  clockSkew = next.serverNow - Date.now();
  if (ui.table.hidden) {
    ui.setup.hidden = true;
    ui.table.hidden = false;
    ui.quit.hidden = false;
  }
  renderWord(previous);
  renderPlayers();
  renderStage();
  renderLog();
}

function renderWord(previous) {
  const { secret, prefix, defender, phase } = state;
  const sameRound = previous?.round === state.round;
  const tile = (letter, index, exposed) =>
    h(
      "span",
      {
        class: "tile",
        "data-exposed": exposed,
        "data-fresh": sameRound && exposed && index >= previous.prefix.length && phase !== "over",
      },
      letter,
    );

  if (secret) {
    // You hold the word, or the round is over and it is out.
    const out = phase === "over";
    ui.tiles.replaceChildren(...[...secret].map((letter, index) => tile(letter, index, out || index < prefix.length)));
    ui.wordLabel.textContent = out ? "The word" : "Your word";
    ui.exposed.textContent = out ? `Found after ${plural(state.history.length, "clue")}` : `${prefix.length} of ${secret.length} letters exposed`;
  } else {
    ui.tiles.replaceChildren(
      ...[...prefix].map((letter, index) => tile(letter, index, true)),
      h("span", { class: "tile", "data-unknown": true }, "?"),
    );
    ui.wordLabel.textContent = `${Whose(defender)} word`;
    ui.exposed.textContent = prefix ? `${plural(prefix.length, "letter")} exposed, length unknown` : "Being chosen";
  }
  ui.roundLabel.textContent = `Round ${state.round}`;
  ui.roundNote.textContent = isMe(defender) ? "You hold the word" : `${playerOf(defender).name} holds the word, you seek`;
}

function renderPlayers() {
  ui.players.replaceChildren(
    ...state.players.map((player) =>
      h(
        "li",
        {
          class: "player",
          "data-player": player.id,
          "data-status": player.status,
          "data-holder": player.id === state.defender,
        },
        h("span", { class: "player-name" }, isMe(player.id) ? "You" : player.name),
        h(
          "span",
          { class: "player-sub" },
          player.id === state.defender ? "holds the word" : (player.model ?? "seeking"),
        ),
        h("span", { class: "player-status" }, STATUS_TEXT[player.status] ?? ""),
        h("span", { class: "player-found" }, player.found ? `${player.found} found` : ""),
      ),
    ),
  );
}

function callText() {
  const { phase, turn, defender } = state;
  const counting = phase === "countdown";
  const callers = listOf(turn.contactors, { start: true });
  if (state.role === "defender") {
    return counting
      ? `${callers} called contact. Type ${whose(turn.giver)} word to block it.`
      : "Know it already? Block now. The clock starts when a seeker calls contact.";
  }
  const deadline = `${has(defender)} until zero to block.`;
  if (isMe(turn.giver)) {
    return counting ? `${callers} called contact. ${deadline}` : "Your clue is out. Waiting for a seeker to call contact.";
  }
  if (turn.mine.word) return `You called contact with ${turn.mine.word.toUpperCase()}. ${counting ? deadline : ""}`;
  if (turn.mine.satOut) return "You are sitting this one out.";
  return counting ? `${callers} called contact. Type the word to join in.` : "Know the word? Type it to call contact.";
}

function renderStage() {
  const { phase, turn } = state;
  const holding = state.role === "defender";
  const key = `${state.round}:${turn?.n ?? 0}`;
  if (key !== shownTurn) {
    shownTurn = key;
    for (const input of [ui.guess, ui.secretGuess, ui.clueWord, ui.clueText]) input.value = "";
    for (const note of [ui.note, ui.windowNote, ui.composeNote]) note.textContent = "";
    confirmingBare = null;
  }
  for (const letters of forcedLetters) letters.textContent = state.prefix;

  // Whose clue it is, and the clue
  let waiting = null;
  if (!turn) {
    ui.clueFrom.textContent = `Round ${state.round}`;
    ui.clueFrom.removeAttribute("data-player");
    waiting = `${Who(state.defender)} is choosing a word…`;
  } else {
    ui.clueFrom.textContent = `Clue ${turn.n} · ${Who(turn.giver)}`;
    ui.clueFrom.dataset.player = turn.giver;
    if (phase === "compose") waiting = "Your turn to give a clue.";
    else if (phase === "thinking") waiting = `${Who(turn.giver)} is writing a clue…`;
    else if (!turn.clue) waiting = `${Who(turn.giver)} gave no clue.`;
  }
  ui.clue.toggleAttribute("data-pending", waiting !== null);
  ui.clue.textContent = waiting ?? turn.clue;

  // Your turn to give a clue
  if (show(ui.composeForm, phase === "compose")) ui.clueWord.focus();

  // A clue is out
  const live = phase === "clue" || phase === "countdown";
  const canBlock = live && holding;
  const canCall = live && !holding && !isMe(turn.giver) && turn.mine.word === undefined && !turn.mine.satOut;
  ui.answer.hidden = !live;
  if (live) {
    ui.guessForm.hidden = !(canBlock || canCall);
    ui.guess.disabled = !(canBlock || canCall);
    ui.guessButton.textContent = holding ? "Block" : "Contact";
    ui.sitOut.hidden = !(canCall && phase === "clue");
    if ((canBlock || canCall) && document.activeElement !== ui.guess) ui.guess.focus();
    ui.call.textContent = callText();
    ui.call.toggleAttribute("data-live", phase === "countdown");
    ui.misses.replaceChildren(...turn.misses.map((word) => h("li", {}, word)));
  }

  renderClock();
  if (phase === "countdown" && !ticking) {
    ticking = true;
    requestAnimationFrame(tick);
  }

  const settled = phase === "guessing" || phase === "reveal" || phase === "over";
  ui.verdict.hidden = !settled;
  if (settled) renderVerdict();
}

// The clock

function millisecondsLeft() {
  return Math.max(0, state.turn.deadline - (Date.now() + clockSkew));
}

function renderClock() {
  const { phase, turn } = state;
  const total = state.countdownSeconds * 1000;
  let left = total;
  let mode = "idle";
  if (phase === "clue") {
    mode = "armed";
  } else if (phase === "countdown") {
    left = millisecondsLeft();
    mode = left <= URGENT_MS ? "urgent" : "running";
  } else if (turn?.outcome === "blocked") {
    left = turn.msLeft ?? total;
    mode = "blocked";
  } else if (turn?.outcome && turn.deadline) {
    left = 0;
    mode = "expired";
  }
  ui.clock.dataset.mode = mode;
  ui.clockNumber.textContent = String(Math.ceil(left / 1000));
  ui.clockRing.style.strokeDashoffset = String(100 - (left / total) * 100);
}

function tick() {
  if (state?.phase !== "countdown") {
    ticking = false;
    return;
  }
  renderClock();
  requestAnimationFrame(tick);
}

// Your moves

// The word in a box whose first letters are forced: those letters, then what was typed.
// Nothing typed means the forced letters alone, which is seldom the word meant, so that
// takes a second Enter.
function forcedWord(input, note) {
  const rest = input.value.trim();
  if (!rest && confirmingBare !== input) {
    confirmingBare = input;
    const letters = state.prefix.toUpperCase();
    note.textContent = `Nothing typed after ${letters}. Press Enter again if the word is just ${letters}.`;
    return null;
  }
  confirmingBare = null;
  return state.prefix + rest;
}

for (const [input, note] of [
  [ui.guess, ui.note],
  [ui.clueWord, ui.composeNote],
]) {
  input.addEventListener("input", () => {
    if (confirmingBare === input) note.textContent = "";
    confirmingBare = null;
  });
}

ui.guessForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (ui.guess.disabled) return;
  const text = forcedWord(ui.guess, ui.note);
  if (!text) return;
  ui.guess.value = "";
  ui.note.textContent = "";
  send({ type: state.role === "defender" ? "block" : "contact", text });
});

ui.guessForm.addEventListener("animationend", () => ui.guessForm.removeAttribute("data-shake"));

function showBlockResult({ result }) {
  if (result === "blocked") return;
  ui.guessForm.setAttribute("data-shake", "");
  if (result === "own_secret") ui.note.textContent = "That is your own word. You cannot block with it.";
}

ui.sitOut.addEventListener("click", () => send({ type: "sit_out" }));

ui.composeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const clue = ui.clueText.value.trim();
  if (!clue) {
    ui.composeNote.textContent = "Give both a word and a clue for it.";
    return;
  }
  const word = forcedWord(ui.clueWord, ui.composeNote);
  if (!word) return;
  ui.composeNote.textContent = "";
  send({ type: "clue", word, clue });
});

ui.skipClue.addEventListener("click", () => send({ type: "skip_clue" }));

ui.secretForm.addEventListener("submit", (event) => {
  event.preventDefault();
  // The secret is always longer than its exposed letters, so those alone are no guess.
  const rest = ui.secretGuess.value.trim();
  if (!rest) return;
  ui.windowNote.textContent = "";
  send({ type: "guess_secret", text: state.prefix + rest });
});

ui.passGuess.addEventListener("click", () => send({ type: "pass_guess" }));

// Typing anywhere on the table goes to the answer box while a clue is open.
document.addEventListener("keydown", (event) => {
  if (ui.table.hidden || ui.answer.hidden || ui.guess.disabled || document.activeElement === ui.guess) return;
  if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) ui.guess.focus();
});

// Verdicts

function clueVerdict(turn) {
  const { giver, word } = turn;
  const holder = state.defender;
  const iHold = isMe(holder);
  switch (turn.outcome) {
    case "blocked": {
      const when =
        turn.msLeft == null
          ? "before anyone called contact"
          : `with ${(turn.msLeft / 1000).toFixed(1)} seconds on the clock`;
      const close = turn.blockedWith === word ? [] : [" ", said(turn.blockedWith), " was close enough."];
      return {
        tone: iHold ? "safe" : "danger",
        title: "Blocked.",
        body: [`${Whose(giver)} word was `, said(word), `. ${Who(holder)} stopped it ${when}.`, ...close],
      };
    }
    case "contact":
      return {
        tone: iHold ? "danger" : "safe",
        title: "Contact.",
        body: [
          `${Who(giver)} meant `,
          said(word),
          ` and ${listOf(turn.matched)} had it. The letter `,
          said(turn.revealedLetter ?? ""),
          " is exposed.",
        ],
      };
    case "mismatch": {
      const answers = Object.entries(turn.contactWords).flatMap(([id, answer], index) => [
        index ? " and " : "",
        `${who(id)} said `,
        said(answer),
      ]);
      return {
        tone: "warn",
        title: "No match.",
        body: [`${Who(giver)} meant `, said(word), ", but ", ...answers, ". Nothing is exposed."],
      };
    }
    case "no_contact":
      return { tone: "warn", title: "No takers.", body: [`${Who(giver)} meant `, said(word), ". Nobody called contact."] };
    default:
      return { tone: "warn", title: "Skipped.", body: [`${Who(giver)} gave no clue.`] };
  }
}

function roundVerdict() {
  const { result, secret, turn } = state;
  const { winner } = result;
  const next = ` Now ${holds(winner)} the next word.`;
  let body;
  if (result.reason === "guessed") {
    body = [`${Who(winner)} named `, said(secret), ` in the guesses after clue ${turn.n}.`, next];
  } else if (result.reason === "contact") {
    body = [
      `${Who(turn.giver)} clued `,
      said(secret),
      ` itself and ${listOf(turn.matched)} made contact on it, which cannot be blocked.`,
      next,
    ];
  } else {
    body = ["The contact on ", said(turn.word), " forced out the last letter of ", said(secret), ".", next];
  }
  const iHeld = isMe(state.defender);
  return { tone: isMe(winner) ? "safe" : iHeld ? "danger" : "warn", title: `${Who(winner)} found it.`, body };
}

function renderVerdict() {
  const { phase, turn } = state;
  const over = phase === "over";
  const { tone, title, body } = over ? roundVerdict() : clueVerdict(turn);
  ui.verdict.dataset.tone = tone;
  ui.verdictTitle.textContent = title;
  ui.verdictBody.replaceChildren(...body);

  // The guesses at the word that follow a block or an exposed letter
  const guessing = phase === "guessing";
  ui.window.hidden = !(guessing || turn.guesses);
  ui.guesses.replaceChildren(
    ...(turn.guesses ?? []).map((guess) =>
      h(
        "li",
        { "data-correct": guess.correct, "data-player": guess.player },
        h("span", { class: "guess-who" }, Who(guess.player)),
        guess.word ? said(guess.word) : h("span", { class: "small" }, "passed"),
      ),
    ),
  );
  const myTurnToGuess = guessing && state.role === "seeker" && turn.mine.guess === undefined;
  if (show(ui.secretForm, myTurnToGuess)) ui.secretGuess.focus();
  if (!guessing) ui.windowNote.textContent = "";
  else if (state.role === "defender") ui.windowNote.textContent = "The seekers are each taking a guess at your word.";
  else if (turn.mine.guess) ui.windowNote.textContent = `Your guess is in: ${turn.mine.guess.toUpperCase()}. Waiting for the others.`;
  else if (turn.mine.guess === null) ui.windowNote.textContent = "You passed. Waiting for the others.";

  // What comes next: the next clue, or the next round and who holds its word
  const myWordNext = over && isMe(state.result.winner);
  const appeared = show(ui.wordForm, myWordNext);
  if (appeared) {
    ui.nextSecret.value = "";
    showHint(ui.nextSecretHint, `${wordHint()} Not one already used.`);
  }
  ui.next.hidden = guessing || myWordNext;
  ui.next.textContent = over ? "Next round" : "Next clue";

  const settledKey = `${state.round}:${turn.n}:${phase}`;
  if (guessing || guardedFor === settledKey) return;
  guardedFor = settledKey;
  const button = myWordNext ? ui.wordForm.querySelector("button") : ui.next;
  button.disabled = true;
  setTimeout(() => {
    if (guardedFor !== settledKey || !ui.offline.hidden) return;
    button.disabled = false;
    (myWordNext ? ui.nextSecret : ui.next).focus();
  }, NEXT_GUARD_MS);
}

ui.next.addEventListener("click", () => {
  if (state?.failed) {
    showSetup();
    return;
  }
  ui.next.disabled = true;
  send({ type: state.phase === "over" ? "next_round" : "next" });
});

ui.nextSecret.addEventListener("input", () => showHint(ui.nextSecretHint, `${wordHint()} Not one already used.`));

ui.wordForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const secret = ui.nextSecret.value.trim();
  if (!secret) return;
  ui.wordForm.querySelector("button").disabled = true;
  send({ type: "next_round", secret });
});

function showFailure(message) {
  state = { ...(state ?? {}), failed: true };
  guardedFor = "failure";
  for (const section of [ui.answer, ui.composeForm, ui.window, ui.wordForm]) section.hidden = true;
  ui.verdict.dataset.tone = "danger";
  ui.verdictTitle.textContent = "The game stopped.";
  ui.verdictBody.textContent = message;
  ui.next.textContent = "Back to the start";
  ui.next.hidden = false;
  ui.next.disabled = false;
  ui.verdict.hidden = false;
  ui.table.hidden = false;
  ui.setup.hidden = true;
}

// Log

function renderLog() {
  ui.logEmpty.hidden = state.history.length > 0;
  ui.log.replaceChildren(
    ...[...state.history].reverse().map((turn) => {
      let words = turn.word;
      if (turn.outcome === "contact" && turn.revealedLetter) words += ` · exposed ${turn.revealedLetter}`;
      if (turn.outcome === "mismatch") words += ` · answered ${Object.values(turn.contactWords).join(", ")}`;
      const guesses = (turn.guesses ?? []).filter((guess) => guess.word);
      return h(
        "li",
        { class: "entry", "data-outcome": turn.outcome },
        h(
          "div",
          { class: "entry-head" },
          h("span", { class: "entry-n" }, String(turn.n)),
          h("span", { class: "entry-who", "data-player": turn.giver }, Who(turn.giver)),
          h("span", { class: "entry-tag" }, OUTCOME_TAG[turn.outcome]),
        ),
        turn.clue && h("p", { class: "entry-clue" }, turn.clue),
        turn.word && h("p", { class: "entry-word" }, words),
        guesses.length > 0 &&
          h(
            "p",
            { class: "entry-guesses" },
            "Guessed: ",
            ...guesses.flatMap((guess, index) => [
              index ? ", " : "",
              h("span", { "data-correct": guess.correct }, `${Who(guess.player)} ${guess.word}`),
            ]),
          ),
      );
    }),
  );
}

connect();
