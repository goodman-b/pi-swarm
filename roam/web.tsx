// The swarm plugin's web facet: three native Pi Roam views over a run's record and live board
// snapshot — the two-column Board (default, page area, kept mounted), the Report, and the Overview.
// Board state is pushed live by the server's `snapshot` thing value; UI filter/selection state
// lives in a `boardUi` page slot.

import { Button, Card, Chip, Heading, KeyValue, Meter, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import { bool, defineFacet, obj, opt, str, Translations } from "@earendil-works/pi-roam/v1";
import {
	CodeText,
	ErrorLine,
	GroupIcon,
	plugin,
	SearchField,
	thingPage,
	type ThingViewProps,
	useAction,
	useMessages,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { BoardView, OverviewView, ReportView, RunKind } from "./contract.ts";
import { messages } from "./messages.ts";

const webPlugin = plugin("goodmanb.piswarm");

const BoardUiSchema = obj({
	thread: str({ max: 20 }),
	agent: str({ max: 200 }),
	query: str({ max: 500 }),
	slice: str({ max: 1000 }),
	selectedPeer: str({ max: 200 }),
	follow: bool(),
	showClaims: bool(),
	showSlices: bool(),
	hideChatter: bool(),
});
type BoardUi = {
	thread: string;
	agent: string;
	query: string;
	slice: string;
	selectedPeer: string;
	follow: boolean;
	showClaims: boolean;
	showSlices: boolean;
	hideChatter: boolean;
};

const boardUiSlot = webPlugin.pageSlot<BoardUi>("board-ui", {
	initial: {
		thread: "all",
		agent: "",
		query: "",
		slice: "",
		selectedPeer: "",
		follow: true,
		showClaims: true,
		showSlices: false,
		hideChatter: false,
	},
	stored: { version: 2, schema: BoardUiSchema },
});

type BoardRoute = { peer?: string; thread?: string };
const boardRoute = {
	parse(segments: readonly string[]): { value: BoardRoute; inner: readonly string[] } | undefined {
		const value: BoardRoute = {};
		let i = 0;
		while (i + 1 < segments.length) {
			if (segments[i] === "peer") { value.peer = segments[i + 1]; i += 2; }
			else if (segments[i] === "thread") { value.thread = segments[i + 1]; i += 2; }
			else break;
		}
		return { value, inner: segments.slice(i) };
	},
	format: (value: BoardRoute): readonly string[] => [
		...(value.peer ? ["peer", value.peer] : []),
		...(value.thread ? ["thread", value.thread] : []),
	],
};

const THREADS = [
	{ id: "all", key: "threadAll" },
	{ id: "findings", key: "threadFindings" },
	{ id: "claims", key: "threadClaims" },
	{ id: "steer", key: "threadSteer" },
] as const;

const PEER_GROUPS = [
	{ key: "groupRunning", states: ["running"] },
	{ key: "groupQueued", states: ["queued"] },
	{ key: "groupBlocked", states: ["failed", "blocked", "aborted"] },
	{ key: "groupDone", states: ["done"] },
	{ key: "groupHarvest", states: ["harvest", "verifying", "reduce"] },
	{ key: "groupOther", states: [] },
] as const;

const TERMINAL_STATUSES = ["done", "cancelled", "failed", "aborted"];

/** Compact token count for the crowded peers column. */
function fmtK(n: number): string {
	if (!Number.isFinite(n) || n <= 0) return "0";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
	return String(Math.round(n));
}

function eventBadgeKey(e: { kind: string; thread: string }): string | undefined {
	if (e.thread === "findings") return "badgeFind";
	if (e.kind === "claim" || e.kind === "release") return "badgeClaim";
	if (e.kind === "done" || e.kind === "blocked") return "badgeDone";
	if (e.kind === "steer" || e.thread === "steer") return "badgeSteer";
	return undefined;
}

export default defineFacet((_host, self) => {
	thingPage(self, RunKind, {
		title: messages.message("kindTitle"),
		icon: GroupIcon,
		views: [
			{ id: BoardView, title: messages.message("boardView"), area: "page", keepMounted: true, read: ["record", "snapshot"], route: boardRoute, component: BoardScreen },
			{ id: ReportView, title: messages.message("reportView"), area: "main", read: ["record", "snapshot"], component: ReportScreen },
			{ id: OverviewView, title: messages.message("overviewView"), area: "main", read: ["record", "snapshot"], component: OverviewScreen },
		],
	});
	self.contribute(Translations, messages.translations);
});

function BoardScreen({ held, route }: ThingViewProps<typeof RunKind, ["record", "snapshot"], BoardRoute>) {
	const { record, snapshot } = held.data;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [ui, setUi] = usePageSlot(boardUiSlot);
	const [draft, setDraft] = useState("");
	const [laneText, setLaneText] = useState("");
	const feedRef = useRef<HTMLDivElement>(null);
	const atBottomRef = useRef(true);
	const snap = snapshot ?? {
		boardPath: record.boardPath,
		claims: [],
		completedSlices: [],
		events: [],
		peers: [],
		metrics: { findings: 0, collisions: 0, claimsCount: 0, totalTokens: 0, donePeers: 0, totalPeers: 0, completedSlicesCount: 0 },
		reportTail: "",
		posts: [],
		exists: false,
	};
	const thread = route.value.thread ?? ui.thread;
	const selectedPeer = route.value.peer ?? ui.selectedPeer;
	// Always pass BOTH peer and thread on every route.go so changing one filter never wipes the other.
	const goRoute = (peer: string | undefined, nextThread: string | undefined) => route.go({ peer, thread: nextThread });

	const sliceAgents = new Set(snap.completedSlices.filter((c) => c.slice === ui.slice).map((c) => c.agent));
	const filtered = [...snap.events].reverse().filter((e) => {
		if (thread === "findings" && e.thread !== "findings") return false;
		if (thread === "claims" && !(e.thread === "claims" || e.kind === "claim" || e.kind === "release")) return false;
		if (thread === "steer" && !(e.thread === "steer" || e.kind === "steer")) return false;
		if (ui.hideChatter && (e.kind === "claim" || e.kind === "release")) return false;
		if (ui.agent && e.agent !== ui.agent) return false;
		if (ui.slice && !(e.slice === ui.slice || (e.text ?? "").includes(ui.slice) || (e.reason ?? "").includes(ui.slice) || (e.kind === "done" && e.agent && sliceAgents.has(e.agent)))) return false;
		if (ui.query && !`${e.agent ?? ""} ${e.text ?? ""} ${e.reason ?? ""} ${e.slice ?? ""}`.toLowerCase().includes(ui.query.toLowerCase())) return false;
		return true;
	});
	const onFeedScroll = () => {
		const el = feedRef.current;
		if (el) atBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
	};
	useEffect(() => {
		if (ui.follow && atBottomRef.current && feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
	}, [ui.follow, filtered.length]);

	const selected = snap.peers.find((p) => p.name === selectedPeer);
	const peerPosts = selected
		? snap.events.filter((e) => e.agent === selected.name).map((e) => `${new Date(e.at).toISOString()} [${e.thread}] ${e.text ?? e.reason ?? e.slice ?? e.kind}`)
		: [];
	useEffect(() => {
		let active = true;
		if (!selected || !held.can.read) { setLaneText(""); return; }
		void action.run(async (ctx) => {
			const text = await held.can.read!.lane({ peer: selected.name }, ctx);
			if (active) setLaneText(text);
		});
		return () => { active = false; };
		// Load once per selected peer; action identity is stable per visit.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [selected?.name]);

	const total = snap.metrics.totalPeers;
	const completion = total > 0 ? Math.round((100 * snap.metrics.donePeers) / total) : 0;
	const toggleChip = (slice: string) => setUi((prev) => ({ ...prev, slice: prev.slice === slice ? "" : slice }));
	const selectPeer = (name: string) => {
		const next = selectedPeer === name ? undefined : name;
		setUi((prev) => ({ ...prev, selectedPeer: next ?? "" }));
		goRoute(next, thread === "all" ? undefined : thread);
	};
	const steerTarget = selectedPeer || t("steerSystem");
	const steerBlocked = !!selected && selected.state !== "running";

	return (
		<Stack gap="medium">
			<Stack gap="small" data-swarm-header>
				<Heading level={2} data-swarm-goal>{record.goal}</Heading>
				<Stack direction="row" gap="small" wrap="wrap" align="center">
					<Chip.Root variant="soft" semantic={record.status === "done" ? "positive" : record.status === "failed" || record.status === "aborted" ? "negative" : "neutral"} data-swarm-status><Chip.Label>{record.status}</Chip.Label></Chip.Root>
					<Chip.Root variant="soft" data-swarm-phase><Chip.Label>{record.phase}</Chip.Label></Chip.Root>
					<Meter.Root value={completion} min={0} max={100} aria-label={t("completion")} data-swarm-completion style={{ minWidth: 140, flex: "1 1 140px" }}>
						<Meter.Track><Meter.Indicator /></Meter.Track>
					</Meter.Root>
					<Text data-swarm-completion-label>{`${snap.metrics.donePeers}/${total} · ${completion}%`}</Text>
				</Stack>
				<Stack direction="row" gap="small" wrap="wrap">
					<Card label={t("peers")} value={`${snap.metrics.donePeers}/${snap.metrics.totalPeers}`} data-swarm-metric="peers" />
					<Card label={t("findings")} value={snap.metrics.findings} data-swarm-metric="findings" />
					<Card label={t("slices")} value={snap.metrics.completedSlicesCount} data-swarm-metric="slices" />
					<Card label={t("tokens")} value={fmtK(snap.metrics.totalTokens)} data-swarm-metric="tokens" />
					<Card label={t("cacheHit")} value={snap.metrics.cachePct === undefined ? t("dash") : `${snap.metrics.cachePct}%`} data-swarm-metric="cache" />
				</Stack>
			</Stack>

			<Stack gap="small" data-swarm-chip-bar>
				<Stack direction="row" gap="small" wrap="wrap" align="center">
					<Button density="compact" hierarchy="tertiary" aria-expanded={ui.showClaims} onClick={() => setUi((prev) => ({ ...prev, showClaims: !prev.showClaims }))} data-swarm-claims-toggle>
						{`${t("activeClaims")} (${snap.claims.length})`}
					</Button>
					<Button density="compact" hierarchy="tertiary" aria-expanded={ui.showSlices} onClick={() => setUi((prev) => ({ ...prev, showSlices: !prev.showSlices }))} data-swarm-slices-toggle>
						{`${t("completedSlices")} (${snap.completedSlices.length})`}
					</Button>
				</Stack>
				{ui.showClaims && snap.claims.length > 0 && (
					<Stack direction="row" gap="small" wrap="wrap" data-swarm-claims>
						{snap.claims.map((c) => (
							<Chip.Root key={`${c.agent}->${c.slice}`} variant="soft" semantic={ui.slice === c.slice ? "positive" : "neutral"} render={<button type="button" onClick={() => toggleChip(c.slice)} data-swarm-claim data-swarm-agent={c.agent} data-swarm-slice={c.slice} aria-pressed={ui.slice === c.slice}><Chip.Label>{`${c.agent} → ${c.slice}`}</Chip.Label></button>} />
						))}
					</Stack>
				)}
				{ui.showSlices && snap.completedSlices.length > 0 && (
					<Stack direction="row" gap="small" wrap="wrap" data-swarm-completed-slices>
						{snap.completedSlices.map((c) => (
							<Chip.Root key={`${c.at}-${c.agent}-${c.slice}`} variant="soft" semantic={ui.slice === c.slice ? "positive" : "neutral"} render={<button type="button" onClick={() => toggleChip(c.slice)} data-swarm-completed-slice data-swarm-agent={c.agent} data-swarm-slice={c.slice} aria-pressed={ui.slice === c.slice}><Chip.Label>{`${c.agent} → ${c.slice}`}</Chip.Label></button>} />
						))}
					</Stack>
				)}
			</Stack>

			<div data-swarm-columns style={{ display: "grid", gridTemplateColumns: "minmax(340px, 5fr) minmax(0, 7fr)", gap: 16, alignItems: "start" }}>
				<div style={{ minWidth: 0 }}>
					<Stack gap="small">
						<div style={{ overflowY: "auto", maxHeight: "34vh" }} data-swarm-peer-list>
							<Stack gap="small">
								{PEER_GROUPS.map((group) => {
									const peers = snap.peers.filter((p) => (group.states.length ? (group.states as readonly string[]).includes(p.state) : !PEER_GROUPS.some((g) => (g.states as readonly string[]).includes(p.state))));
									if (!peers.length) return null;
									return (
										<Stack key={group.key} gap="xxSmall">
											<Text data-swarm-peer-group={group.key}>{t(group.key)} ({peers.length})</Text>
											<Stack gap="xxSmall">
												{peers.map((p) => (
													<Chip.Root key={p.name} variant="soft" semantic={selectedPeer === p.name ? "positive" : "neutral"} render={
														<button type="button" onClick={() => selectPeer(p.name)} data-swarm-peer={p.name} data-swarm-state={p.state} aria-pressed={selectedPeer === p.name}>
															<Chip.Label>{`${p.name} · ${p.state} · ${fmtK(p.tokens)} · CH ${p.cachePct === undefined ? t("dash") : `${p.cachePct}%`} · ${p.slice ?? t("dash")}`}</Chip.Label>
														</button>
													} />
												))}
											</Stack>
										</Stack>
									);
								})}
							</Stack>
						</div>
						<div style={{ overflowY: "auto", maxHeight: "28vh" }} data-swarm-peers>
							{selected && (
								<Stack gap="small" data-swarm-peer-detail>
									<Text>{t("peerInspector")}: {selected.name} · {selected.state}</Text>
									<KeyValue.Inline data-swarm-peer-inspector>
										<KeyValue.Key>{t("peers")}</KeyValue.Key><KeyValue.Value>{selected.name}</KeyValue.Value>
										<KeyValue.Key>{t("turns")}</KeyValue.Key><KeyValue.Value>{selected.turns}</KeyValue.Value>
										<KeyValue.Key>{t("tools")}</KeyValue.Key><KeyValue.Value>{selected.toolCalls}</KeyValue.Value>
										<KeyValue.Key>{t("tokens")}</KeyValue.Key><KeyValue.Value>{fmtK(selected.tokens)}</KeyValue.Value>
										<KeyValue.Key>{t("cacheHit")}</KeyValue.Key><KeyValue.Value>{selected.cachePct === undefined ? t("dash") : `${selected.cachePct}%`}</KeyValue.Value>
										<KeyValue.Key>{t("slices")}</KeyValue.Key><KeyValue.Value>{selected.slice ?? t("dash")}</KeyValue.Value>
										<KeyValue.Key>{t("lastTool")}</KeyValue.Key><KeyValue.Value>{selected.lastTool ?? t("dash")}</KeyValue.Value>
									</KeyValue.Inline>
									<Text data-swarm-lane-title>{`${t("lane")}: ${selected.name}.md`}</Text>
									<CodeText code={laneText || t("noLane")} language={undefined} />
									<CodeText code={peerPosts.join("\n") || t("noPosts")} language={undefined} />
								</Stack>
							)}
						</div>
					</Stack>
				</div>

				<div style={{ minWidth: 0 }}>
					<Stack gap="small">
						<Stack direction="row" gap="small" wrap="wrap" align="center">
							{THREADS.map((th) => (
								<Chip.Root key={th.id} variant="soft" semantic={thread === th.id ? "positive" : "neutral"} render={<button type="button" onClick={() => { goRoute(selectedPeer, th.id === "all" ? undefined : th.id); }} data-swarm-thread={th.id} aria-pressed={thread === th.id}><Chip.Label>{t(th.key)}</Chip.Label></button>} />
							))}
							<SearchField placeholder={t("search")} value={ui.query} onChange={(value) => setUi((prev) => ({ ...prev, query: value }))} data={{ "data-swarm-search": "" }} />
							<Button density="compact" hierarchy="tertiary" onClick={() => setUi((prev) => ({ ...prev, hideChatter: !prev.hideChatter }))} data-swarm-hide-chatter aria-pressed={ui.hideChatter}>
								{t(ui.hideChatter ? "showChatter" : "hideChatter")}
							</Button>
							<Button density="compact" hierarchy="tertiary" onClick={() => setUi((prev) => ({ ...prev, follow: !prev.follow }))} data-swarm-follow aria-pressed={ui.follow}>
								{`${t("follow")}: ${t(ui.follow ? "on" : "off")}`}
							</Button>
						</Stack>
						<div ref={feedRef} onScroll={onFeedScroll} data-swarm-feed data-follows-end={ui.follow ? "true" : "false"} style={{ overflowY: "auto", maxHeight: "50vh", minWidth: 0 }}>
							<Stack gap="small">
								{filtered.map((e, i) => {
									const badge = eventBadgeKey(e);
									return (
										<Text key={`${e.at}-${i}`} data-swarm-post data-swarm-event data-swarm-thread={e.thread} data-swarm-agent={e.agent ?? ""}>
											{`${badge ? t(badge) : `[${e.kind}]`} ${e.agent ?? t("steerSystem")} · ${e.thread} · ${new Date(e.at).toLocaleString()}: ${e.text ?? e.reason ?? e.slice ?? e.kind}`}
										</Text>
									);
								})}
								{filtered.length === 0 && <Text data-swarm-empty>{t("feedEmpty")}</Text>}
							</Stack>
						</div>
						{held.can.write && (
							<Stack gap="small" data-swarm-steer-bar>
								<Text data-swarm-steer-target>{`${t("steerTarget")}: ${steerTarget}`}</Text>
								{steerBlocked && <Text data-swarm-steer-warning>{t("steerNotRunning")}</Text>}
								<TextArea value={draft} onValueChange={setDraft} data-swarm-steer-input disabled={steerBlocked} placeholder={`${t("steerPlaceholder")} (${steerTarget})`} aria-label={t("steerMessage")} />
								<Button data-swarm-steer pending={action.pending} disabled={steerBlocked || !draft.trim()} onClick={() => action.run(async (ctx) => {
									await held.can.write!.steer({ agent: steerTarget, text: draft.trim() }, ctx);
									setDraft("");
								})}>{t("steer")}</Button>
							</Stack>
						)}
					</Stack>
				</div>
			</div>

			<Text data-swarm-board>{record.boardPath || t("dash")}</Text>
			<ErrorLine text={action.error} />
		</Stack>
	);
}

function ReportScreen({ held }: ThingViewProps<typeof RunKind, ["record", "snapshot"]>) {
	const { snapshot } = held.data;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [report, setReport] = useState<string | undefined>();
	useEffect(() => {
		if (held.can.read) {
			void action.run(async (ctx) => setReport(await held.can.read!.report({}, ctx)));
		}
		// Load once per mount; action identity is stable per visit.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	const text = report ?? snapshot?.reportTail ?? "";
	return (
		<Stack gap="small">
			<Heading level={2} data-swarm-report-title>{t("reportTitle")}</Heading>
			<CodeText code={text || t("noReport")} language={undefined} />
			<Text data-swarm-report>{text ? `${text.split("\n").length} ${t("reportLines")}` : t("noReport")}</Text>
			<ErrorLine text={action.error} />
		</Stack>
	);
}

function OverviewScreen({ held }: ThingViewProps<typeof RunKind, ["record", "snapshot"]>) {
	const { record, snapshot } = held.data;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const peers = snapshot?.peers ?? [];
	return (
		<Stack gap="medium">
			<Heading level={2} data-swarm-goal>{record.goal}</Heading>
			<Stack direction="row" gap="small" wrap="wrap">
				<Chip.Root variant="soft" data-swarm-status><Chip.Label>{record.status} · {record.phase}</Chip.Label></Chip.Root>
			</Stack>
			<Text data-swarm-peers>{t("peers")}: {peers.length ? peers.map((p) => `${p.name} (${p.state})`).join(", ") : record.peers.join(", ") || t("dash")}</Text>
			<Text data-swarm-board>{record.boardPath || t("dash")}</Text>
			{record.summary && <Text data-swarm-summary>{record.summary}</Text>}
			{held.can.write && !TERMINAL_STATUSES.includes(record.status) && (
				<Button data-swarm-cancel pending={action.pending} onClick={() => action.run((ctx) => held.can.write!.cancel({}, ctx))}>{t("cancel")}</Button>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}
