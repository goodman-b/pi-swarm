# Changelog

## 0.7.3 — 2026-12-27

- **Fleet CLI `members.json` status mapping fix.** `working`/`running`/`active` now map to `running`, `waiting`/`queued` to `queued`, `failed`/`error` to `failed`, and `killed`/`done` to `done` — both in run discovery (`roam/discover.ts`, run-level `running`/`queued` → phase `peers`, `failed`/`done` → phase `settled`) and in live peer reads (`roam/server.ts`), so fleet peers appear in the Running/Queued groups instead of `unknown`/`done`.
- **External CLI board badge.** Discovered runs now carry a `source` (`extension` for `run.json` runs, `cli` for `members.json` runs); the Swarm Board side panel shows a subtle `[CLI]` / `[extension]` chip in the header and run picker so an external fleet board is immediately distinguishable from a native extension run.

## 0.7.2 — 2026-12-27

- **Native Pi Roam 1.12 Coding side-panel widget.** Added a `SessionParts`
  `sidePart("swarm-board")` pane (`placement: "beside"`, `opens: "menu"`,
  `keepMounted: true`) so **Swarm Board** opens right next to the chat transcript
  from the Coding `+` menu alongside Files, Terminals, and Changes.
- **Unified run auto-discovery.** `roam/discover.ts` reads `boardRoot` from
  `~/.pi/swarm.json` (falling back to `$PI_SWARM_BOARD_ROOT` /
  `~/.pi/swarm-boards`) and discovers both TS extension runs (`run.json`) and
  fleet CLI runs (`members.json`) with live peer metrics, KV cache hit %,
  claims/completed slices, lane previews, report tab, and steering — backed by
  the admitted `goodmanb.piswarm.board-list` remote and verified live in
  Chromium against Pi Roam 1.12 (`0` page/console errors).

## 0.7.1 — 2026-12-27

- **Pi Roam 1.12 page-load fix.** Renamed the `webPlugin.pageSlot` short name
  from `"boardUi"` to kebab-case `"board-ui"` (Pi Roam rejects camelCase short
  names at browser page-load time); verified live in Chromium against Pi Roam
  1.12 (`0` page errors, `0` console errors, `goodmanb.piswarm` status `on` /
  `loaded`) and added a kebab-case short-name regression check to `test/checks.ts`.

## 0.7.0 — 2026-12-27

- **Two-column Pi Roam 1.12 live board redesign.** The Roam board page now
  uses a two-column layout for claims, recent posts, peer status, and metrics,
  driven by `self.open` watcher lifecycle fixes (`fs.watch` on the run dir and
  `claims/`), `completedSlices`, and a `goodmanb__piswarm__run__list` discovery
  tool alongside `start`, `read`, `board`, `update`, `cancel`, `steer`, and
  `report` (all 8 tools). Roam is 100% English + German (`en` + `de`) i18n.
- **KV cache-hit % (`CH %`) instrumentation.** TUI and Pi Roam now surface
  cache-hit percentage (CH %) in their metrics so shared-prefix caching on
  local GPU fleets is visible run by run (97.3% / 25.9M cache-read tokens in
  the real `w11-ktq-ports` run).
- **Unicode + 2-column TUI peer grid and lane viewer.** Refreshed peer grid
  with Unicode borders and a two-column lane viewer.
- **Refreshed 16:9 visuals.** Updated `tui-overlay.png` (18-peer Board view),
  `architecture.svg` / `architecture.png`, and new `roam-board.png` live-board
  screenshot; all bundled in the npm tarball.
- **AGENTS / README / SKILL accuracy overhaul.** All 8 Roam tools documented
  with exact args and returns, absolute `boardRoot` example, honest aggregate
  `runTokenCap` sizing, startup-only vs completed-run benchmark labeling,
  real trimmed `REPORT.md` output, host clarity, When NOT to use, and
  Troubleshooting / FAQ. `peerDependencies` tightened to
  `@earendil-works/pi-coding-agent >= 1.11.0`.

