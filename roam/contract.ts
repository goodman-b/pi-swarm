// The swarm run kind (`goodmanb.piswarm.run`): one record per swarm run — its goal, status, phase, peers,
// board path and summary — plus a live snapshot of its shared board. Data only: every facet imports it.
// The classic Pi CLI extension owns launching peers; this kind mirrors a run's record and board for Pi Roam
// people and agents, and never mutates a board itself except through `steer`.

import {
	arr,
	bool,
	type Brand,
	editor,
	EpochMs,
	int,
	method,
	num,
	obj,
	oneOf,
	opt,
	participant,
	Server,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { swarmPlugin } from "./plugin.ts";

/** A swarm run's id (its board directory name in the classic extension). */
export type RunId = Brand<string, "goodmanb.piswarm.run-id">;
export const RunId = str<RunId>({ min: 1, max: 200 });

/** A run's lifecycle status. */
export const RunStatus = oneOf("queued", "running", "verifying", "done", "failed", "cancelled", "aborted");

/** A run's phase: the peers work, the harvest verifier checks, then the reduce gate decides. */
export const RunPhase = oneOf("peers", "harvest", "reduce", "idle", "seed", "gate", "promote", "settled");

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

/** One board event from `board.jsonl`, full fields preserved. */
export const BoardEvent = obj({
	at: EpochMs,
	kind: str({ max: 200 }),
	thread: str({ max: 200 }),
	agent: opt(str({ max: 200 })),
	text: opt(str({ max: 4000 })),
	slice: opt(str({ max: 1000 })),
	reason: opt(str({ max: 4000 })),
});
export type BoardEvent = Static<typeof BoardEvent>;

/** One held claim, read from a `claims/*.json` file. */
export const BoardClaim = obj({
	slice: str({ max: 1000 }),
	agent: str({ max: 200 }),
	at: EpochMs,
});
export type BoardClaim = Static<typeof BoardClaim>;

/** One peer's board-derived state. */
export const PeerSnapshot = obj({
	name: str({ min: 1, max: 200 }),
	state: str({ max: 200 }),
	turns: int({ min: 0 }),
	toolCalls: int({ min: 0 }),
	tokens: int({ min: 0 }),
	lastTool: opt(str({ max: 200 })),
	lastActivity: opt(EpochMs),
	cachePct: opt(num({ min: 0, max: 100 })),
	slice: opt(str({ max: 1000 })),
});
export type PeerSnapshot = Static<typeof PeerSnapshot>;

/** One completed slice, from a `done` event's `slices` list. */
export const CompletedSlice = obj({
	slice: str({ max: 1000 }),
	agent: str({ max: 200 }),
	at: EpochMs,
});
export type CompletedSlice = Static<typeof CompletedSlice>;

/** Board-wide counts for the header metrics row. */
export const BoardMetrics = obj({
	findings: int({ min: 0 }),
	collisions: int({ min: 0 }),
	claimsCount: int({ min: 0 }),
	totalTokens: int({ min: 0 }),
	donePeers: int({ min: 0 }),
	totalPeers: int({ min: 0 }),
	completedSlicesCount: int({ min: 0 }),
	cachePct: opt(num({ min: 0, max: 100 })),
});
export type BoardMetrics = Static<typeof BoardMetrics>;

/** A live snapshot of a run's shared board: events, claims, peers, metrics and the report tail. */
export const BoardSnapshot = obj({
	boardPath: str({ max: 1000 }),
	claims: arr(BoardClaim),
	completedSlices: arr(CompletedSlice),
	events: arr(BoardEvent),
	peers: arr(PeerSnapshot),
	metrics: BoardMetrics,
	reportTail: str({ max: 8000 }),
	posts: arr(BoardPost),
	exists: bool(),
});

/** A snapshot of a run's shared board (see `BoardSnapshot`). */
export type BoardSnapshot = Static<typeof BoardSnapshot>;

/** What a run is made with: its goal and, when known, its board path. */
export const RunInput = obj({
	goal: str({ min: 1, max: 4000 }),
	boardPath: opt(str({ max: 1000 })),
});

/** The run kind's default view (`goodmanb.piswarm.board`, the live board). */
export const RunView = swarmPlugin.view("board");
export const BoardView = RunView;
/** The report view (`goodmanb.piswarm.report`). */
export const ReportView = swarmPlugin.view("report");
/** The overview view (`goodmanb.piswarm.overview`). */
export const OverviewView = swarmPlugin.view("overview");

/**
 * One discovered run, as the side panel's picker lists it (from `discoverRuns`).
 */
export const DiscoveredRunInfo = obj({
	runId: str({ max: 200 }),
	session: str({ max: 200 }),
	state: str({ max: 100 }),
	phase: str({ max: 100 }),
	peers: arr(str({ min: 1, max: 200 })),
	updatedAt: EpochMs,
	dir: str({ max: 1000 }),
	goal: str({ max: 4000 }),
	source: opt(oneOf("extension", "cli")),
});
export type DiscoveredRunInfo = Static<typeof DiscoveredRunInfo>;

/**
 * The Swarm Board side panel's data: discovered runs under the board root, each board read live by directory.
 * Param-less (any signed-in caller), no stored state: every method reads the board files now, so the panel
 * polls `list`/`board` for a live feel. Directories are confined to the board root server-side.
 */
export const BoardList = swarmPlugin.remote("board-list", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		/** Discovers recent runs (run.json and fleet-CLI members.json), newest first. */
		list: method(obj({ limit: opt(int({ min: 1, max: 100 })) }), arr(DiscoveredRunInfo)),
		/** Reads one run's board by its directory, confined to the board root. */
		board: method(obj({ dir: str({ min: 1, max: 1000 }) }), BoardSnapshot),
		/** Appends a steer event to one run's board by directory. */
		steer: method(obj({ dir: str({ min: 1, max: 1000 }), agent: str({ min: 1, max: 200 }), text: str({ min: 1, max: 4000 }) }), BoardSnapshot),
		/** Reads one run's REPORT.md tail by directory. */
		report: method(obj({ dir: str({ min: 1, max: 1000 }), limit: opt(int({ min: 1, max: 8000 })) }), str({ max: 8000 })),
		/** Reads one peer's lane tail by directory. */
		lane: method(obj({ dir: str({ min: 1, max: 1000 }), peer: str({ min: 1, max: 200 }), limit: opt(int({ min: 1, max: 8000 })) }), str({ max: 8000 })),
	},
});

