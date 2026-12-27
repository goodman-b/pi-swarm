// The swarm plugin on the server: the run kind over one value per run (its record) and a live board
// snapshot value, plus board inspection. Board reads never write except `steer`, which appends one
// event. A debounced `fs.watch` on the run dir re-reads `board.jsonl`, `claims/`, `run.json` and
// `REPORT.md` and pushes `snapshot.update(...)`, so connected Roam UIs update live via Chord sync.
// The things layer admits; nothing here checks a caller.

import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { open, readFile, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { allow, BACKGROUND_CONTEXT, constant, defineFacet, deny, EpochMs, epochNow, reportError } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import type { BoardEvent, CompletedSlice, PeerSnapshot } from "./contract.ts";
import { BoardList, BoardSnapshot, RunKind, RunRecord } from "./contract.ts";
import { boardRoot, discoverRuns } from "./discover.ts";
import { swarmPlugin } from "./plugin.ts";
import { completedSlices, parseBoardEvents, readClaimsDir, safeName, sliceKey, withFileLock } from "../board.ts";
/** The most recent events a snapshot carries. */
const BOARD_EVENTS_MAX = 500;
/** The most recent posts a snapshot carries by default. */
const BOARD_POSTS_DEFAULT = 20;
/** How long a burst of file changes waits before one snapshot refresh. */
const WATCH_DEBOUNCE_MS = 150;

export { boardRoot };

/**
 * The one path-confinement helper: resolve `boardPath` strictly inside the board root, following
 * symlinks when the path exists and falling back to lexical confinement when it does not.
 * Returns the confined (real, when it exists) path, or null for empty, missing-root, or escaping paths.
 */
export async function confineBoardPath(boardPath: string): Promise<string | null> {
	if (!boardPath) return null;
	const root = resolve(boardRoot());
	const lexical = resolve(boardPath);
	if (lexical === root || !lexical.startsWith(root + sep)) return null;
	try {
		const [realRoot, real] = await Promise.all([realpath(root), realpath(lexical)]);
		return real.startsWith(realRoot + sep) ? real : null;
	} catch {
		return lexical; // Not yet created (or root absent): lexical confinement above is the gate.
	}
}

async function assertBoardPath(boardPath: string | undefined): Promise<void> {
	if (boardPath && !(await confineBoardPath(boardPath))) {
		throw new Error(`boardPath escapes the swarm board root: ${boardPath}`);
	}
}

/** Bounded read: first or last `max` bytes of a file, via open + stat + read. */
async function readBounded(path: string, max: number, tail: boolean): Promise<string> {
	const fh = await open(path, "r");
	try {
		const { size } = await fh.stat();
		const start = tail ? Math.max(0, size - max) : 0;
		const length = Math.min(max, size - start);
		if (length <= 0) return "";
		const buf = Buffer.alloc(length);
		const { bytesRead } = await fh.read(buf, 0, length, start);
		return buf.subarray(0, bytesRead).toString("utf8");
	} finally {
		await fh.close();
	}
}

const RunRecordValue = swarmPlugin.thingValue(RunKind, "record", {
	version: 2,
	schema: RunRecord,
	empty: {
		runId: "" as RunRecord["runId"],
		goal: "",
		status: "queued" as const,
		phase: "idle" as const,
		peers: [],
		boardPath: "",
		summary: "",
		updatedAt: 0 as EpochMs,
	} as RunRecord,
});

export function emptySnapshot(boardPath: string): BoardSnapshot {
	return {
		boardPath,
		claims: [],
		completedSlices: [],
		events: [],
		peers: [],
		metrics: { findings: 0, collisions: 0, claimsCount: 0, totalTokens: 0, donePeers: 0, totalPeers: 0, completedSlicesCount: 0 },
		reportTail: "",
		posts: [],
		exists: false,
	};
}

/** Version 1 snapshots predate completed slices and usage; fill the new fields on read. */
function migrateSnapshot(old: Partial<BoardSnapshot>): BoardSnapshot {
	const base = emptySnapshot(old?.boardPath ?? "");
	return {
		...base,
		...old,
		claims: Array.isArray(old?.claims) ? old.claims : [],
		completedSlices: Array.isArray(old?.completedSlices) ? old.completedSlices : [],
		events: Array.isArray(old?.events) ? old.events : [],
		peers: Array.isArray(old?.peers) ? old.peers.map((p) => ({ ...p })) : [],
		posts: Array.isArray(old?.posts) ? old.posts : [],
		metrics: { ...base.metrics, ...(old?.metrics ?? {}), completedSlicesCount: old?.metrics?.completedSlicesCount ?? 0 },
	};
}

const SnapshotValue = swarmPlugin.thingValue(RunKind, "snapshot", {
	version: 2,
	schema: BoardSnapshot,
	empty: emptySnapshot(""),
	migrate: (old) => migrateSnapshot(old as Partial<BoardSnapshot>),
});

type WatchEntry = {
	boardPath: string;
	watchers: FSWatcher[];
	timer: ReturnType<typeof setTimeout> | undefined;
	refreshing: boolean;
	dirty: boolean;
	snapshot: ReturnType<typeof SnapshotValue.at>;
	claimsWatched: boolean;
};

function reportWatcherError(error: unknown): void {
	try { reportError("goodmanb.piswarm: watcher", error); } catch { /* reporting must never throw */ }
}

const watchers = new Map<string, WatchEntry>();

function stopWatcher(key: string): void {
	const entry = watchers.get(key);
	if (!entry) return;
	watchers.delete(key);
	entry.dirty = false;
	if (entry.timer) clearTimeout(entry.timer);
	for (const w of entry.watchers) {
		try { w.close(); } catch { /* already closed */ }
	}
}

function stopAllWatchers(): void {
	for (const key of [...watchers.keys()]) stopWatcher(key);
}

/** Start (or restart) the debounced file watcher for one thing, keyed by its id. Idempotent per path. */
function ensureWatcher(
	thing: string,
	snapshot: ReturnType<typeof SnapshotValue.at>,
	boardPath: string,
): void {
	if (!boardPath) return;
	const existing = watchers.get(thing);
	if (existing?.boardPath === boardPath) { existing.snapshot = snapshot; return; } // refresh stored reference, not a stale closure
	stopWatcher(thing);
	const entry: WatchEntry = { boardPath, watchers: [], timer: undefined, refreshing: false, dirty: false, snapshot, claimsWatched: false };
	watchers.set(thing, entry);
	const schedule = () => {
		entry.dirty = true;
		if (entry.timer) clearTimeout(entry.timer);
		entry.timer = setTimeout(() => {
			entry.timer = undefined;
			void (async () => {
				try {
					if (!entry.claimsWatched && existsSync(join(boardPath, "claims"))) { entry.claimsWatched = true; add(join(boardPath, "claims")); }
					if (entry.refreshing) return; // the in-flight refresh sees `dirty` and runs one trailing pass
					entry.refreshing = true;
					try {
						do {
							entry.dirty = false;
							if (watchers.get(thing) !== entry) return;
							const next = await readBoard(boardPath);
							if (watchers.get(thing) !== entry) return;
							if (JSON.stringify(next) !== JSON.stringify(entry.snapshot.value)) {
								await entry.snapshot.update(() => next, BACKGROUND_CONTEXT as never);
							}
						} while (entry.dirty);
					} finally { entry.refreshing = false; }
				} catch (err) { reportWatcherError(err); }
			})();
		}, WATCH_DEBOUNCE_MS);
	};
	const add = (path: string, filter?: (filename: string | null) => boolean) => {
		try {
			const w = watch(path, { persistent: false }, (_event, filename) => {
				if (filter && !filter(filename)) return;
				schedule();
			});
			w.on("error", (err: NodeJS.ErrnoException) => {
				if (err?.code !== "ENOENT") reportWatcherError(err);
			});
			entry.watchers.push(w);
		} catch { /* path not created yet; the parent watcher below covers creation */ }
	};
	add(boardPath);
	if (existsSync(join(boardPath, "claims"))) { entry.claimsWatched = true; add(join(boardPath, "claims")); }
	add(boardRoot(), (filename) => filename === basename(boardPath));
}

export default defineFacet((host, self) => {
	// Every FSWatcher and debounce timer belongs to this attempt: close them all on plugin reload.
	const lifecycle = self as typeof self & {
		open?: (start: () => { closeAll: () => void }, stop: (owned: { closeAll: () => void }) => void) => void;
	};
	if (typeof lifecycle.open === "function") {
		lifecycle.open(() => ({ closeAll: stopAllWatchers }), (owned) => owned.closeAll());
	}
	thingServer(host, RunKind, {
		values: [RunRecordValue, SnapshotValue],
		implement: ({ thing, self }) => {
			const record = RunRecordValue.at(self, thing);
			const snapshot = SnapshotValue.at(self, thing);
			ensureWatcher(String(thing), snapshot, record.value.boardPath);
			return {
				record: () => record.value,
				snapshot: () => snapshot.value,
				update: async ({ record: next }, ctx) => {
					await assertBoardPath(next.boardPath);
					let written: RunRecord = next;
					await record.update((current) => {
						written = preserveTerminalStatus(current, { ...next, runId: current.runId || next.runId, updatedAt: epochNow() });
						return written;
					}, ctx);
					ensureWatcher(String(thing), snapshot, written.boardPath);
					return written;
				},
				cancel: async (_args, ctx) => {
					let written: RunRecord = record.value;
					await record.update((current) => {
						written = preserveTerminalStatus(current, { ...current, status: "cancelled", phase: "idle", updatedAt: epochNow() });
						return written;
					}, ctx);
					return written;
				},
				board: async ({ limit }, _ctx) => {
					// Pass the caller's limit into readBoard: posts are sliced there, so
					// clamping the result afterwards could never return more than the default.
					const snap = await readBoard(record.value.boardPath, limit ?? BOARD_POSTS_DEFAULT);
					return limit !== undefined && limit < snap.events.length
						? { ...snap, events: snap.events.slice(-limit), posts: snap.posts.slice(-limit) }
						: snap;
				},
				steer: async ({ agent, text }, ctx) => {
					const confined = await confineBoardPath(record.value.boardPath);
					if (!confined) throw new Error("steer needs a boardPath inside the swarm board root");
					const event = {
						kind: "steer", thread: "steer", agent, text,
						ts: Math.floor(epochNow() / 1000),
					};
					await withFileLock(join(confined, "board.lock"), () => {
						const fd = openSync(join(confined, "board.jsonl"), "a");
						try { writeFileSync(fd, JSON.stringify(event) + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
					});
					const next = await readBoard(confined);
					await snapshot.update(() => next, ctx);
					ensureWatcher(String(thing), snapshot, confined);
					return next;
				},
				report: async ({ limit }, _ctx) => {
					const confined = await confineBoardPath(record.value.boardPath);
					if (!confined) return "";
					try {
						return (await readBounded(join(confined, "REPORT.md"), limit ?? 8000, true)).slice(0, 8000);
					} catch {
						return "";
					}
				},
				lane: async ({ peer, limit }) => readLane(record.value.boardPath, peer, limit),
			};
		},
		making: async ({ thing, input }, ctx) => {
			await assertBoardPath(input.boardPath);
			await RunRecordValue.start(
				thing,
				{
					runId: thing,
					goal: input.goal,
					status: "queued",
					phase: "idle",
					peers: [],
					boardPath: input.boardPath ?? "",
					summary: "",
					updatedAt: epochNow(),
				},
				ctx,
			);
			await SnapshotValue.start(thing, emptySnapshot(input.boardPath ?? ""), ctx);
		},
		deleted: async (thing) => {
			stopWatcher(String(thing));
		},
	});
	host.serve(BoardList, () => ({
		list: async ({ limit }) => discoverRuns(limit ?? 20),
		board: async ({ dir }) => readBoard(dir),
		steer: async ({ dir, agent, text }) => {
			const confined = await confineBoardPath(dir);
			if (!confined) throw new Error("steer needs a board directory inside the swarm board root");
			await withFileLock(join(confined, "board.lock"), () => {
				const fd = openSync(join(confined, "board.jsonl"), "a");
				try { writeFileSync(fd, JSON.stringify({ kind: "steer", thread: "steer", agent, text, ts: Math.floor(epochNow() / 1000) }) + "\n"); fsyncSync(fd); } finally { closeSync(fd); }
			});
			return readBoard(confined);
		},
		report: async ({ dir, limit }) => {
			const confined = await confineBoardPath(dir);
			if (!confined) return "";
			try { return (await readBounded(join(confined, "REPORT.md"), limit ?? 8000, true)).slice(0, 8000); } catch { return ""; }
		},
		lane: async ({ dir, peer, limit }) => readLane(dir, peer, limit),
	}), {
		admit: (_params, principal) =>
			constant(
				principal.kind === "person" || principal.kind === "worker"
					? allow({})
					: deny("swarm board: signed-in users and session workers only"),
			),
	});
});

/** Terminal run statuses: once reached, an update must not resurrect the run. */
export const TERMINAL_STATUSES = ['done', 'cancelled', 'aborted', 'failed'] as const;
/** Preserve a terminal status (and phase) when an update tries to move the run on. */
export function preserveTerminalStatus<T extends { status: string; phase: string }>(current: T, next: T): T {
	if ((TERMINAL_STATUSES as readonly string[]).includes(current.status) && next.status !== current.status) {
		return { ...next, status: current.status, phase: current.phase };
	}
	return next;
}

/** Reads a board: events, claims, peers, metrics and report tail, bounded and failure-tolerant. */
export async function readBoard(boardPath: string, limit = BOARD_POSTS_DEFAULT): Promise<BoardSnapshot> {
	const confined = await confineBoardPath(boardPath);
	if (!confined) return emptySnapshot(boardPath);
	const rawEvents = readRawEvents(confined);
	const events = normalizeEvents(rawEvents);
	const claims = await readClaims(confined);
	const runPeers = await readRunPeers(confined);
	const done = completedSlices(rawEvents);
	const doneAt = new Map<string, EpochMs>();
	for (const e of rawEvents) {
		if (e?.kind !== "done" || !Array.isArray(e.slices)) continue;
		const at = asEpochMs(e.ts);
		for (const s of e.slices) {
			if (typeof s !== "string" || !s.trim()) continue;
			const k = sliceKey(s);
			if (!doneAt.has(k)) doneAt.set(k, at);
		}
	}
	const completed: CompletedSlice[] = [...done.entries()].map(([k, v]) => ({
		slice: v.slice,
		agent: v.agent,
		at: doneAt.get(k) ?? (epochNow() as EpochMs),
	}));
	const peers = readPeers(confined, events, claims, completed, runPeers);
	const reportTail = await readReportTail(confined);
	const posts = events
		.filter((e) => typeof e.text === "string" && e.text)
		.slice(-limit)
		.map((e) => ({ at: e.at, actor: e.agent ?? "system", text: e.text!.slice(0, 4000) }));
	return {
		boardPath,
		claims,
		completedSlices: completed,
		events: events.slice(-BOARD_EVENTS_MAX),
		peers,
		metrics: {
			findings: events.filter((e) => e.kind === "post" && e.thread === "findings").length,
			collisions: events.filter((e) => e.thread === "claims" && typeof e.text === "string" && e.text.includes("collision")).length,
			claimsCount: claims.length,
			totalTokens: peers.reduce((n, p) => n + p.tokens, 0),
			donePeers: peers.filter((p) => p.state === "done").length,
			totalPeers: peers.length,
			completedSlicesCount: completed.length,
			cachePct: aggregateCachePct(runPeers),
		},
		reportTail,
		posts,
		exists: true,
	};
}

function asEpochMs(ts: unknown): EpochMs {
	return (typeof ts === "number" && Number.isFinite(ts) && ts > 0 ? ts * 1000 : epochNow()) as EpochMs;
}

function readRawEvents(boardPath: string): any[] {
	// Shared pure-TS parser (same as history.ts/runtime.ts); torn lines skipped, ts coerced.
	return parseBoardEvents(join(boardPath, "board.jsonl"));
}

function normalizeEvents(rawEvents: any[]): BoardEvent[] {
	return rawEvents.map((e: any) => ({
		at: asEpochMs(e.ts),
		kind: typeof e.kind === "string" ? e.kind : "post",
		thread: typeof e.thread === "string" ? e.thread : "board",
		...(typeof e.agent === "string" ? { agent: e.agent } : {}),
		...(typeof e.text === "string" ? { text: e.text.slice(0, 4000) } : {}),
		...(typeof e.slice === "string" ? { slice: e.slice } : {}),
		...(typeof e.reason === "string" ? { reason: e.reason.slice(0, 4000) } : {}),
	})).slice(-BOARD_EVENTS_MAX);
}

function readClaims(boardPath: string): BoardSnapshot["claims"] {
	// Shared claims/*.json reader (same as history.ts); claim ts is seconds.
	return readClaimsDir(boardPath).slice(0, 100).map((c) => ({
		slice: c.slice,
		agent: c.agent,
		at: (typeof c.ts === "number" && Number.isFinite(c.ts) && c.ts > 0 ? c.ts * 1000 : 0) as EpochMs,
	}));
}

/** Usage fields in run.json peers: cacheReadTokens / inputTokens (and SDK-style cacheRead / input). */
function peerUsage(r: Record<string, unknown>): { cacheRead: number; input: number } | undefined {
	const usage = (r.usage && typeof r.usage === "object" ? r.usage : r) as Record<string, unknown>;
	const cacheRead = usage.cacheReadTokens ?? usage.cacheRead ?? usage.cache_read_tokens;
	const input = usage.inputTokens ?? usage.input ?? usage.input_tokens;
	if (typeof cacheRead !== "number" || typeof input !== "number" || !Number.isFinite(cacheRead) || !Number.isFinite(input) || cacheRead <= 0 || input < 0) return undefined;
	return { cacheRead, input };
}

function pct(cacheRead: number, input: number): number | undefined {
	const total = cacheRead + input;
	if (total <= 0 || cacheRead <= 0) return undefined;
	return Math.max(0, Math.min(100, Math.round((cacheRead / total) * 100)));
}

function aggregateCachePct(runPeers: Record<string, unknown>[]): number | undefined {
	let cacheRead = 0, input = 0, seen = 0;
	for (const r of runPeers) {
		const u = peerUsage(r);
		if (!u) continue;
		cacheRead += u.cacheRead; input += u.input; seen++;
	}
	return seen > 0 ? pct(cacheRead, input) : undefined;
}

async function readRunPeers(boardPath: string): Promise<Record<string, unknown>[]> {
	try {
		const run = JSON.parse(await readFile(join(boardPath, "run.json"), "utf8")) as { peers?: unknown[] };
		return (run.peers ?? []).filter((p): p is Record<string, unknown> => !!p && typeof p === "object");
	} catch { /* fleet CLI run: derive peers from members.json */ }
	try {
		const doc = JSON.parse(await readFile(join(boardPath, "members.json"), "utf8")) as { members?: Record<string, Record<string, unknown>> };
		const state = (s: unknown) => typeof s === "string" && ["running", "queued", "done", "failed", "blocked", "aborted", "harvest", "verifying", "reduce"].includes(s) ? s : s === "killed" ? "done" : s === "active" ? "running" : "unknown";
		return Object.values(doc.members ?? {}).map((m) => {
			const usage = (m.usage && typeof m.usage === "object" ? m.usage : {}) as Record<string, unknown>;
			const input = Number(usage.input_tokens ?? 0), output = Number(usage.output_tokens ?? 0), cache = Number(usage.cache_read_tokens ?? 0);
			return {
				name: m.name, state: state(m.status),
				turns: Number(m.turns ?? 0), toolCalls: Number(m.tool_calls ?? 0),
				tokens: input + output + cache,
				lastActivity: Number(m.updated_at ?? m.created_at ?? 0) * 1000 || undefined,
				usage: { cache_read_tokens: cache, input_tokens: input },
			};
		}).filter((p) => typeof p.name === "string" && p.name);
	} catch {
		return []; // legacy board: board events are the only source
	}
}

function readPeers(
	boardPath: string,
	events: BoardEvent[],
	claims: BoardSnapshot["claims"],
	completed: CompletedSlice[],
	runPeers: Record<string, unknown>[],
): PeerSnapshot[] {
	const peers = new Map<string, PeerSnapshot>();
	for (const e of events) {
		if (!e.agent || ["system", "reaper"].includes(e.agent)) continue;
		const p = peers.get(e.agent) ?? { name: e.agent, state: "unknown", turns: 0, toolCalls: 0, tokens: 0 };
		if (e.kind === "done" || e.kind === "blocked") p.state = e.kind;
		if (typeof e.at === "number") p.lastActivity = e.at as EpochMs;
		p.turns += 1;
		peers.set(e.agent, p);
	}
	// run.json carries authoritative turns/tools/tokens/lastTool and cache usage when present.
	for (const r of runPeers) {
		if (typeof r.name !== "string") continue;
		const base = peers.get(r.name) ?? { name: r.name, state: "unknown", turns: 0, toolCalls: 0, tokens: 0 };
		if (typeof r.state === "string") base.state = r.state;
		if (Number.isFinite(r.turns)) base.turns = r.turns as number;
		if (Number.isFinite(r.toolCalls)) base.toolCalls = r.toolCalls as number;
		if (Number.isFinite(r.tokens)) base.tokens = r.tokens as number;
		if (typeof r.lastTool === "string" && r.lastTool) base.lastTool = r.lastTool;
		if (Number.isFinite(r.lastActivity)) base.lastActivity = r.lastActivity as EpochMs;
		const u = peerUsage(r);
		if (u) base.cachePct = pct(u.cacheRead, u.input);
		peers.set(r.name, base);
	}
	// Active claim wins; otherwise the latest completed slice attributed to the peer.
	const latestDone = new Map<string, { slice: string; at: number }>();
	for (const c of completed) {
		const prev = latestDone.get(c.agent);
		if (!prev || c.at >= prev.at) latestDone.set(c.agent, { slice: c.slice, at: c.at });
	}
	for (const p of peers.values()) {
		const claim = [...claims].reverse().find((c) => c.agent === p.name);
		const slice = claim?.slice ?? latestDone.get(p.name)?.slice;
		if (slice) p.slice = slice;
	}
	return [...peers.values()];
}

/** Reads the tail of `<boardPath>/lanes/<safePeer>.md`, confined strictly to the lanes dir. */
export async function readLane(boardPath: string, peer: string, limit = 8000): Promise<string> {
	const confined = await confineBoardPath(boardPath);
	if (!confined || !peer) return "";
	if (peer.includes("/") || peer.includes("\\") || peer.includes("..") || peer.startsWith(".")) return "";
	const safePeer = safeName(peer);
	if (!safePeer || safePeer.includes("..") || basename(safePeer) !== safePeer) return "";
	const lanes = join(confined, "lanes");
	const target = join(lanes, `${safePeer}.md`);
	try {
		const [realLanes, realTarget] = await Promise.all([realpath(lanes), realpath(target)]);
		if (realLanes !== join(await realpath(confined), "lanes")) return "";
		if (dirname(realTarget) !== realLanes || basename(realTarget) !== `${safePeer}.md`) return "";
		return (await readBounded(realTarget, Math.min(limit, 8000), true)).slice(0, 8000);
	} catch {
		return "";
	}
}

export { discoverRuns, type DiscoveredRun } from "./discover.ts";

async function readReportTail(boardPath: string): Promise<string> {
	try {
		return (await readBounded(join(boardPath, "REPORT.md"), 8000, true)).slice(0, 8000);
	} catch {
		return "";
	}
}