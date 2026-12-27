// The swarm plugin on the server: the run kind over one value per run (its record), and read-only board
// inspection. Board reads never write: they parse the board's `board.jsonl` event log and `claims.json`
// when present, bounded, and report a missing board instead of creating one. The things layer admits;
// nothing here checks a caller.

import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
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
	if (!boardPath) return { boardPath, claims: [], posts: [], exists: false };
	try {
		await readdir(boardPath);
	} catch {
		return { boardPath, claims: [], posts: [], exists: false };
	}
	const claims = await readClaims(boardPath);
	const posts = await readPosts(boardPath, limit);
	return { boardPath, claims, posts, exists: true };
}

async function readClaims(boardPath: string): Promise<string[]> {
	try {
		const raw = await readFile(join(boardPath, "claims.json"), "utf8");
		const parsed: unknown = JSON.parse(raw.slice(0, BOARD_BYTES_MAX));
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
		const raw = await readFile(join(boardPath, "board.jsonl"), "utf8");
		const lines = raw.slice(0, BOARD_BYTES_MAX).split("\n").filter(Boolean);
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