## 0.6.2 — 2026-12-27

- **Auto-seeded compact workspace file map.** The initial board seed now carries a
  compact, deterministic file map (pure `node:fs`, no shell/git/Python), so peers
  orient from canonical relative paths instead of burning cold-orientation turns
  and inventing inconsistent slice names.
- **Soft straggler wrap-up nudge.** When >=85% of peers have finished on 7+
  peer swarms, remaining peers get one non-aborting wrap-up nudge, tightening
  tail latency without cutting work short.
- **`apply: true` peer & harvest prompt clarity.** Peer prompts state a separate
  post-harvest writer will apply verified edits (read-only peers should not report
  `blocked` for lacking write/shell tools), and the harvest prompt states the
  writer and gate run after harvest — fixing the read-only peer `blocked` /
  harvest Catch-22. Verified end-to-end live with a cache-writing `npm test`
  gate in 77.6s, with zero cache leakage into the workspace.
- **Hardening & Roam polish.** Worktree promotion is symlink/realpath-hardened
  (never writes through a destination symlink or a symlinked ancestor escaping
  the workspace); Roam `RunStatus` gains `aborted` and `RunPhase` gains `seed`,
  `gate`, `promote`, `settled`; clicking the selected Roam peer cleanly deselects
  it; spurious read-only sandbox warnings are suppressed.

## 0.6.1 — 2026-12-27

- **Pi Roam 1.12 server build fix.** Removed the unused legacy `BOARD_BIN`
  `import.meta.url` constant from `board.ts` that blocked `pi-roam plugin install`
  server facet compilation; verified live rollout (`server` + `web` reloaded,
  `goodmanb.piswarm` state `loaded`).
- **Gallery thumbnail in npm tarball.** Included `docs/screenshots/tui-overlay.png`
  in `package.json` `files` to match `pi.image`.

## 0.6.0 — 2026-12-27

- **Pure in-process TypeScript board engine.** The extension board no longer
  spawns a Python subprocess: it runs in-process on Node 22+, at 0 ms / 0 MiB
  per board op, with PID+inode-safe `O_EXCL` locks and a unified JSONL/claims
  parser. The standalone `board/swarm-board` Python CLI remains for external
  orchestrators.
- **Telemetry-backed defaults.** `runTokenCap=0` and `wallSeconds=0` are off
  by default; `maxAgents=1000`, `peerMaxTurns=120`, `harvestMaxTurns=60`,
  `reduceMaxTurns=60`, `graceTurns=5`, and `gateTimeoutSeconds=600`. Findings
  push is capped at 32 / 4000, and `maxConcurrent` is logged in `run.json`.
- **Tiered sandbox (`auto` | `bwrap` | `worktree` | `off`).** `auto` falls
  back to a git worktree when `bwrap` is unavailable, guarded against a dirty
  tree, with a pre-gate snapshot so gate artifacts never promote. `bwrap` mode
  uses a disposable writable gate upper. Headless `apply: true` is supported,
  with a real non-noop `reduceGate`.
- **Native Pi Roam 1.12 live board UI.** `thingValue('snapshot')` plus
  `fs.watch` (including `claims/`) drive a full-window `area: 'page'`
  `BoardView` alongside `ReportView` and `OverviewView`, built on the Elanor
  UI kit, with lock-safe steer and report methods and a fixed `claims/*.json`
  reader. The TUI `view.ts` gains a metrics header, claims strip, and `/`
  search.
- **Token-efficient and resilient tools.** `swarm_status`, `swarm_steer`, and
  `swarm_cancel` are `defaultActive: false`; runs pause on 429/quota signals;
  and an `sdk.ts` `filterExtensionPaths` fix prevents `.md` skill spawn
  crashes.
- **Docs and packaging.** USP-first README rewrite, `pi.image` + `pi.skills`
  gallery metadata, updated `AGENTS.md`, and a bundled `skills/swarm/SKILL.md`.
