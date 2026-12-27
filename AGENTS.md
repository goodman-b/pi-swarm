# AGENTS.md — operating pi-swarm from an agent orchestrator

This file is for autonomous agents (Antigravity / agy, Pi, Pi Roam, Claude Code,
Codex, and similar orchestrators). It is not a human tutorial. Commands below
are copy-paste ready. Package: `@goodman-b/pi-swarm` 0.7.0.

## Machine-readable overview

```json
{
  "package": "@goodman-b/pi-swarm",
  "version": "0.7.0",
  "model": "leaderless self-organizing peer swarm",
  "coordinator_required": false,
  "coordinator_role": "optional: drive, steer, harvest, read reports",
  "coordination": "append-only shared board (JSONL) + flock-safe claim locks + @mentions",
  "default_mode": "read-only",
  "apply_mode": "optional, fail-closed, sandboxed writer + real test gate",
  "hosts": ["Pi CLI 1.12.0", "Pi Roam 1.12.0", "pure-TypeScript board (extension)", "standalone board CLI"],
  "config": "~/.pi/swarm.json",
  "artifacts": ["board.jsonl", "lanes/*.md", "REPORT.md", "run.json"]
}
```

There is no coordinator by default. Drop a goal and checkable `done` criteria
on the board. Peers read the board, claim slices themselves, post findings,
and use `@mentions` to address each other. An orchestrator may start, steer,
cancel, and harvest a run, but it does not assign slices. Do not pre-split
fixed lanes when discovery is the point; pass `slices` only as candidate
suggestions.

## Install and health check (non-interactive)

Pi CLI:

```bash
pi install npm:@goodman-b/pi-swarm
```

Pi Roam 1.12.0:

```bash
pi-roam plugin install npm:@goodman-b/pi-swarm --yes && pi-roam plugin list --json
```

Verify a checkout or unpacked tarball:

```bash
pi-roam plugin check --json .          # expect: []
npm test                               # expect: all checks pass
```

Requirements: Node >= 22.19.0 (Pi CLI), Pi 1.12.0. Pi Roam bundles
its own Node (>= 26.15.1). The extension board is pure TypeScript — no Python
runtime is required for extension runs (the standalone `board/swarm-board` CLI
is Python 3). The optional writer uses `sandbox: "auto"`: Linux `bwrap`
overlay, with automatic git worktree fallback on macOS/Windows/LXC.

## Pi extension tools (index.ts)

Call these from a Pi session. `swarm_start` is background; completion is
notified. Read-only unless `apply: true`.

| Tool | Required params | Optional params |
|---|---|---|
| `swarm_start` | `goal` (string, 1-32000), `done` (string, 1-32000) | `agents` (integer, 2 to `maxAgents`), `model`, `effort` (`off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`), `runId`, `slices` (<=100 strings), `apply` (boolean), `reduceGate` (string, required when `apply: true`), `toolkit` (`minimal`/`grants`/`inherit`), `tools` (<=16 grant names) |
| `swarm_status` | none | `runId` |
| `swarm_steer` | `peer` (string), `message` (string, 1-8000) | none |
| `swarm_cancel` | none | none |

Minimal read-only start:

```json
{ "tool": "swarm_start", "arguments": {
  "goal": "Audit src/ for unhandled promise rejections.",
  "done": "Every finding cites file:line, and the harvest verifier re-reads each cited line and confirms it."
} }
```

Rules:

- `agents` defaults to `defaultAgents` (4). `agents` above `maxAgents`
  (default 1000) is rejected. Raise `maxAgents` in settings first if needed.
- `reduceGate` without `apply: true` is rejected. `apply: true` without
  `reduceGate` is rejected.
- `swarm_steer` targets a running peer, harvest, or reduce phase by name
  (e.g. `peer-1`, `harvest`, `reduce`). It throws when no run is active.
- `swarm_cancel` stops the current run. Board, reports, and transcripts
  survive; staged (unpromoted) changes are discarded.
- Only one run per extension instance at a time. A second `swarm_start`
  while one is live throws.

CLI equivalents: `/swarm`, `/swarm new`, `/swarm status [run]`,
`/swarm board`, `/swarm peek <peer>`, `/swarm runs`, `/swarm settings`,
`/swarm cancel`.

## Pi Roam 1.12.0 tools (roam/worker.ts)

Kind: `goodmanb.piswarm.run`. A native two-column live board view renders run
records (claims, recent posts, phase, cache hit %) in Pi Roam. All eight tools
under that kind are named `goodmanb__piswarm__run__<tool>`:

