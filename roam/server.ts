// The swarm plugin on the server: the run kind over one value per run (its record) and a live board
// snapshot value, plus board inspection. Board reads never write except `steer`, which appends one
// event. A debounced `fs.watch` on the run dir re-reads `board.jsonl`, `claims/`, `run.json` and
// `REPORT.md` and pushes `snapshot.update(...)`, so connected Roam UIs update live via Chord sync.
// The things layer admits; nothing here checks a caller.

import { appendFileSync, closeSync, existsSync, fsyncSync, openSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { open, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { BACKGROUND_CONTEXT, defineFacet, EpochMs, epochNow } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import type { BoardEvent, PeerSnapshot } from "./contract.ts";
import { BoardSnapshot, RunKind, RunRecord } from "./contract.ts";
import { swarmPlugin } from "./plugin.ts";
import { parseBoardEvents, readClaimsDir, withFileLock } from "../board.ts";
/** The most recent events a snapshot carries. */
const BOARD_EVENTS_MAX = 500;
/** The most recent posts a snapshot carries by default. */
const BOARD_POSTS_DEFAULT = 20;
/** How long a burst of file changes waits before one snapshot refresh. */
const WATCH_DEBOUNCE_MS = 150;

/** Allowed board root: boards only ever live under here. */
export function boardRoot(): string {
	return process.env.PI_SWARM_BOARD_ROOT || join(homedir(), ".pi", "swarm-boards");
}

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
	version: 1,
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
		events: [],
		peers: [],
		metrics: { findings: 0, collisions: 0, claimsCount: 0, totalTokens: 0, donePeers: 0, totalPeers: 0 },
		reportTail: "",
		posts: [],
		exists: false,
	};
}

const SnapshotValue = swarmPlugin.thingValue(RunKind, "snapshot", {
	version: 1,
	schema: BoardSnapshot,
	empty: emptySnapshot(""),
});

type WatchEntry = {
	boardPath: string;
	watchers: FSWatcher[];
	timer: ReturnType<typeof setTimeout> | undefined;
	refreshing: boolean;
	snapshot: ReturnType<typeof SnapshotValue.at>;
	claimsWatched: boolean;
};

const watchers = new Map<string, WatchEntry>();

function stopWatcher(key: string): void {
	const entry = watchers.get(key);
	if (!entry) return;
	watchers.delete(key);
	if (entry.timer) clearTimeout(entry.timer);
	for (const w of entry.watchers) {
		try { w.close(); } catch { /* already closed */ }
	}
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
	const entry: WatchEntry = { boardPath, watchers: [], timer: undefined, refreshing: false, snapshot, claimsWatched: false };
	watchers.set(thing, entry);
	const schedule = () => {
		if (entry.timer) clearTimeout(entry.timer);
		entry.timer = setTimeout(() => {
			entry.timer = undefined;
			void (async () => {
				if (!entry.claimsWatched && existsSync(join(boardPath, "claims"))) { entry.claimsWatched = true; add(join(boardPath, "claims")); }
				if (entry.refreshing) return;
				entry.refreshing = true;
				try {
					const next = await readBoard(boardPath);
					if (JSON.stringify(next) !== JSON.stringify(entry.snapshot.value)) {
						await entry.snapshot.update(() => next, BACKGROUND_CONTEXT as never);
					}
				} catch { /* board may vanish mid-refresh; next change retries */ }
				finally { entry.refreshing = false; }
			})();
		}, WATCH_DEBOUNCE_MS);
	};
	const add = (path: string, filter?: (filename: string | null) => boolean) => {
		try {
			const w = watch(path, { persistent: false }, (_event, filename) => {
				if (filter && !filter(filename)) return;
				schedule();
			});
			w.on("error", () => { /* watcher errors retry on next change */ });
			entry.watchers.push(w);
		} catch { /* path not created yet; the parent watcher below covers creation */ }
	};
	add(boardPath);
	if (existsSync(join(boardPath, "claims"))) { entry.claimsWatched = true; add(join(boardPath, "claims")); }
	add(boardRoot(), (filename) => filename === basename(boardPath));
}

export default defineFacet((host) => {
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
						written = { ...current, status: "cancelled", phase: "idle", updatedAt: epochNow() };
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
	const events = await readEvents(confined);
	const claims = await readClaims(confined);
	const peers = await readPeers(confined, events);
	const reportTail = await readReportTail(confined);
	const posts = events
		.filter((e) => typeof e.text === "string" && e.text)
		.slice(-limit)
		.map((e) => ({ at: e.at, actor: e.agent ?? "system", text: e.text!.slice(0, 4000) }));
	return {
		boardPath,
		claims,
		events: events.slice(-BOARD_EVENTS_MAX),
		peers,
		metrics: {
			findings: events.filter((e) => e.kind === "post" && e.thread === "findings").length,
			collisions: events.filter((e) => e.thread === "claims" && typeof e.text === "string" && e.text.includes("collision")).length,
			claimsCount: claims.length,
			totalTokens: peers.reduce((n, p) => n + p.tokens, 0),
			donePeers: peers.filter((p) => p.state === "done").length,
			totalPeers: peers.length,
		},
		reportTail,
		posts,
		exists: true,
	};
}

function readEvents(boardPath: string): BoardEvent[] {
	// Shared pure-TS parser (same as history.ts/runtime.ts); torn lines skipped, ts coerced.
	return parseBoardEvents(join(boardPath, "board.jsonl")).map((e: any) => ({
		at: (typeof e.ts === "number" && Number.isFinite(e.ts) && e.ts > 0 ? e.ts * 1000 : epochNow()) as EpochMs,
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

async function readPeers(boardPath: string, events: BoardEvent[]): Promise<PeerSnapshot[]> {
	const peers = new Map<string, PeerSnapshot>();
	for (const e of events) {
		if (!e.agent || ["system", "reaper"].includes(e.agent)) continue;
		const p = peers.get(e.agent) ?? { name: e.agent, state: "unknown", turns: 0, toolCalls: 0, tokens: 0 };
		if (e.kind === "done" || e.kind === "blocked") p.state = e.kind;
		if (typeof e.at === "number") p.lastActivity = e.at as EpochMs;
		p.turns += 1;
		peers.set(e.agent, p);
	}
	// run.json carries authoritative turns/tools/tokens/lastTool when present.
	try {
		const run = JSON.parse(await readFile(join(boardPath, "run.json"), "utf8")) as { peers?: unknown[] };
		for (const raw of run.peers ?? []) {
			const r = raw as Record<string, unknown>;
			if (!r || typeof r.name !== "string") continue;
			const base = peers.get(r.name) ?? { name: r.name, state: "unknown", turns: 0, toolCalls: 0, tokens: 0 };
			if (typeof r.state === "string") base.state = r.state;
			if (Number.isFinite(r.turns)) base.turns = r.turns as number;
			if (Number.isFinite(r.toolCalls)) base.toolCalls = r.toolCalls as number;
			if (Number.isFinite(r.tokens)) base.tokens = r.tokens as number;
			if (typeof r.lastTool === "string" && r.lastTool) base.lastTool = r.lastTool;
			if (Number.isFinite(r.lastActivity)) base.lastActivity = r.lastActivity as EpochMs;
			peers.set(r.name, base);
		}
	} catch { /* legacy board: board events are the only source */ }
	return [...peers.values()];
}

async function readReportTail(boardPath: string): Promise<string> {
	try {
		return (await readBounded(join(boardPath, "REPORT.md"), 8000, true)).slice(0, 8000);
	} catch {
		return "";
	}
}