// The swarm plugin on the server: the run kind over one value per run (its record), and read-only board
// inspection. Board reads never write: they parse the board's `board.jsonl` event log and `claims.json`
// when present, bounded, and report a missing board instead of creating one. The things layer admits;
// nothing here checks a caller.

import { realpath } from "node:fs/promises";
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
import { parseBoardEvents, readClaimsDir } from "../board.ts";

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

function readClaims(boardPath: string): string[] {
	// claims/*.json on disk (the same files history.ts reads), not a legacy claims.json.
	return readClaimsDir(boardPath).map(c => c.slice).slice(0, 100);
}

function readPosts(boardPath: string, limit: number): BoardPost[] {
	const posts: BoardPost[] = [];
	for (const e of parseBoardEvents(join(boardPath, "board.jsonl"))) {
		if (typeof e.text !== "string" || !e.text) continue;
		posts.push({
			at: typeof e.ts === "number" && Number.isFinite(e.ts) && e.ts > 0 ? e.ts * 1000 : epochNow(),
			actor: typeof e.agent === "string" ? e.agent : "board",
			text: e.text.slice(0, 4000),
		});
	}
	return posts.slice(-limit);
}