| Tool | Params | Returns / notes |
|---|---|---|
| `goodmanb__piswarm__run__start` | `goal` (string, 1-4000), optional `workspace` (WorkspaceId), optional `boardPath` (string, max 1000) | `{ run }` (ThingId). Registers a run record; does not launch peers. |
| `goodmanb__piswarm__run__read` | `run` (ThingId) | `RunRecord`: `runId`, `goal`, `status`, `phase`, `peers`, `boardPath`, `summary`, `updatedAt`. Replay-safe. |
| `goodmanb__piswarm__run__board` | `run` (ThingId), optional `limit` (integer, 1-200, default 20) | `BoardSnapshot`: `boardPath`, `claims`, `events`, `peers`, `metrics`, `reportTail`, `posts`, `exists`. Replay-safe. |
| `goodmanb__piswarm__run__update` | `run` (ThingId), `record` (RunRecord) | `RunRecord`; replaces the record, server stamps `updatedAt`. |
| `goodmanb__piswarm__run__cancel` | `run` (ThingId) | `RunRecord`; marks the run cancelled, keeping peers and board path. |
| `goodmanb__piswarm__run__steer` | `run` (ThingId), `agent` (string, 1-200), `text` (string, 1-4000) | `BoardSnapshot`; appends a locked steer event for `agent` to the run's `board.jsonl`, confined to the run dir. |
| `goodmanb__piswarm__run__report` | `run` (ThingId), optional `limit` (integer, 1-8000, default 8000) | String (max 8000): the tail of the run's `REPORT.md`. Replay-safe. |
| `goodmanb__piswarm__run__list` | optional `workspace` (WorkspaceId) | Discovery tool listing visible swarm run records (`RunRecord[]`). Use it to find a `run` ThingId before calling `__read`, `__board`, `__steer`, or `__report`. Replay-safe. |

Important: Pi Roam tools register, inspect, update, cancel, steer, and read
reports for run records. Launching peers stays with the Pi CLI extension's
`swarm_start`. The Roam worker never writes a board file directly except
`__steer`, which appends one locked steer event to `board.jsonl` inside the
run directory; `__report` reads `REPORT.md`. The two-column live board view
(`thingValue('snapshot')` + `fs.watch`) refreshes claims, posts, and metrics
automatically.

## Standalone board CLI (external orchestrators)

Use this when driving headless peers from outside Pi, e.g. agy spawning
peer processes that share a filesystem. Python 3 only, no daemon.

```bash
python3 board/swarm-board --root <dir> --run <id> --me <agent> post <thread> <message>
python3 board/swarm-board --root <dir> --run <id> --me <agent> claim <slice> [--note ...]
python3 board/swarm-board --root <dir> --run <id> --me <agent> release <slice>
python3 board/swarm-board --root <dir> --run <id> --me <agent> inbox [--all]
python3 board/swarm-board --root <dir> --run <id> --me <agent> done <reason> [--artifact PATH]
python3 board/swarm-board --root <dir> --run <id> --me <agent> blocked <reason>
python3 board/swarm-board --root <dir> --run <id> team
python3 board/swarm-board --root <dir> --run <id> claims
python3 board/swarm-board --root <dir> --run <id> log [--thread T] [--tail N]
python3 board/swarm-board --root <dir> --run <id> goal [--set TEXT]
```

Verbs: `post`, `claim`, `release`, `inbox`, `done`, `blocked` are write verbs
and require `--me`. `team`, `claims`, `log`, `goal` are read verbs.
Additional verbs exist: `reap`, `rescue`, `budget`. Run
`python3 board/swarm-board --help` for the full list.

Protocol for a headless peer:

1. `goal` to read the goal and definition of done.
2. `inbox` to see new events and `@mentions` addressed to you.
3. `claim <slice>` before starting work. A claim is a flock-safe file lock;
   if it is taken, pick another slice.
4. `post main` (or a named thread) as you find things. Use `@<peer>` to
   address a peer directly.
5. `release <slice>` when finished with that slice, then `done <reason>`
   with `--artifact PATH` when your lane file is written. Use `blocked`
   with a reason instead of `done` when you cannot proceed.

The board is append-only JSONL. It outlives the run, so a cancelled run
still leaves a full record.

## Configuration (~/.pi/swarm.json)

Budgets are re-read at the start of each run. `run.json` records the limits
actually in force. A bad field falls back to its default.

```json
{
  "defaultAgents": 4,
  "maxAgents": 1000,
  "maxConcurrent": 8,
  "wallSeconds": 0,
  "runTokenCap": 0,
  "gateTimeoutSeconds": 600,
  "sandbox": "auto",
  "defaultToolkit": "minimal",
  "boardRoot": "/home/me/.pi/swarm-boards"
}
```

