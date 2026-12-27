---
name: swarm
description: Launch, monitor, steer, and verify pi-swarm multi-agent runs. Use when a task benefits from parallel independent investigation (audit, bug hunt, review, research) on a shared board with an independent harvest verifier.
---

# pi-swarm

Run parallel Pi peers on one goal with a shared board and an independent
harvest verifier. Peers are in-process Pi SDK sessions (no child `pi`
processes, no daemon, no coordinator by default). Read-only by default;
writes only via `apply: true` + a real test gate.

## When to use it

- Broad or decomposable investigation: audits, bug hunts, code review,
  cross-file research — where independent perspectives catch what one pass misses.
- When the answer needs verification, not just opinion: the harvest verifier
  re-reads source before `REPORT.md` is trusted. Consensus is not truth.
- Not for: single-file edits, tasks needing one sequential decision chain, or
  anything where a wrong write is costly and no real gate exists (stay read-only).

## Write checkable done criteria first

`done` must be checkable by the harvest verifier from source, not a count.

Good: "Every finding cites file:line, and the harvest verifier re-reads each
cited line and confirms it." / "Each race named in REPORT.md has a
reproduction trace or a file:line pair showing the unsynchronized access."

Bad: "Find 10 bugs." (quota) / "Improve the code." (uncheckable) /
"Check everything." (unbounded).

Do not pre-split fixed lanes when discovery is the point; pass `slices` only
as candidate suggestions. Write `goal` as the task, `done` as the evidence.

## Launch

Pi CLI tool:

```json
{ "tool": "swarm_start", "arguments": {
  "goal": "Audit src/ for unhandled promise rejections.",
  "done": "Every finding cites file:line, and the harvest verifier re-reads each cited line and confirms it."
} }
```

CLI: `/swarm new` (goal, done, peers, model, toolkit, writer toggle, gate).

Read-only (default): omit `apply`. Peers get `read`/`grep`/`find`/`ls` and
the board only — no shell, no network, no workspace writes.

Apply: set `apply: true` **and** a non-noop `reduceGate` (e.g. `npm test`).
Empty, comment-only, `true`, `exit 0`, and echo-only gates are rejected.
Works interactively and headlessly — the gate is the blocker, not a prompt.
Sandbox is tiered: `auto` uses Linux `bwrap` overlay with a disposable
writable gate upper, falling back to a git worktree on macOS/Windows/LXC.
Any non-zero gate exit discards all staged changes. Only enable `apply`
with explicit authorization from the workspace owner.

## Sizing peers and concurrency

- Everyday defaults: **4 peers, 8 concurrent, `maxAgents` 1000, token cap and wall clock off (0)** — turn budgets `peerMaxTurns` 120, `harvestMaxTurns`/`reduceMaxTurns` 60, `graceTurns` 5, `gateTimeoutSeconds` 600.
- No hardcoded peer ceiling; startup-only measurement: **99 peers launched in 21 ms at 452 MiB peak RSS** (baseline-inclusive RAM, not a completed run). Launch/memory are rarely the limit — the token budget is.
- `runTokenCap` and `wallSeconds` are off (0) by default. Set them explicitly only when the lane needs them; `runTokenCap` is an **aggregate** peer token stop trigger, not a per-peer knob — divide your aggregate cap by peer count to size the per-peer allowance (4M over 99 peers ≈ 40K/peer before overshoot starved most peers). Raise `maxAgents` and `maxConcurrent` together when scaling; enable `runTokenCap` only if you deliberately want an aggregate budget stop.
- Local fleets (vLLM / llama.cpp / OpenAI-compatible): shared peer system
  prompts maximize KV prefix-cache hits; keep `maxConcurrent` within the
  GPU fleet's capacity. Cloud frontier models: concurrency is bounded by
  provider rate limits, not RAM.

## Monitor and steer

- `swarm_status({ runId? })` — phase, peer counts, token use, artifact paths.
- `/swarm <run>` — live dashboard (Overview, Board, Peers, Report); `/swarm board`, `/swarm peek <peer>`.
- `swarm_steer({ peer, message })` — correct a running peer, `harvest`, or
  `reduce`. Use it for a factual correction or a missed slice, not to
  reassign the whole run.
- `swarm_cancel({})` — stop the current run; board, lanes, and reports survive.
- Pi Roam: two-column live board view plus all 8 tools — `goodmanb__piswarm__run__start`, `__read`, `__board`, `__update`, `__cancel`, `__steer`, `__report`, `__list`; launch peers via `swarm_start`.

## Verify the result

1. `swarm_status` for phase and artifact paths.
2. `REPORT.md` in the run directory — trust this over peer posts; the harvest
   re-derived findings from source. If peers did not finish, the harvest says
   so; treat `metGoal: false` or incomplete coverage as a failed run.
3. `board.jsonl` for the full record of claims, posts, and `@mentions`;
   `lanes/*.md` for per-peer findings; `run.json` for limits actually in force.

Default location: `~/.pi/swarm-boards/<session>/<run>/`.

Settings live in `~/.pi/swarm.json`; extra capabilities are explicit JSON
`grants` (registry ships empty). Full reference: `AGENTS.md` in the package.