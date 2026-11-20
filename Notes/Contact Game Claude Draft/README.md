# Contact

The word game Contact, for one person and three bots. One player holds a secret word and
the other three seek it, passing each other clues to force out its letters while the
holder tries to block them. Whoever names the word holds the next one, so you play both
sides: holding a word against three bots, and seeking a bot's word alongside the other two.

Everything is typed, and a contact runs on a visible 10-second clock.

The bots are Claude models, and they run on your own Claude login. There is no API key to
set up.

## Play

You need:

- [Node.js](https://nodejs.org) 20 or newer
- [Claude Code](https://code.claude.com), signed in with your Claude plan (run `claude`
  once and type `/login`)

On a Mac, double-click `Contact.command`. It installs what the game needs the first time,
starts it, and opens your browser.

Anywhere else, or if the double-click is refused:

```bash
npm install
npm start
```

Then open http://localhost:3210.

## Whose Claude account the bots use

Yours, on your computer. Someone else's, on theirs.

For each bot move the game runs the `claude` command already installed on the computer,
once, non-interactively. Claude Code signs in the way it always does, so the move counts
against whoever is signed in there. The game has no credentials of its own and never reads,
stores, or sends any. Give this folder to someone else and the bots run on their login.

- **What it uses.** A turn is up to seven short calls: the clue, up to two seekers deciding
  whether to call contact, the holder's attempt to block when a bot holds the word, and up
  to three guesses at the word. Each is a couple of thousand tokens in and a few hundred
  out. They count toward the same usage limits as the rest of your Claude Code use.
- **No surprise billing.** The game always names the model (Haiku, Sonnet or Opus), never
  your default, and removes `ANTHROPIC_API_KEY` from what Claude Code sees, so a move
  cannot land on an API key or on usage credits by accident.
- **No tools.** A bot process is started with every tool switched off and none of your
  Claude Code setup loaded (CLAUDE.md, hooks, plugins, MCP servers, skills), in an empty
  folder of its own, and it saves no session.
- **Plans without Opus.** If your plan cannot use a bot's model, that bot steps down to the
  next one (Opus to Sonnet to Haiku). Its card shows the model that actually answered.
- **Not signed in.** If Claude Code is missing or signed out, the page says so and you get
  offline practice bots, which clue with fill-in-the-blank patterns (`C A _ D _ E`) and cannot read a clue you write.
  Sign in and reload the page; the server does not need restarting.

### Before you share it widely

Anthropic's terms say it "does not permit third-party developers to offer Claude.ai login
into their own applications, or to route requests through Free, Pro, Max, or Ultra plan
credentials on behalf of their users", and also that this does not "prevent an end user
from signing in to the unmodified Claude Code binary with their own Claude subscription".
This game is built to stay on the second side of that line: it only ever runs the player's
own, unmodified Claude Code. The published terms do not discuss this exact arrangement,
though, so for anything beyond you and people you know, ask Anthropic first.

A hosted version that many people play over the internet cannot run on anyone's Claude
plan. That is what the API mode below is for.

## Settings

| Variable            | Default     | What it does                                                    |
| ------------------- | ----------- | --------------------------------------------------------------- |
| `CONTACT_BOTS`      | unset       | `practice` forces the offline bots. `api` uses an API key.      |
| `CLAUDE_BIN`        | `claude`    | Path to the Claude Code command, if it is not on your `PATH`    |
| `PORT`              | `3210`      | Port to listen on                                               |
| `HOST`              | `127.0.0.1` | Address to bind. Local only unless you change this.             |
| `CONTACT_OPEN`      | unset       | `1` opens the browser on start. `Contact.command` sets it.      |
| `ANTHROPIC_API_KEY` | none        | Only read with `CONTACT_BOTS=api`. May be put in a `.env` file. |

`CONTACT_BOTS=api` (or `npm run api`) calls the Anthropic API directly and bills the key.
That path has only been run against a stand-in for the API, never the real one.

## How a round goes

1. The seekers take turns giving a clue for a word that starts with the letters exposed so
   far. On your turn you type a word and a clue for it, or skip.
2. Any other seeker who knows the clued word calls contact, and the clock starts at 10.
   Other seekers can join in until it runs out. As a seeker you call contact by typing the
   word.
3. The holder blocks by naming the clued word before zero, and may try from the moment the
   clue appears. A wrong answer from the holder is a word the table now knows is not the
   secret.
4. If the block fails and any seeker who called contact has the clue-giver's word, the
   holder exposes the next letter.
5. After every exposed letter and every block, each seeker gets one guess at the secret
   word. The guesses are made at the same time and shown together. Wrong ones are ruled
   out.
6. A seeker who names the word ends the round and holds the next word. If two name it at
   once, the seeker whose clue opened the guessing is first, then turn order.

Every word you type in a round has to start with the exposed letters, so its box comes with
them already locked in and you type only the rest: with `CA` exposed, typing `ndle`
answers `candle`. If the word is the exposed letters and nothing more, press Enter twice.

A round also ends if seekers make contact on the secret word itself, which the holder
cannot block, or if its last letter is exposed. In both cases the clue-giver holds the
next word.

You choose at the start whether you or a bot holds the first word. A bot that wins a round
picks its own word, of 5 to 10 letters.

### What counts as close enough

Blocks and contacts are judged by `server/match.js`:

- The same word in another form counts: `candles` for `candle`, `colour` for `color`.
- A different real word does not: `stomp` will not block `stamp`.
- Otherwise your typos are forgiven, one slip for a 4 or 5 letter word, two up to 8
  letters, three beyond that, provided no real word is closer to what you typed.
- A word of 5 letters or fewer has to be typed in full, so `cas` does not block `cash`.

Naming the secret word is stricter. Another form of it does not count (`castles` is not
`castle`), though a regional spelling does, and so does a typo of yours that is not itself
a word.

## The bots

| Bot    | Asks Claude Code for | Steps down to   |
| ------ | -------------------- | --------------- |
| Haiku  | `haiku`              |                 |
| Sonnet | `sonnet`             | `haiku`         |
| Opus   | `opus`               | `sonnet`, `haiku` |

Each has its own style of clue. The roster, the countdown length, and the three difficulty
levels are all in `server/config.js`. The prompts are in `server/bots/prompts.js`.

### A bot holding the word

A bot reads a clue as fast as the bots seeking do, and left alone would block nearly every
contact. So a bot holder answers on a person's clock: it gets one answer per clue, and
says it between 6 and 16 seconds after the clue appears when it is certain, between 10 and
22 when it is only fairly sure, and not at all below that. Call contact quickly and it
often runs out of time. The numbers are `DEFENDER_REACTION_SECONDS` in `server/config.js`,
and the difficulty level scales them.

## Layout

```
Contact.command     Double-click launcher (macOS)
server/
  index.js          HTTP and WebSocket server, one table per browser connection
  session.js        The run of rounds: who holds the word next, and the tally
  game.js           One round: the rules and the clock
  match.js          Whether two typed words are the same word
  words.js          The dictionary (SCOWL lists, by how common a word is)
  config.js         Tunables
  bots/
    claude-code.js  A bot played through Claude Code on the player's login
    api.js          A bot played through the Anthropic API with a key
    practice.js     A bot that needs neither
    moves.js        The five things a bot can be asked to do
    prompts.js      What the Claude bots are told
public/             The page: index.html, style.css, app.js
test/               node --test
test-support/       A stand-in `claude` command the tests run against
```

`game.js` knows nothing about sockets or models. A bot is an object with five methods
(`pickSecret`, `defend`, `giveClue`, `guess`, `guessSecret`); the one person at the table
makes their moves through methods on the round, and it reports state through a callback.
The published state is that one person's view, with the secret in it only while they hold
it. An online version with several people would need a view per player and each person's
moves routed by who they are.

## Tests

```bash
npm test
```

Built and played on macOS with Claude Code 2.1.311. It has not been run on Windows or
Linux. On Windows, install Claude Code with its native installer so that `claude` is a
program Node can start directly.