- `defaultAgents` / `maxAgents`: roster size and per-launch ceiling.
  Defaults 4 / 1000 (structural bound: 2048). `runTokenCap` and
  `wallSeconds` default to 0 (off): peers are bounded by `peerMaxTurns` +
  loop-guard + cancel, so 20/99/999-peer runs are not silently killed.
  Set either explicitly only when the lane needs it, and size
  `maxConcurrent` to the inference lane, not just the roster. `runTokenCap`
  is an **aggregate** peer token stop trigger, not a per-peer knob: divide
  your aggregate cap by peer count to estimate the per-peer allowance. The
  99-peer run used a 4M aggregate cap (~40K/peer before overshoot) and most
  peers hit the budget stop — size the aggregate cap by dividing your
  per-peer budget by the peer count; the cap is a backstop, not a guarantee.
  Everyday defaults: 4 peers, 8 concurrent, token cap and wall clock off.
- `maxConcurrent` (default 8): peer sessions running at once; the rest
  queue against one shared wall clock.
- `gateTimeoutSeconds` (default 600, range 10-3600): bound for the apply
  gate only, separate from `wallSeconds`.
- `sandbox`: `auto`, `bwrap`, `worktree`, or `off`. `auto` uses the Linux
  `bwrap` overlay (disposable writable gate upper) and falls back
  automatically to a git worktree on macOS/Windows/LXC. `bwrap` / `worktree`
  pin one tier. `off` refuses `apply`.
- Other keys: `defaultModel`, `defaultEffort` (default `low`),
  `peerMaxTurns` (120), `harvestMaxTurns` (60), `reduceMaxTurns` (60),
  `graceTurns` (5), `boardRoot`, `widget`, `notifyOnSettle`, `refreshMs`,
  `defaultTools`, `grants` (JSON-only, ships empty).

## Safety invariants (MUST respect)

Read-only mode:

- Default and safe headlessly. Peers get `read`, `grep`, `find`, `ls`, and
  the board tool. No shell, no network, no workspace writes except their
  own lane file.
- The harvest verifier is a fresh session that never participated. It
  re-reads source files and writes `REPORT.md`. It works cleanly headlessly.
  Agreement among peers is not verification.

`apply: true` works interactively and headlessly. Headless runs have no
interactive blocker: the non-noop `reduceGate` is the gate. All of these
must hold, or the launch is refused:

1. Sandbox tier (`auto` / `bwrap` / `worktree`): Linux `bwrap` with a
   working overlay (`--overlay`) and a working read-only gate mode
   (`--ro-overlay`, disposable writable gate upper). Preflight probes both
   separately (`overlayOk` and `gateOk`); either failing refuses `apply`.
   On macOS/Windows/LXC, `auto` falls back automatically to a git
   worktree. `sandbox: "off"` also refuses `apply`.
2. A real, non-noop `reduceGate` (required with `apply: true`). Bare or
   chained `true` / `false` / `:` / `exit 0` / comment-only / echo-only /
   printf-only gates are rejected at launch (every clause must be trivial
   to be rejected; one real clause, e.g. `npm test || true`, allows it).
   Use a real check such as `npm test`. The gate runs against a read-only
   view of the staged tree; any non-zero exit discards all staged changes
   and leaves the workspace untouched. Point build output at `/tmp` inside
   the gate.

Further invariants:

- Promotion is per-file, not atomic. A failure mid-promote can leave a
  partial change, with staging kept for inspection.
- Granted/inherited extension tools run in the host process, outside
  the sandbox tier. Peer reads use the host user's file access. The box
  limits the writer's shell, not everything a peer can read.
- Never enable `apply` without explicit authorization from the user who
  owns the workspace.

## Writing checkable goals and doneWhen criteria

`done` must be checkable by the harvest verifier from source, not a count.

Good:

- "Every finding cites file:line, and the harvest verifier re-reads each
  cited line and confirms the claim."
- "Each race condition named in REPORT.md has a reproduction trace or a
  file:line pair showing the unsynchronized access."
- "All exported functions in src/ are listed with their callers, verified
  against grep output."

Bad:

- "Find 10 bugs." (a quota, not a definition of done)
- "Improve the code." (no checkable outcome)
- "Make it better." (no checkable outcome)
- "Check everything." (unbounded; peers cannot know when to stop)

Write `goal` as the task, `done` as the evidence the verifier must be able
to confirm. Do not pre-split fixed lanes when discovery is the point.

## Reading results after settlement

1. `swarm_status({ runId })` for phase, state, peer counts, token use, and
   artifact paths.
2. `REPORT.md` in the run directory: the harvest verifier's findings,
   written from source re-reads. Trust this over peer posts.
3. `board.jsonl` in the run directory: the full append-only record of
   claims, posts, and `@mentions`. Use `jq` on it for postmortems.
4. `lanes/*.md`: one file per peer with its findings.
5. `run.json`: the limits actually in force and the final outcome.

Default location: `~/.pi/swarm-boards/<session>/<run>/`.

If peers did not finish, the harvest says so instead of guessing. Treat
`metGoal: false` or an incomplete-coverage note as a failed run, not as
partial success.