// The swarm run kind (`goodman-b.pi-swarm.run`): one record per swarm run — its goal, status, phase, peers,
// board path and summary — plus a read-only snapshot of its shared board. Data only: every facet imports it.
// The classic Pi CLI extension owns launching peers; this kind mirrors a run's record and board for Pi Roam
// people and agents, and never mutates a board itself.

import {
	arr,
	bool,
	type Brand,
	editor,
	EpochMs,
	int,
	method,
	obj,
	oneOf,
	opt,
	participant,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { swarmPlugin } from "./plugin.ts";

/** A swarm run's id (its board directory name in the classic extension). */
export type RunId = Brand<string, "goodman-b.pi-swarm.run-id">;
export const RunId = str<RunId>({ min: 1, max: 200 });

/** A run's lifecycle status. */
export const RunStatus = oneOf("queued", "running", "verifying", "done", "failed", "cancelled");

/** A run's phase: the peers work, the harvest verifier checks, then the reduce gate decides. */
export const RunPhase = oneOf("peers", "harvest", "reduce", "idle");

/** A run's record: what the page and the agent tools show. */
export const RunRecord = obj({
	runId: RunId,
	goal: str({ max: 4000 }),
	status: RunStatus,
	phase: RunPhase,
	peers: arr(str({ min: 1, max: 200 })),
	boardPath: str({ max: 1000 }),
	summary: str({ max: 4000 }),
	updatedAt: EpochMs,
});

/** A run's record (see `RunRecord`). */
export type RunRecord = Static<typeof RunRecord>;

/** One recent board post, as read from the board's JSON-lines event log. */
export const BoardPost = obj({
	at: EpochMs,
	actor: str({ max: 200 }),
	text: str({ max: 4000 }),
});

/** A read-only snapshot of a run's shared board: its claims and its most recent posts. */
export const BoardSnapshot = obj({
	boardPath: str({ max: 1000 }),
	claims: arr(str({ max: 1000 })),
	posts: arr(BoardPost),
	exists: bool(),
});

/** What a run is made with: its goal and, when known, its board path. */
export const RunInput = obj({
	goal: str({ min: 1, max: 4000 }),
	boardPath: opt(str({ max: 1000 })),
});

/** The run kind's one view (`goodman-b.pi-swarm.run`). */
export const RunView = swarmPlugin.view("run");

/**
 * A swarm run: its record (state), a partial-record update and a cancel (write), and a read-only board
 * snapshot (read). Reading is for everyone let in; managing a run needs Participant.
 */
export const RunKind = swarmPlugin.thing("run", {
	version: 1,
	make: { atLeast: editor },
	state: { record: RunRecord },
	methods: {
		/** Replaces the run's record with the given one (the server stamps `updatedAt`). */
		update: method(obj({ record: RunRecord }), RunRecord),
		/** Marks the run cancelled, keeping its peers and board path. */
		cancel: method(obj({}), RunRecord),
		/** Reads the run's board read-only: claims and the most recent posts. */
		board: method(obj({ limit: opt(int({ min: 1, max: 200 })) }), BoardSnapshot),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["record", "board"], atLeast: viewer },
		write: { label: messages.message("tickWrite"), gives: ["read", "record", "update", "cancel"], atLeast: participant },
	},
	input: RunInput,
});