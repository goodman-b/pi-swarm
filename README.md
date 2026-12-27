# pi-swarm

pi-swarm runs several Pi agents in parallel on one goal. There is no
coordinator by default: it is a leaderless, self-organizing swarm. Drop a
goal and checkable done criteria onto a shared board, and the peers claim
slices, coordinate with `@mentions`, and post what they find on their own.
A separate verifier that did not take part then re-checks the findings from
source. Writes to your workspace stay off by default, and when you turn them
on they go through a sandboxed writer and a test gate first.

Running this from an agent orchestrator? Point it at [AGENTS.md](AGENTS.md).
It is written for autonomous operators (Antigravity / agy, Pi, Pi Roam,
Claude Code, Codex) with exact tool names, install commands, and safety rules.

![pi-swarm TUI overlay showing a four-peer run](https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/tui-overlay.png)

[![npm version](https://img.shields.io/npm/v/%40goodman-b%2Fpi-swarm)](https://www.npmjs.com/package/@goodman-b/pi-swarm)
[![Pi 1.12.0](https://img.shields.io/badge/Pi-1.12.0-blue)](https://pi.dev)
[![Pi Roam 1.12.0](https://img.shields.io/badge/Pi%20Roam-1.12.0-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-green)](LICENSE)
[![CI](https://github.com/goodman-b/pi-swarm/actions/workflows/test.yml/badge.svg)](https://github.com/goodman-b/pi-swarm/actions/workflows/test.yml)

## What makes pi-swarm different

- **Leaderless and self-organizing by default.** No manager, no coordinator
  bottleneck. Peers claim work on a shared board and coordinate with
  `@mentions`. A coordinator is completely optional.
- **Built for agent orchestrators.** Drive it from Antigravity (agy), Pi,
  Pi Roam 1.12.0, or any coding agent. It ships [AGENTS.md](AGENTS.md)
  specifically for autonomous operators.
- **No hardcoded peer cap.** Stress-tested up to 999 parallel Gemini agents.
  Sane defaults: 4 peers, 8 concurrent.
- **Independent harvest verifier.** A fresh agent that never participated
  re-reads source files before writing `REPORT.md`.
- **Fail-closed bwrap sandbox and real test gate** for optional workspace
  writes. `apply: true` fails closed headlessly and refuses no-op gates.

Inspired by the Hugging Face incident :)

## Quick start

Install it as a Pi extension:

```bash
pi install npm:@goodman-b/pi-swarm
```

Install it as a Pi Roam 1.12.0 plugin:

```bash
pi-roam plugin install npm:@goodman-b/pi-swarm --yes && pi-roam plugin list --json
```

Then start a run:

```text
/swarm
```

Pick "new swarm", give it a goal and a definition of done, and watch the
dashboard. Four peers is the default. A read-only run touches nothing in your
workspace.

Requirements: Node >= 22.19.0, Python 3, and Pi 1.12.0. The optional writer
also needs Linux with a working `bwrap`. Pi Roam bundles its own Node
(>= 26.15.1); see the Pi Roam note below.

## How it works

![Architecture: goal and done criteria, shared board, parallel peers, harvest verifier, optional writer and fail-closed gate](https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/architecture.png)

1. You (or an agent orchestrator) drop a goal and a definition of done onto
   the board. There is no coordinator by default. Write the done as something
   checkable: "every finding cites file:line and the verifier re-reads it".
   A count like "find 10 bugs" is not a definition of done.
2. Peers read the board, claim a slice, and post findings as they go. Nobody
   assigns work. A claim is a file lock, so two peers do not take the same
   slice by accident. The board is append-only JSONL, so a cancelled run
   still leaves a full record.
3. When the peers finish, the harvest session starts. It never worked on the
   task. It re-derives the findings from source and writes `REPORT.md`. If
   the peers did not finish, the harvest says so instead of guessing.
4. Only then, if you asked for it, an optional writer session applies the verified
   changes in a `bwrap` sandbox and runs your gate. The gate decides whether
   the changes land.

![swarm-board CLI: team, claims, and log output](https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/swarm-board.png)

The `board/swarm-board` script is the board on its own. It runs with Python 3
and needs no daemon. Peers use `post`, `claim`, `release`, `inbox`, `done`,
and `blocked`. `team`, `claims`, `log`, and `goal` are for reading.

## Safety and sandbox

Read-only is the default. Peers get `read`, `grep`, `find`, `ls`, and the
board tool. No shell, no network, no writes except their own lane file.

Apply mode (`apply: true`) is different, and it has hard edges:

- The writer runs in `bwrap` with the network unshared, a read-only system
  tree, and the workspace mounted as an overlay. Writes go to a staging
  area, not to your workspace.
- The gate runs against a read-only view of the workspace. Any non-zero exit
  fails the whole apply run, including environmental failures such as a
  command that tries to write into the read-only workspace. The workspace
  stays untouched. It is the point of the gate.
- A gate that can never fail is rejected at launch. Empty, comment-only,
  `true`, `exit 0`, and echo-only gates do not count. A real gate like
  `npm test` does.
- Apply needs an interactive confirmation that names the workspace and the
  gate command. Headless runs cannot confirm, so headless `apply: true`
  fails closed.
- If no working `bwrap` is available, apply is refused. It is not downgraded
  to unsandboxed writes.
- The gate sees a read-only workspace, so point build output at `/tmp`
  (a fresh tmpfs in the box) where a command needs to write.
- Promotion copies files one by one. It is not atomic: a failure partway
  through can leave a partial change, with staging kept for inspection.
- Extension tools granted to peers run in the host process, outside the
  sandbox. Peer reads also use the host user's file access. The box limits
  the writer's shell, not everything a peer can read.

## Settings

Settings live in `~/.pi/swarm.json`. `/swarm settings` edits most of them;
`grants` is JSON-only. A bad field falls back to its default. An unreadable
file runs on defaults and refuses to save until you fix it.

| Key | Default | Meaning |
|---|---|---|
| `defaultAgents` / `maxAgents` | 4 / 16 | Roster size, and the ceiling per launch. No hardcoded ceiling in code; raise with care, along with `runTokenCap` and `wallSeconds` |
| `defaultModel` / `defaultEffort` | session model / `low` | Model and effort for all phases |
| `peerMaxTurns` / `harvestMaxTurns` / `reduceMaxTurns` / `graceTurns` | 80 / 30 / 30 / 3 | Turn budgets per phase |
| `maxConcurrent` | 8 | Peer sessions running at once; the rest queue |
| `wallSeconds` | 3600 | Per-phase deadline in seconds. `0` turns it off |
| `runTokenCap` | 1000000 | Aggregate peer token stop trigger. `0` turns it off |
| `gateTimeoutSeconds` | 120 | Seconds allowed for the apply gate. Range 10–3600 |
| `boardRoot` | `~/.pi/swarm-boards` | Where run boards and reports live |
| `widget` / `notifyOnSettle` | true / true | Status widget and settle notification |
| `refreshMs` | 2000 | Dashboard refresh interval |
| `defaultToolkit` | `minimal` | `minimal`, `grants`, or `inherit` |
| `defaultTools` | `[]` | Grant names to add by default |
| `grants` | `{}` | Named tool grants. Ships empty; see below |
| `sandbox` | `auto` | `auto` or `off`. `off` refuses apply |

Budgets are re-read at the start of each run, so editing the file takes
effect on the next run without a reload. `run.json` records the limits that
were actually in force.

A grant is a named capability: an extension file plus the tool names it
exposes. The registry ships empty on purpose. Example:

```json
{ "grants": { "web": { "path": "/home/me/web-extension/index.ts",
                       "tools": ["web_search", "fetch_content"],
                       "effects": ["public-network"], "label": "Web" } } }
```

`effects` is a label shown to peers. It is not an enforcement mechanism.

## Commands and tools

| Command / tool | What it does |
|---|---|
| `/swarm` | Home menu: current run, new swarm, runs, settings |
| `/swarm new` | Launch form: goal, done, peers, model, toolkit, writer toggle, gate |
| `/swarm <run>` or `/swarm status [run]` | Live dashboard: Overview, Board, Peers, Report |
| `/swarm board` · `/swarm peek peer-1` | Board tab, or one peer's transcript |
| `/swarm runs` · `/swarm all` | Session history, or all sessions |
| `/swarm settings` · `/swarm cancel` | Edit settings, or stop the current run |
| `swarm_start({goal, done, agents?, model?, effort?, apply?, reduceGate?, ...})` | Start a run in the background. Read-only unless `apply: true` |
| `swarm_status({runId?})` | Progress and artifact paths |
| `swarm_steer({peer, message})` | Correct a running peer, harvest, or reduce |
| `swarm_cancel({})` | Stop the current run. Board and reports survive |

Dashboard keys: Tab switches sections, `f` filters the board, Enter opens a
peer's transcript, `s` steers a running peer, `x` cancels.

A run leaves `board.jsonl`, one `lanes/*.md` per peer, `REPORT.md`, and full
transcripts under `~/.pi/swarm-boards/<session>/<run>/`. A four-peer audit
of a roughly 1,800-line package used 260k–460k tokens and 20–40 minutes in
local runs. That is a measurement, not a promise.

## Pi Roam

The same npm package works as a Pi Roam 1.12.0 plugin. Pi Roam installs it
with `pi-roam plugin install npm:@goodman-b/pi-swarm --yes` and checks it with
`pi-roam plugin check --json`. The plugin registers swarm tools
(`goodmanb__piswarm__run__start`, `__read`, `__board`, `__update`,
`__cancel`) and a run status view. Launching peers stays with the Pi CLI
extension's `swarm_start`. Classic Pi CLI use is unchanged: `pi install`
loads the same extension, and headless sessions get plain-text status instead
of the dashboard. See [AGENTS.md](AGENTS.md) for the exact tool tables.

Node versions differ by host. The Pi CLI needs Node >= 22.19.0. Pi Roam
1.12.0 bundles Node >= 26.15.1, so the Roam install does not use your system
Node.

## Tests

```bash
npm test
```

The suite is offline. It makes no model calls and needs no network. It runs
against the Pi SDK it finds and prints the version first, so a green run
says which Pi it tested. CI pins Pi 1.12.0. A live smoke test against a
real model is separate, and the writer path also gets a live apply smoke on
a throwaway workspace before a release.

## License

MIT. See [LICENSE](LICENSE).