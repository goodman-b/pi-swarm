// The swarm plugin on a session's worker: agent tools over swarm runs. Reads are plain; starting and
// cancelling go through the kind's own methods (the server admits and stamps them), so an agent never
// writes a board file directly. Launching peers stays with the classic Pi CLI extension's swarm_start;
// these tools register, inspect and cancel run records in Pi Roam. No pi-tui imports.

import { defineFacet, type IdOf, int, obj, opt, str, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { BoardSnapshot, RunKind, RunRecord, RunStatus } from "./contract.ts";

export default defineFacet((_host, self) => {
	thingTools(self, RunKind, {
		description:
			"Swarm runs: board-coordinated multi-agent runs with parallel peers and an independent harvest verifier.",
		instructions: INSTRUCTIONS,
		tools: ({ here }) => [start(here), read(), board(), update(), cancel()],
	});
});

const INSTRUCTIONS = [
	"A swarm run is a board-coordinated set of parallel peers, checked by an independent harvest verifier.",
	"Start registers a run record (goal, optional board path); the classic Pi CLI extension launches peers. Read gives the record; board reads the shared board read-only (claims and recent posts).",
	"Update replaces the record (status, phase, peers, summary); cancel marks it cancelled. Nothing here writes a board file.",
].join("\n");

function start(here: SessionObjects["here"]) {
	return defineTool({
		name: "start",
		description: `Registers a swarm run in your session, or in a place (${WORKSPACE_FROM}). Answers \`{ run }\`. ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId), goal: str({ min: 1, max: 4000 }), boardPath: opt(str({ max: 1000 })) }),
		structuredOutputSchema: obj({ run: ThingId }),
		execute: async ({ workspace, goal, boardPath }, _api, context) =>
			answered({
				run: await chord(
					(ctx) => makeAsAgents(here, workspace, RunKind, { name: goal.slice(0, 80), input: { goal, boardPath } }, ctx),
					context,
				),
			}),
	});
}

function read() {
	return defineTool({
		name: "read",
		replay: "safe",
		description: "Reads a swarm run's record: goal, status, phase, peers, board path and summary.",
		parameters: obj({ run: ThingId }),
		structuredOutputSchema: RunRecord,
		execute: async ({ run }, _api, context) =>
			answered(await chord(async (ctx) => (await getThingWith(RunKind, run as IdOf<typeof RunKind>, "read", ctx)).record, context)),
	});
}

function board() {
	return defineTool({
		name: "board",
		replay: "safe",
		description: "Reads a run's shared board read-only: its claims and most recent posts (limit 1–200, default 20).",
		parameters: obj({ run: ThingId, limit: opt(int({ min: 1, max: 200 })) }),
		structuredOutputSchema: BoardSnapshot,
		execute: async ({ run, limit }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const held = await getThingWith(RunKind, run as IdOf<typeof RunKind>, "read", ctx);
					return held.board(limit !== undefined ? { limit } : {}, ctx);
				}, context),
			),
	});
}

function update() {
	return defineTool({
		name: "update",
		description: "Replaces a run's record (status, phase, peers, summary); the server stamps `updatedAt`.",
		parameters: obj({ run: ThingId, record: RunRecord }),
		structuredOutputSchema: RunRecord,
		execute: async ({ run, record }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const held = await getThingWith(RunKind, run as IdOf<typeof RunKind>, "write", ctx);
					return held.update({ record }, ctx);
				}, context),
			),
	});
}

function cancel() {
	return defineTool({
		name: "cancel",
		description: "Marks a swarm run cancelled, keeping its peers and board path.",
		parameters: obj({ run: ThingId }),
		structuredOutputSchema: RunRecord,
		execute: async ({ run }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const held = await getThingWith(RunKind, run as IdOf<typeof RunKind>, "write", ctx);
					return held.cancel({}, ctx);
				}, context),
			),
	});
}

// Re-exported for other facets' documentation of what a run may be: kept here so the worker's contract
// stays the single place agent-facing status values are listed.
export { RunStatus };