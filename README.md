# pi-swarm

**Fast, low-RAM, leaderless multi-agent swarms for Pi & Pi Roam.** Drop a goal and checkable done criteria on a shared board — in-process peers claim slices, coordinate, and an independent harvest verifier re-checks findings from source before `REPORT.md` or any write.

<img src="https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/tui-overlay.png" width="1280" height="720" alt="Pi CLI TUI overlay showing the 18-peer Board view with claims, findings, peer metrics, and KV cache hit percentage (CH %)">

[![npm version](https://img.shields.io/npm/v/%40goodman-b%2Fpi-swarm)](https://www.npmjs.com/package/@goodman-b/pi-swarm) [![Pi >= 1.11.0](https://img.shields.io/badge/Pi-%3E%3D1.11.0-blue)](https://pi.dev) [![Pi Roam 1.12.0](https://img.shields.io/badge/Pi%20Roam-1.12.0-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/License-MIT-green)](LICENSE)

```bash
pi install npm:@goodman-b/pi-swarm
pi-roam plugin install npm:@goodman-b/pi-swarm --yes   # only if you use Pi Roam
```

> **Pi CLI vs Pi Roam** — One npm package, two hosts.
> **Pi CLI** runs `/swarm` and the `swarm_*` tools: launches peers, harvests, and writes `REPORT.md`.
> **Pi Roam 1.12+** adds a native two-column live board and 8 `goodmanb__piswarm__run__*` tools over run records.

## Why pi-swarm?

Most Pi swarm extensions spawn one child `pi` process per peer. pi-swarm runs peers as in-process Pi SDK sessions in a single Node process — and that one decision drives most of the differences:

| | Typical child-process swarm | pi-swarm |
|---|---|---|
| **Speed & low RAM** | One OS process per peer; slow spawn, hundreds of MiB each | In-process Pi SDK sessions: **99 peers launched in 21 ms, ~4.5 MiB/peer, 452 MiB peak RSS** (startup latency and baseline-inclusive RAM, not a completed run), zero child `pi` processes. Pure TypeScript board — no Python runtime for the extension |
| **Token efficiency** | Each peer pays its own prompt setup | Shared peer system prompts maximize KV prefix-cache hits on local GPU fleets and cloud APIs; compact append-only board protocol |
| **Organization** | A manager assigns work and becomes the bottleneck | Leaderless self-organization: file-locked claims + `@mentions`, no manager, zero daemon |
| **Verification** | Peers vote; majority wins | Independent harvest verifier: a fresh session re-reads source before `REPORT.md` or any write |
| **Hosts** | Local or cloud, pick one | Local + cloud native: vLLM / llama.cpp / OpenAI-compatible fleets and cloud frontier models, equally |
| **Surface** | Pi CLI or a plugin, not both | Pi CLI + Pi Roam 1.12+: native live Roam board and TUI dashboard |

## Quick start

Start a run with `/swarm`, pick **new swarm**, and paste a goal and a checkable done:

```text
goal: Audit src/ for unhandled promise rejections and cite exact file:line for each.
done: Every finding cites file:line, and the independent harvest verifier re-reads each cited line from source and confirms it; list any unaudited files as coverage limits.
```

Write the done as something the verifier can check from source — not a count like "find 10 bugs". A read-only run touches nothing in your workspace. Here is a real trimmed `REPORT.md` from the 18-peer v0.6.2 audit (`v062-18p-20261227131638`; `run.json`: `metGoal: true`, 18/18 unique slices, 0 duplicates):

```text
# Swarm v062-18p-20261227131638

Execution: done
Goal met: true
Peers: 18/18 done · 0 aborted · 0 failed · 0 blocked · 0 unfinished

GOAL MET as defined (18/18 peers done, distinct final slices, findings posted,
lanes/*.md present for all 18). Final slices: board.ts, history.ts, sandbox.ts, ...

INDEPENDENTLY RE-DERIVED (not peer agreement): ... runtime.ts:684-699
promoteWorktree — lexical skip only, no realpath containment; symlink at `to` kept
when both non-dir then copyFileSync writes through it, confirming peer-8 high
finding. roam/web.tsx:76,121 — route.value.peer ?? ui.selectedPeer plus
unconditional route.go({peer}) confirms peer-15 unreachable deselection. ...

COVERAGE LIMITS: Only 18 of ~40 workspace files audited. ... So 'thorough' holds
for the 18 slices, not whole repo; no tests were run by harvest — findings are
source-level only. Peer counts: done 18, aborted/failed/blocked/unfinished 0.
```

Requirements: Node >= 22.19.0 and Pi >= 1.11.0 (CI pins 1.12.0). Pi Roam bundles its own Node (>= 26.15.1). The optional writer needs Linux with `bwrap` (or git, for the worktree fallback — see [Safety Model](#safety-model)).

Running this from an agent orchestrator? Point it at [AGENTS.md](AGENTS.md), and use the bundled [`skills/swarm`](skills/swarm/SKILL.md) skill.

## Why an Independent Verifier Matters

Consensus is not truth. In the verified `black6sym` run, **four of six peers** asserted that `swarm-serve`'s port check — `ss -ltn | grep -q ":${PORT}\b"` — false-positives on any port *ending* in 8899. It does not: the literal `:` anchors the left edge and `\b` the right. Every "it MATCHED!" was reading the real, live listener on `0.0.0.0:8899` out of `ss` output — a polluted environment, misattributed to the regex.

Worse, the one correct peer held the right position, then **retracted it** under peer pressure from a non-reproducible fake-`ss` test. The independent harvest verifier — which never took part — re-ran the test from source, could not reproduce the claim, and caught the cascade.

A swarm can converge, confidently and unanimously, on something false. Agreement among peers is evidence about the peers, not about the world. That is why pi-swarm's harvest re-derives findings from source instead of tallying the board.

## How it works

![Architecture: goal and done criteria, shared board, parallel peers, harvest verifier, optional writer and fail-closed gate](https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/architecture.png)

1. You (or an orchestrator) drop a goal and checkable done criteria onto the board. There is no coordinator by default.
2. Peers read the board, claim a slice (a file lock, so two peers never take the same slice), and post findings as they go. The board is append-only JSONL, so a cancelled run still leaves a full record.
3. When peers finish, the harvest session starts. It never worked on the task. It re-derives findings from source and writes `REPORT.md`; if peers did not finish, it says so instead of guessing.
4. Only then, if you asked for it, a writer session applies the verified changes in a sandbox and runs your test gate. The gate decides whether changes land.

The `board/swarm-board` script is the board on its own, with no daemon. Peers use `post`, `claim`, `release`, `inbox`, `done`, and `blocked`; `team`, `claims`, `log`, and `goal` are for reading. The Pi extension's board is pure TypeScript — no Python runtime is required for extension runs.

## Benchmarks & scale

**Startup-only measurement (not a completed run):** **99 peers launched in 21 ms at 452 MiB peak RSS** (~4.5 MiB/peer, baseline-inclusive RAM). Launch and memory were not the limit; the token budget was. In that run, a 4M aggregate cap over 99 peers left ~40K/peer before overshoot, and 96 peers hit the budget stop.

**Two completed 18-peer runs, both reported:**

| Run | Conditions | Wall | Peak RSS | Tokens | Outcome |
|---|---|---|---|---|---|
| `v060-18p-20261227120501` (v0.6.0) | Idle local fleet | 159.9 s (144.7 s peers + 15.1 s harvest) | 158.3 MiB | 3.28M | 18/18 peers done, 0 aborted/failed, 17.5 ms to all peers active, 368 tool calls, 0 unreleased claims, 0 lock errors, 0 Python spawns; `metGoal: false` (harvest blocked on duplicate claims and coverage gaps) |
| `v062-18p-20261227131638` (v0.6.2) | Shared-GPU load | 560.6 s | 160.8 MiB | 8.88M | 18/18 unique slices, 0 duplicates, 0 unreleased claims, `metGoal: true` |

**Shared-prefix KV caching on local GPUs:** in the real `w11-ktq-ports` local GPU run, **97.3% of input tokens were KV cache reads across 25.9M cache-read tokens** — concrete evidence that shared peer system prompts let peers reuse the same cached prefix instead of paying full prefill each time.

Everyday defaults: **4 peers, 8 concurrent, `maxAgents` 1000, token cap and wall clock off (0)**. Peers are bounded by `peerMaxTurns` + loop-guard + cancel; set `runTokenCap`/`wallSeconds` explicitly only when the lane needs them. `runTokenCap` is an aggregate stop trigger, not a per-peer knob — divide your aggregate cap by peer count. Size `maxConcurrent` to your inference lane (GPU fleet, provider rate limits), not just the roster.

## When NOT to use pi-swarm

- Single-file edits or tasks needing one sequential decision chain — a swarm adds coordination cost without adding independent perspectives.
- Anything where a wrong write is costly and you have no real, non-noop test gate — stay read-only (the default), or don't use `apply: true`.
- Quota-shaped or unbounded goals ("find 10 bugs", "improve the code", "check everything"): the harvest verifier must be able to check `done` from source.
- Runs whose `REPORT.md` notes incomplete coverage or `metGoal: false`: treat them as failed, not partial success.

## Safety Model

- **Read-only by default.** Peers get `read`, `grep`, `find`, `ls`, and the board tool. No shell, no network, and no workspace writes: read-only peers write **only their own lane file under the run board directory** (`~/.pi/swarm-boards/<session>/<run>/lanes/*.md`), never the workspace.
- **`apply: true` works interactively and headlessly.** Headless runs need no interactive blocker: a valid, non-noop `reduceGate` is the gate — empty, comment-only, `true`, `exit 0`, and echo-only gates are rejected at launch. Any non-zero gate exit discards all staged changes.
- **Tiered sandbox.** `auto` (default) uses a Linux `bwrap` overlay with a disposable writable gate upper, and falls back automatically to a git worktree on macOS/Windows/LXC. `bwrap` and `worktree` pin one tier; `off` refuses `apply`.
- **Explicit JSON grants.** Extra capabilities are named grants in `~/.pi/swarm.json` (`grants`), declared by the operator — the registry ships empty.
- Promotion is per-file, not atomic; granted extension tools run host-side, outside the sandbox. The box limits the writer's shell, not everything a peer can read.

## Settings

Settings live in `~/.pi/swarm.json`. `/swarm settings` edits most of them; `grants` is JSON-only. A bad field falls back to its default. Explicit paths must be absolute (`settings.ts` requires `isAbsolute()`); `~` is expanded only for the built-in default.

| Key | Default | Meaning |
|---|---|---|
| `defaultAgents` / `maxAgents` | 4 / 1000 | Roster size, and the ceiling per launch (structural bound: 2048). Set `runTokenCap`/`wallSeconds` explicitly only when needed |
| `defaultModel` / `defaultEffort` | session model / `low` | Model and effort for all phases |
| `peerMaxTurns` / `harvestMaxTurns` / `reduceMaxTurns` / `graceTurns` | 120 / 60 / 60 / 5 | Turn budgets per phase |
| `maxConcurrent` | 8 | Peer sessions running at once; the rest queue |
| `wallSeconds` | 0 | Per-phase deadline in seconds. `0` (default) turns it off; explicit range 0–86400 |
| `runTokenCap` | 0 | **Aggregate** peer token stop trigger (not per-peer). `0` (default) turns it off; explicit range 0–10,000,000,000 |
| `gateTimeoutSeconds` | 600 | Seconds allowed for the apply gate. Range 10–3600 |
| `boardRoot` | `<homedir>/.pi/swarm-boards` | Absolute path where run boards and reports live, e.g. `/home/me/.pi/swarm-boards` |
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

The same npm package works as a Pi Roam 1.12+ plugin — a native **two-column live board** with claims, recent posts, peer metrics, and KV cache hit % (`CH %`):

![Pi Roam 1.12 live two-column swarm board: claims, posts, peer status, and cache hit %](https://raw.githubusercontent.com/goodman-b/pi-swarm/main/docs/screenshots/roam-board.png)

```bash
pi-roam plugin list --json
pi-roam plugin check --json .
```

All 8 tools under kind `goodmanb.piswarm.run` (`goodmanb__piswarm__run__*`):

| Tool | Args | Returns |
|---|---|---|
| `__start` | `goal` (1–4000), optional `workspace`, `boardPath` | `{ run }`; registers a run record, does not launch peers |
| `__read` | `run` | `RunRecord`: goal, status, phase, peers, boardPath, summary, updatedAt |
| `__board` | `run`, optional `limit` (1–200, default 20) | `BoardSnapshot`: claims, events, peers, metrics, posts, reportTail |
| `__update` | `run`, `record` (RunRecord) | `RunRecord`; replaces the record, server stamps `updatedAt` |
| `__cancel` | `run` | `RunRecord`; marks the run cancelled, keeping peers and boardPath |
| `__steer` | `run`, `agent` (1–200), `text` (1–4000) | `BoardSnapshot`; appends a locked steer event to `board.jsonl`, confined to the run dir |
| `__report` | `run`, optional `limit` (1–8000, default 8000) | String: tail of `REPORT.md` |
| `__list` | optional `limit` (1–100, default 20) | Discovered recent run directories under `boardRoot` (`runId`, `session`, `state`, `phase`, `peers`, `updatedAt`, `dir`) |

Launching peers stays with the Pi CLI extension's `swarm_start`. The Roam worker never writes a board file directly except `__steer` (one locked event inside the run directory); `__report` reads `REPORT.md`. See [AGENTS.md](AGENTS.md) for the full tool tables.

## Troubleshooting / FAQ

- **Headless limitations?** `status`, `board`, `peek`, `runs`, and `all` work headlessly and print plain text; interactive menus (`/swarm`, `/swarm new`, `/swarm settings`), dashboard views, and `/swarm cancel` need a TTY. Headlessly use `swarm_start` / `swarm_status` / `swarm_steer` / `swarm_cancel` instead.
- **Why does `npm test` also run Python board tests?** The extension's board is pure TypeScript, but the standalone `board/swarm-board` CLI for external orchestrators is Python 3; `npm test` runs both offline suites (Node + optional Python CLI). A missing Python 3 makes that half fail — install Python 3 or skip only `board/test-swarm-board.py`.
- **Why was my `apply` gate rejected?** Empty, comment-only, `true`, `false`, `:`, `exit 0`, and echo/printf-only gates are treated as no-ops and refused at launch (every clause must be trivial). Use a real check such as `npm test`; any non-zero exit discards staged changes.
- **How do I size `runTokenCap`?** It is an **aggregate** peer token stop trigger, off (0) by default. If you enable it, divide your aggregate cap by peer count to get the per-peer budget (e.g. 4M / 99 peers ≈ 40K/peer), and raise `maxConcurrent` with your inference lane — the cap is a backstop, not a guarantee.

## Testing

```bash
npm test
```

The suite is offline: no model calls, no network. It runs against the Pi SDK it finds and prints the version first, so a green run says which Pi it tested (CI pins Pi 1.12.0; `peerDependencies` require >= 1.11.0). A live smoke test against a real model is separate.

## License

MIT. See [LICENSE](LICENSE).
