// The swarm plugin on the server: the run kind over one value per run (its record), and read-only board
// inspection. Board reads never write: they parse the board's `board.jsonl` event log and `claims.json`
// when present, bounded, and report a missing board instead of creating one. The things layer admits;
// nothing here checks a caller.

import { open, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { defineFacet, EpochMs, epochNow } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	type BoardPost,
	type BoardSnapshot,
	type RunRecord,
	RunKind,
} from "./contract.ts";
import { swarmPlugin } from "./plugin.ts";

/** The most board bytes one snapshot reads, so a huge log cannot fill a page or a tool answer. */
const BOARD_BYTES_MAX = 256 * 1024;

/** The most recent posts a snapshot carries by default. */
const BOARD_POSTS_DEFAULT = 20;

/** Allowed board root: boards only ever live under here. */
export function boardRoot(): string {
	return process.env.PI_SWARM_BOARD_ROOT || join(homedir(), ".pi", "swarm-boards");
}

/** Resolve boardPath via realpath() and confine it strictly inside the board
 * root. Returns the real path, or null for empty, missing, or escaping paths
 * (including `..` and symlinks pointing outside the root). */
export async function confineBoardPath(boardPath: string): Promise<string | null> {
	if (!boardPath) return null;
	try {
		const [root, real] = await Promise.all([realpath(boardRoot()), realpath(resolve(boardPath))]);
		return real.startsWith(root + sep) ? real : null;
	} catch {
		return null;
	}
}

function assertBoardPath(boardPath: string | undefined): void {
	if (!boardPath) return;
	const root = resolve(boardRoot());
	const resolved = resolve(boardPath);
	if (resolved === root || !resolved.startsWith(root + sep)) {
		throw new Error(`boardPath escapes the swarm board root: ${boardPath}`);
	}
}

/** Lexical confinement plus, when the path exists, realpath confinement, so a
 * not-yet-created board inside the root is allowed but a symlink escaping it
 * is not. */
async function assertBoardPathContained(boardPath: string | undefined): Promise<void> {
	assertBoardPath(boardPath);
	if (!boardPath) return;
	try {
		const [root, real] = await Promise.all([realpath(boardRoot()), realpath(resolve(boardPath))]);
		if (!real.startsWith(root + sep)) {
			throw new Error(`boardPath escapes the swarm board root: ${boardPath}`);
		}
	} catch (e) {
		if (e instanceof Error && /escapes the swarm board root/.test(e.message)) throw e;
		// Not yet created (or root absent): lexical confinement above is the gate.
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
	schema: RunKind.state.record,
	empty: {
		runId: "" as RunRecord["runId"],
		goal: "",
		status: "queued" as const,
		phase: "idle" as const,
		peers: [],
		boardPath: "",
		summary: "",
		updatedAt: 0 as EpochMs,
	},
});

export default defineFacet((host) => {
	thingServer(host, RunKind, {
		values: [RunRecordValue],
		implement: ({ thing, self }) => {
			const record = RunRecordValue.at(self, thing);
			return {
				record: () => record.value,
				update: async ({ record: next }, ctx) => {
					await assertBoardPathContained(next.boardPath);
					let written: RunRecord = next;
					await record.update((current) => {
						written = { ...next, runId: current.runId || next.runId, updatedAt: epochNow() };
						return written;
					}, ctx);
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
				board: async ({ limit }, _ctx) => readBoard(record.value.boardPath, limit ?? BOARD_POSTS_DEFAULT),
			};
		},
		making: async ({ thing, input }, ctx) => {
			await assertBoardPathContained(input.boardPath);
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
		},
	});
});

/** Reads a board read-only: claims and recent posts from its JSON-lines log, bounded and failure-tolerant. */
async function readBoard(boardPath: string, limit: number): Promise<BoardSnapshot> {
	const confined = await confineBoardPath(boardPath);
	if (!confined) return { boardPath, claims: [], posts: [], exists: false };
	const claims = await readClaims(confined);
	const posts = await readPosts(confined, limit);
	return { boardPath, claims, posts, exists: true };
}

async function readClaims(boardPath: string): Promise<string[]> {
	try {
		const raw = await readBounded(join(boardPath, "claims.json"), BOARD_BYTES_MAX, false);
		const parsed: unknown = JSON.parse(raw);
		if (Array.isArray(parsed)) {
			return parsed.filter((one): one is string => typeof one === "string").slice(0, 100);
		}
		if (parsed && typeof parsed === "object") {
			return Object.keys(parsed as Record<string, unknown>).slice(0, 100);
		}
	} catch {
		// No claims file yet, or unreadable: the board is still readable.
	}
	return [];
}

async function readPosts(boardPath: string, limit: number): Promise<BoardPost[]> {
	try {
		const raw = await readBounded(join(boardPath, "board.jsonl"), BOARD_BYTES_MAX, true);
		const lines = raw.split("\n").filter(Boolean);
		const posts: BoardPost[] = [];
		for (const line of lines.slice(-limit * 4)) {
			try {
				const parsed = JSON.parse(line) as { ts?: unknown; actor?: unknown; text?: unknown; message?: unknown };
				const at = typeof parsed.ts === "number" ? parsed.ts : epochNow();
				const actor = typeof parsed.actor === "string" ? parsed.actor : "board";
				const text = typeof parsed.text === "string" ? parsed.text : typeof parsed.message === "string" ? parsed.message : "";
				if (text) posts.push({ at, actor, text: text.slice(0, 4000) });
			} catch {
				// Skip a malformed line rather than failing the whole snapshot.
			}
		}
		return posts.slice(-limit);
	} catch {
		return [];
	}
}