- **Megaswarm audit polish (18-agent live benchmark).** Verified 18/18 peers
  done on local `berris/fast` (run `v060-18p-20261227120501`: 17.5 ms to all
  peers active, 158.3 MiB peak RSS, 159.9 s wall, 368 tool calls, 3.28M
  tokens, 0 unreleased claims, 0 lock errors, 0 Python spawns). Completed-slice
  tracking: `done` records and releases the agent's held slices, later claims
  of a completed slice are denied without `--force`, and `claims` lists
  completed slices. Lockfile unlink is inode-guarded so an old holder cannot
  unlink a reclaimed lock. Roam `board({limit})` honours limits above the
  default and terminal run statuses cannot be resurrected by `update()`;
  `applyGrants` partial overrides merge over the live entry; `saveSettings`
  re-checks the file on disk instead of a stale flag; read-only runs skip the
  bwrap preflight so no `max_user_namespaces` noise reaches stderr.

## [0.5.1] - 2026-12-27

- **Leaderless positioning.** README and the architecture diagram now state
  plainly that there is no coordinator by default: a goal and checkable done
  criteria go on the board, and peers self-organize. A coordinator is
  optional.
- **AGENTS.md.** A root-level guide written for autonomous agent
  orchestrators (Antigravity / agy, Pi, Pi Roam, Claude Code, Codex) with
  non-interactive install commands, exact Pi and Pi Roam tool tables, the
  standalone board CLI, settings, safety invariants, and checkable-goal
  guidance. Included in the published tarball.
- **Architecture diagram.** First box is now "Goal + Done" (you or an agent,
  no coordinator needed); flow ends at the optional writer and fail-closed
  gate. No code changes. Checks: 335 + 254 + 91 = 680.

## [0.5.0] - 2026-12-27

- **Pi 1.12.0.** CI and the publish workflow install `@earendil-works/pi-coding-agent@1.12.0`;
  the SDK surface used here is unchanged from 1.11.0. Tests alias `@earendil-works/pi-ai` and
  validate `swarm_start` arguments with Pi's real `validateToolArguments` (#14).
- **Pi Roam 1.12.0 plugin.** A native Pi Roam plugin lives in `roam/` (id `goodmanb.piswarm`)
  alongside the classic Pi CLI extension: a `goodmanb.piswarm.run` kind with server, worker
  tools, and a web page, verified by `pi-roam plugin check --json .` returning `[]`.