/**
 * A swarm run: its record and live board snapshot (state), a partial-record update, cancel and steer (write),
 * and board/report reads (read). Reading is for everyone let in; managing a run needs Participant.
 */
export const RunKind = swarmPlugin.thing("run", {
	version: 1,
	make: { atLeast: editor },
	state: { record: RunRecord, snapshot: BoardSnapshot },
	methods: {
		/** Replaces the run's record with the given one (the server stamps `updatedAt`). */
		update: method(obj({ record: RunRecord }), RunRecord),
		/** Marks the run cancelled, keeping its peers and board path. */
		cancel: method(obj({}), RunRecord),
		/** Reads the run's board: events, claims, peers, metrics and report tail. */
		board: method(obj({ limit: opt(int({ min: 1, max: 200 })) }), BoardSnapshot),
		/** Appends a structured steer event to the run's `board.jsonl` (confined to the run dir). */
		steer: method(obj({ agent: str({ min: 1, max: 200 }), text: str({ min: 1, max: 4000 }) }), BoardSnapshot),
		/** Reads the run's REPORT.md tail. */
		report: method(obj({ limit: opt(int({ min: 1, max: 8000 })) }), str({ max: 8000 })),
		/** Reads the tail of `lanes/<peer>.md`, confined strictly to the run's lanes dir. */
		lane: method(obj({ peer: str({ min: 1, max: 200 }), limit: opt(int({ min: 1, max: 8000 })) }), str({ max: 8000 })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["record", "snapshot", "board", "report", "lane"], atLeast: viewer },
		write: { label: messages.message("tickWrite"), gives: ["read", "record", "snapshot", "update", "cancel", "steer"], atLeast: participant },
	},
	input: RunInput,
});