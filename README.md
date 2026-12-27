# pi-swarm

**Fast, low-RAM, leaderless multi-agent swarms for Pi & Pi Roam.** Drop a goal and checkable done criteria on a shared board — in-process peers claim slices, coordinate, and an independent harvest verifier re-checks everything from source before anything is reported or written.

![pi-swarm TUI overlay showing a four-peer run](https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/tui-overlay.png)

[![npm version](https://img.shields.io/npm/v/%40goodman-b%2Fpi-swarm)](https://www.npmjs.com/package/@goodman-b/pi-swarm)
[![Pi 1.12.0](https://img.shields.io/badge/Pi-1.12.0-blue)](https://pi.dev)
[![Pi Roam 1.12.0](https://img.shields.io/badge/Pi%20Roam-1.12.0-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-green)](LICENSE)
[![CI](https://github.com/goodman-b/pi-swarm/actions/workflows/test.yml/badge.svg)](https://github.com/goodman-b/pi-swarm/actions/workflows/test.yml)

```bash
pi install npm:@goodman-b/pi-swarm
```

```bash
pi-roam plugin install npm:@goodman-b/pi-swarm --yes
```

Then start a run with `/swarm`. Four read-only peers is the default; nothing in your workspace is touched until you explicitly ask for gated writes.

## Why pi-swarm?

Most Pi swarm extensions spawn one child `pi` process per peer. pi-swarm runs peers as in-process Pi SDK sessions in a single Node process — and that one decision drives most of the differences:

| | Typical child-process swarm | pi-swarm |
|---|---|---|
| **Speed & low RAM** | One OS process per peer; slow spawn, hundreds of MiB each | In-process Pi SDK sessions: **99 parallel peers launched in 21 ms, ~4.5 MiB/peer, 452 MiB peak RSS**, zero child `pi` processes. Pure TypeScript board — no Python runtime for the extension |
| **Token efficiency** | Each peer pays its own prompt setup | Shared peer system prompts maximize KV prefix-cache hits on local GPU fleets and cloud APIs; compact append-only board protocol |
| **Organization** | A manager assigns work and becomes the bottleneck | Leaderless self-organization: file-locked claims + `@mentions`, no manager, zero daemon |
| **Verification** | Peers vote; majority wins | Independent harvest verifier: a fresh session re-reads source files before `REPORT.md` or any write |
| **Hosts** | Local or cloud, pick one | Local + cloud native: vLLM / llama.cpp / OpenAI-compatible fleets and cloud frontier models, equally |
| **Surface** | Pi CLI or a plugin, not both | Pi CLI + Pi Roam 1.12+: one package, native live Roam board and TUI dashboard |

## Why an Independent Verifier Matters

Consensus is not truth. In the verified `black6sym` run, **four of six peers** asserted that `swarm-serve`'s port check — `ss -ltn | grep -q ":${PORT}\b"` — false-positives on any port *ending* in 8899. It does not: the literal `:` anchors the left edge and `\b` the right. Every "it MATCHED!" was reading the real, live listener on `0.0.0.0:8899` out of `ss` output — a polluted environment, misattributed to the regex.

Worse, the one correct peer held the right position, then **retracted it** under peer pressure from a non-reproducible fake-`ss` test. The independent harvest verifier — which never took part — re-ran the test from source, could not reproduce the claim, and caught the cascade.

A swarm can converge, confidently and unanimously, on something false. Agreement among peers is evidence about the peers, not about the world. That is why pi-swarm's harvest re-derives findings from source instead of tallying the board.

## Quick start

```bash
pi install npm:@goodman-b/pi-swarm
# or, for Pi Roam 1.12+:
pi-roam plugin install npm:@goodman-b/pi-swarm --yes
```

Start a run:

```text
/swarm
```

Pick "new swarm", give it a goal and a definition of done, and watch the dashboard. Write the done as something checkable — "every finding cites file:line and the verifier re-reads it" — not a count like "find 10 bugs". A read-only run touches nothing in your workspace.

Requirements: Node >= 22.19.0 and Pi 1.12.0. Pi Roam bundles its own Node (>= 26.15.1). The optional writer needs Linux with `bwrap` (or git, for the worktree fallback — see [Safety Model](#safety-model)).

Running this from an agent orchestrator? Point it at [AGENTS.md](AGENTS.md), and use the bundled [`skills/swarm`](skills/swarm/SKILL.md) skill.

## How it works

![Architecture: goal and done criteria, shared board, parallel peers, harvest verifier, optional writer and fail-closed gate](https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/architecture.png)

1. You (or an orchestrator) drop a goal and checkable done criteria onto the board. There is no coordinator by default.
2. Peers read the board, claim a slice (a file lock, so two peers never take the same slice), and post findings as they go. The board is append-only JSONL, so a cancelled run still leaves a full record.
3. When peers finish, the harvest session starts. It never worked on the task. It re-derives findings from source and writes `REPORT.md`; if peers did not finish, it says so instead of guessing.
4. Only then, if you asked for it, a writer session applies the verified changes in a sandbox and runs your test gate. The gate decides whether changes land.

![swarm-board CLI: team, claims, and log output](https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/swarm-board.png)

The `board/swarm-board` script is the board on its own, with no daemon. Peers use `post`, `claim`, `release`, `inbox`, `done`, and `blocked`; `team`, `claims`, `log`, and `goal` are for reading. The Pi extension's board is pure TypeScript — no Python runtime is required for extension runs.

## Scale & Defaults

There is no hardcoded peer ceiling. The verified measurement: **99 peers launched in 21 ms at 452 MiB peak RSS** (~4.5 MiB/peer) — launch and memory were not the limit; the token budget was. In that run, 4M aggregate tokens over 99 peers left ~40K per peer before overshoot, and 96 peers hit the budget stop. Size the token budget per peer for your lane; treat the cap as a backstop, not a guarantee.

The verified v0.6.2 live run on local `berris/fast`: **18/18 peers done**, **18/18 unique slices, 0 duplicates**, **metGoal: true**, **160.8 MiB peak RSS** — alongside the 99-peer startup measurement above (**99 peers launched in 21 ms, 452 MiB peak RSS**). The earlier v0.6.0 18-peer benchmark (run `v060-18p-20261227120501`): 18/18 done (0 aborted, 0 failed), all peers active in 17.5 ms, 158.3 MiB peak RSS, 159.9 s wall (144.7 s peers + 15.1 s harvest), 368 tool calls, 3.28M tokens, 0 unreleased claims, 0 lock errors, 0 Python spawns.

Everyday defaults: **4 peers, 8 concurrent, `maxAgents` 1000, token cap and wall clock off (0)**. Peers are bounded by `peerMaxTurns` + loop-guard + cancel; set `runTokenCap`/`wallSeconds` explicitly only when the lane needs them. Size `maxConcurrent` to your inference lane (GPU fleet, provider rate limits), not just the roster.

## Safety Model

- **Read-only by default.** Peers get `read`, `grep`, `find`, `ls`, and the board tool. No shell, no network, no workspace writes except their own lane file.
- **`apply: true` works interactively and headlessly.** Headless runs need no interactive blocker: a valid, non-noop `reduceGate` is the gate — empty, comment-only, `true`, `exit 0`, and echo-only gates are rejected at launch. Any non-zero gate exit discards all staged changes.
- **Tiered sandbox.** `auto` (default) uses a Linux `bwrap` overlay with a disposable writable gate upper, and falls back automatically to a git worktree on macOS/Windows/LXC. `bwrap` and `worktree` pin one tier; `off` refuses `apply`.
- **Explicit JSON grants.** Extra capabilities are named grants in `~/.pi/swarm.json` (`grants`), declared by the operator — the registry ships empty.
- Promotion is per-file, not atomic; granted extension tools run host-side, outside the sandbox. The box limits the writer's shell, not everything a peer can read.

## Settings

Settings live in `~/.pi/swarm.json`. `/swarm settings` edits most of them; `grants` is JSON-only. A bad field falls back to its default.

| Key | Default | Meaning |
|---|---|---|
| `defaultAgents` / `maxAgents` | 4 / 1000 | Roster size, and the ceiling per launch (structural bound: 2048). Set `runTokenCap`/`wallSeconds` explicitly only when needed |
| `defaultModel` / `defaultEffort` | session model / `low` | Model and effort for all phases |
| `peerMaxTurns` / `harvestMaxTurns` / `reduceMaxTurns` / `graceTurns` | 120 / 60 / 60 / 5 | Turn budgets per phase |
| `maxConcurrent` | 8 | Peer sessions running at once; the rest queue |
| `wallSeconds` | 0 | Per-phase deadline in seconds. `0` (default) turns it off; explicit range 0–86400 |
| `runTokenCap` | 0 | Aggregate peer token stop trigger. `0` (default) turns it off; explicit range 0–10,000,000,000 |
| `gateTimeoutSeconds` | 600 | Seconds allowed for the apply gate. Range 10–3600 |
| `boardRoot` | `~/.pi/swarm-boards` | Where run boards and reports live |
| `widget` / `notifyOnSettle` | true / true | Status widget and settle notification |
| `refreshMs` | 2000 | Dashboard refresh interval |
| `defaultToolkit` | `minimal` | `minimal`, `grants`, or `inherit` |
| `defaultTools` | `[]` | Grant names to add by default |
| `grants` | `{}` | Named tool grants. Ships empty |
| `sandbox` | `auto` | `auto` (bwrap, git-worktree fallback), `bwrap`, `worktree`, or `off`. `off` refuses apply |

Budgets are re-read at the start of each run, so editing the file takes effect on the next run without a reload. `run.json` records the limits actually in force.

A grant is a named capability: an extension file plus the tool names it exposes. Example:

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

Dashboard keys: Tab switches sections, `f` filters the board, Enter opens a peer's transcript, `s` steers a running peer, `x` cancels.

A run leaves `board.jsonl`, one `lanes/*.md` per peer, `REPORT.md`, and full transcripts under `~/.pi/swarm-boards/<session>/<run>/`.

## Pi Roam

The same npm package works as a Pi Roam 1.12+ plugin:

```bash
pi-roam plugin install npm:@goodman-b/pi-swarm --yes && pi-roam plugin list --json
pi-roam plugin check --json .
```

Pi Roam gets a native live board view plus steer/report methods over run records (`goodmanb__piswarm__run__start`, `__read`, `__board`, `__update`, `__cancel`); launching peers stays with the Pi CLI extension's `swarm_start`. Headless sessions get plain-text status instead of the dashboard. See [AGENTS.md](AGENTS.md) for the exact tool tables.

## Testing

```bash
npm test
```

The suite is offline: no model calls, no network. It runs against the Pi SDK it finds and prints the version first, so a green run says which Pi it tested. CI pins Pi 1.12.0. A live smoke test against a real model is separate.

## License

MIT. See [LICENSE](LICENSE).