- **Gate safety (#17, #19, #20).** `preflight()` probes the read-only `--ro-overlay` gate mode
  separately (`gateOk`), and `apply` now requires it as well as `overlayOk`. `runGate()`
  reports a bwrap launch failure as a sandbox failure, not a gate-command failure. Whole-command
  no-op gates (`true`, `:`, `exit 0`, comment-only, echo/printf-only) are rejected at launch;
  compound gates such as `npm test || true` still pass. `swarm_start` with `apply: true`
  confirms the workspace and gate interactively and fails closed headlessly. A new
  `gateTimeoutSeconds` setting (default 120, clamped 10-3600) bounds the gate and is plumbed
  through to `runGate()`.
- **Deadline honesty (#3).** Phase wall hits are recorded as `deadlineOverruns` on the run
  and shown in the overview.
- **Portable loop guard.** `extensions/loop-guard.ts` ships with the package and loads for
  every peer, harvest, and reduce session: it nudges after repeated consecutive tool errors
  and resets on success.
- **Headless guards.** Command and view entry points check `ctx.hasUI` and return plain-text
  status or fail closed instead of touching `ctx.ui` in headless sessions.
- **Tests (#15, #18).** An end-to-end apply -> `runGate` -> promote seam test proves a failing
  gate leaves the workspace byte-identical and a passing gate promotes. Check-count floors are
  asserted exactly. Screenshots and README were refreshed for this release.
- Checks: 335 offline + 254 UI + 91 board.

## 0.4.5

- **The gate now runs under `set -e`, not only `pipefail`.** A multi-statement gate — `npm run
  build` newline `npm test`, exactly the shape the `/swarm` gate editor invites — took its result
  from the **last** statement only, so a build that died mid-script still resolved as a pass and
  `promote()` wrote the staged tree over the workspace. `runGate()` now prefixes
  `set -eo pipefail`; a statement allowed to fail must say so (`cmd || true`). Pinned by
  `runGate('echo built\nfalse\necho done')` rejecting — dropping `errexit` turns the suite red
  with "Missing expected rejection". Found by a zero-context reviewer pass over the published
  0.4.4 tree. Checks: 277 + 251 + 91.

## 0.4.4

Identical re-release of 0.4.3, no code change: cut while the registry held 0.4.3 parked in its
staged-publish limbo (`E409 Cannot publish over previously staged version`, and `npm stage list`
showed nothing). Both are installable; notes for both are under **0.4.3** below, because Pi
matches changelog entries on the `## X.Y.Z` heading.

## 0.4.3

- **SECURITY: the `apply` gate was fail-open in every published release (0.4.0 – 0.4.2).**
  Pi's bash tool *resolves* on a non-zero exit (`isError: true`, text `Command exited with
  code N`) and throws only on timeout. `runGate()` mapped content → text and returned, so
  **every** failing gate read as a pass, and the caller — which treats resolution as success —
  promoted the staged tree over the workspace. That is the exact outcome the gate exists to
  prevent. Fixed by throwing on `isError` so the existing catch discards staging. Pinned by
  `runGate('false')` / `runGate('exit 9')` rejecting; deleting the guard turns the suite red
  with "Missing expected rejection". Read-only runs never reach this path. **If you ran
  `apply: true` on 0.4.2 or earlier, re-check the promoted diff against `gate.txt`.**

- **Budget honesty.** A token-cap stop now names the shortfall (`spent 4.3M of 12.0M cap;
  0.7M per peer across 6`) — "budget reached" alone reads like a misbehaving peer when it is
  an under-sized run. `wallSeconds: 0` now means the wall is off (bounded by turns and the
  token cap), and the range allows it.

- **Tested against the Pi this fleet runs.** CI pinned `pi-coding-agent@0.87.1` while hosts
  run 1.5.0, so a CI green and a local green meant different things. Pinned to 1.5.0, and
  `test/run.mjs` resolves the SDK without `which pi` (a detached job or CI runner has no `pi`
  on PATH; the managed launcher is a shell wrapper outside the package): `PI_CLI` first, then
  the release bin under `PI_MANAGED_INSTALL_ROOT` (default `~/.pi/agent/install`), then `pi`
  on PATH — each rejected unless it sits in a real `pi-coding-agent` package, the winner
  prints `pi SDK <version> — <path>`, and a total miss names every candidate it tried.

- **Pi 1.5.0 argument coercion is pinned, not assumed.** 1.5.0 moved tool-argument validation
  to `@earendil-works/pi-schema` and validates every tool call with `coerce: true`: a loose
  `agents: "4"`, `tools: "read"` or `apply: "true"` is **rewritten** before `execute()` sees
  it. Measured against our registered schema — coercion is type-level only, so `minimum`,
  `enum` and `maxItems` still reject, and `validateLaunch` still refuses the uncoerced slip.
  That is why the launch validators are strict type checks (`Number.isInteger`, `Array.isArray`)
  and stay that way. Checks: 275 + 251 + 91.

- **Changelog surface.** Pi 1.5.0 shows a package's `CHANGELOG.md` on the launch after an
  update, entries matched on the `## X.Y.Z` heading form we use. Only published versions are
  ever rendered — a `## Unreleased` heading resets the entry — so keep release notes under a
  version, and note that `pi.changelogPath` (set to `""` to go silent) is ours to set, not
  yours.

## 0.4.2

- **Tool preflight.** Before any session starts, pi-swarm probes the tools peers depend on in
  the environment that will actually use them: the host (peer `grep`/`find`/`ls`/`read` run
  there in every mode) and, for a staged `apply` run, the sandbox as well. Resolution mirrors
  Pi's own - the agent bin dir before `PATH` - so a bundled `rg` is not falsely rejected.
  Results are warnings on the existing sandbox channel, never a launch blocker.
- **Issue #7 closed:** incomplete peer coverage reporting (0.4.1) plus this preflight.
- **Discoverability.** Broader npm keywords and a search-oriented description; a new publish
  also re-triggers npm's search index, which had not been returning this package.

The sandbox does not mount Pi's bin dir, so a staged gate cannot use `rg` - still open.

## 0.4.1

- **Configurable peer limits.** Operators can raise roster and concurrency limits
  above 16. Defaults remain 4 peers, a 16-peer launch ceiling and 8 concurrent
  prompts. Higher counts are opt-in, not a scalability guarantee.
- **Honest coverage reporting.** Reports, dashboard and completion notifications
  show peer outcome counts and flag incomplete coverage. The harvest verdict
  stays separate from execution status; its prompt requires evidence-scoped
  conclusions and explicit coverage limitations.
- **Verification and maintenance.** Added offline GitHub CI, a release checklist
  and regression checks; replaced a timing-sensitive cancellation test with an
  explicit evidence-ready signal. All 599 offline checks pass; a two-peer local
  source-inspection smoke completed with an independent harvest.

Executable preflight and budget wrap-up remain future work. The optional writer
still has no recorded live apply smoke; existing safety limitations remain.

## 0.4.0 — Initial public release

First public release of pi-swarm. Everything shipped, in one summary:

- **Board-coordinated peers.** Peers self-assign named claims on an
  append-only shared board; no dispatcher, no role profiles, no workflow
  dependency. Deterministic seed, no model call. Live dashboard (board,
  per-peer transcripts, steering), durable artifacts: `board.jsonl`,
  `lanes/*.md`, per-session transcripts.
- **Independent harvest.** A harvest session that never participated
  re-derives the findings from source and writes `REPORT.md`. Agreement among
  peers is not the check; consensus can amplify a shared false belief.
- **Optional staged writer.** Explicit `apply: true` plus a `reduceGate`
  command, honoured only when the harvest verified the goal. One boxed writer
  session under `bwrap` (unshared network, staging overlay), a gate run
  against a read-only view of the staged tree, then per-file promotion into
  the workspace. `apply` is refused without a working bwrap; `sandbox: "off"`
  refuses it too.
- **Toolkits and grants.** `minimal` (default: `read`, `grep`, `find`, `ls`,
  board), `grants` (operator-declared capabilities; registry ships empty),
  `inherit` (parent tool set minus delegation/board tools, shell class
  dropped and listed). Granted/inherited tools are trusted host-process
  tools — name blacklists, not effect guarantees.
- **Settings and budgets.** `~/.pi/swarm.json` with fail-closed grants;
  `peerMaxTurns`, per-phase `wallSeconds`, and `runTokenCap` (an aggregate
  peer-usage stop trigger, not a hard whole-run cap). Budgets re-read each
  run; `run.json` records the limits actually in force.

Known limitations:

- Granted/inherited extension tools run **host-side**, in the parent Node
  process, outside bwrap; blacklisted tool names are the boundary.
- **Promotion is per-file, not atomic.** A failure mid-promote can leave the
  workspace partially changed; staging is kept, nothing is rolled back.
- **No live apply run on record yet.** The apply/reduce/gate/promote path is
  exercised by unit tests only; all recorded runs are report-only.
- Usage/cost is recorded in `run.json`, **not merged into Pi's `/cost`**, and
  compaction overhead may be missing from the totals.
