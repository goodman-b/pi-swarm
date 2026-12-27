// The swarm plugin's web facet: three native Pi Roam views over a run's record and live board
// snapshot — the Board (default, page area, kept mounted), the Report, and the Overview.
// Board state is pushed live by the server's `snapshot` thing value; UI filter/selection state
// lives in a `boardUi` page slot.

import { Button, Card, Chip, Heading, Stack, Text, TextArea } from "@earendil-works/elanor-react";
import { useEffect, useRef, useState } from "react";
import { bool, defineFacet, obj, opt, str, Translations } from "@earendil-works/pi-roam/v1";
import {
	ChoiceRow,
	CodeText,
	ErrorLine,
	GroupIcon,
	plugin,
	RowList,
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
	selectedPeer: str({ max: 200 }),
	follow: bool(),
});
type BoardUi = { thread: string; agent: string; query: string; selectedPeer: string; follow: boolean };

const boardUiSlot = webPlugin.pageSlot<BoardUi>("boardUi", {
	initial: { thread: "all", agent: "", query: "", selectedPeer: "", follow: true },
	stored: { version: 1, schema: BoardUiSchema },
});

type BoardRoute = { peer?: string; thread?: string };
const boardRoute = {
	parse(segments: readonly string[]): { value: BoardRoute; inner: readonly string[] } | undefined {
		if (segments[0] === "peer" && segments[1]) return { value: { peer: segments[1] }, inner: segments.slice(2) };
		if (segments[0] === "thread" && segments[1]) return { value: { thread: segments[1] }, inner: segments.slice(2) };
		return { value: {}, inner: segments };
	},
	format: (value: BoardRoute): readonly string[] =>
		value.peer ? ["peer", value.peer] : value.thread ? ["thread", value.thread] : [],
};

const THREADS = ["all", "findings", "claims", "steer"] as const;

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
	const feedRef = useRef<HTMLDivElement>(null);
	const snap = snapshot ?? { boardPath: record.boardPath, claims: [], events: [], peers: [], metrics: { findings: 0, collisions: 0, claimsCount: 0, totalTokens: 0, donePeers: 0, totalPeers: 0 }, reportTail: "", posts: [], exists: false };
	const thread = (route.value.thread as BoardUi["thread"] | undefined) ?? ui.thread;
	const selectedPeer = route.value.peer ?? ui.selectedPeer;
	const filtered = [...snap.events].reverse().filter((e) => {
		if (thread === "findings" && e.thread !== "findings") return false;
		if (thread === "claims" && !(e.thread === "claims" || e.kind === "claim" || e.kind === "release")) return false;
		if (thread === "steer" && !(e.thread === "steer" || e.kind === "steer")) return false;
		if (ui.agent && e.agent !== ui.agent) return false;
		if (ui.query && !`${e.agent ?? ""} ${e.text ?? ""} ${e.reason ?? ""} ${e.slice ?? ""}`.toLowerCase().includes(ui.query.toLowerCase())) return false;
		return true;
	});
	useEffect(() => {
		if (ui.follow && feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight;
	}, [ui.follow, filtered.length]);
	const selected = snap.peers.find((p) => p.name === selectedPeer);
	const peerPosts = selected
		? snap.events.filter((e) => e.agent === selected.name).map((e) => `${new Date(e.at).toISOString()} [${e.thread}] ${e.text ?? e.reason ?? e.slice ?? e.kind}`)
		: [];
	return (
		<Stack gap="medium">
			<Stack gap="small">
				<Heading level={2} data-swarm-goal>{record.goal}</Heading>
				<Stack direction="row" gap="small" wrap="wrap">
					<Chip.Root variant="soft" semantic={record.status === "done" ? "positive" : record.status === "failed" ? "negative" : "neutral"} data-swarm-status><Chip.Label>{record.status}</Chip.Label></Chip.Root>
					<Chip.Root variant="soft" data-swarm-phase><Chip.Label>{record.phase}</Chip.Label></Chip.Root>
				</Stack>
				<Stack direction="row" gap="small" wrap="wrap">
					<Card label="Peers" value={`${snap.metrics.donePeers}/${snap.metrics.totalPeers}`} data-swarm-metric="peers" />
					<Card label="Findings" value={snap.metrics.findings} data-swarm-metric="findings" />
					<Card label="Collisions" value={snap.metrics.collisions} data-swarm-metric="collisions" />
					<Card label="Claims" value={snap.metrics.claimsCount} data-swarm-metric="claims" />
					<Card label="Tokens" value={snap.metrics.totalTokens} data-swarm-metric="tokens" />
				</Stack>
			</Stack>
			{snap.claims.length > 0 && (
				<Stack direction="row" gap="small" wrap="wrap" data-swarm-claims>
					{snap.claims.map((c) => (
						<Chip.Root key={`${c.agent}->${c.slice}`} variant="soft" render={<button type="button" onClick={() => setUi({ ...ui, agent: ui.agent === c.agent ? "" : c.agent })} data-swarm-claim data-swarm-agent={c.agent} data-swarm-slice={c.slice} aria-pressed={ui.agent === c.agent}><Chip.Label>{c.agent} → {c.slice}</Chip.Label></button>} />
					))}
				</Stack>
			)}
			<RowList data={{ "data-swarm-peers": "" }}>
				{snap.peers.map((p) => (
					<ChoiceRow key={p.name} Icon={undefined} name={p.name} current={selectedPeer === p.name}
						description={`${p.state} · ${p.turns} turns · ${p.toolCalls} tools · ${p.tokens} tokens${p.lastTool ? ` · last tool: ${p.lastTool}` : ""}`}
						data={{ "data-swarm-peer": p.name, "data-swarm-state": p.state }}
						onChoose={() => { if (selectedPeer === p.name) { setUi({ ...ui, selectedPeer: "" }); route.go({ peer: undefined }); } else { setUi({ ...ui, selectedPeer: p.name }); route.go({ peer: p.name }); } }} />
				))}
			</RowList>
			{selected && (
				<Stack gap="small">
					<Text data-swarm-peer-detail>{selected.name} · {selected.state}</Text>
					<CodeText code={peerPosts.join("\n") || "No posts yet."} language={undefined} />
				</Stack>
			)}
			<Stack direction="row" gap="small" wrap="wrap">
				{THREADS.map((th) => (
					<Chip.Root key={th} variant="soft" semantic={thread === th ? "positive" : "neutral"} render={<button type="button" onClick={() => { setUi({ ...ui, thread: th }); route.go({ thread: th }); }} data-swarm-thread={th} aria-pressed={thread === th}><Chip.Label>{th}</Chip.Label></button>} />
				))}
				<SearchField placeholder={t("search")} value={ui.query} onChange={(value) => setUi({ ...ui, query: value })} data={{ "data-swarm-search": "" }} />
			</Stack>
			<div ref={feedRef} data-swarm-feed data-follows-end={ui.follow ? "true" : "false"} style={{ overflowY: "auto", maxHeight: "50vh" }}>
				<Stack gap="small">
					{filtered.map((e, i) => (
						<Text key={`${e.at}-${i}`} data-swarm-post data-swarm-event data-swarm-thread={e.thread} data-swarm-agent={e.agent ?? ""}>
							{e.agent ?? "system"} · {e.thread} · {new Date(e.at).toLocaleString()}: {e.text ?? e.reason ?? e.slice ?? e.kind}
						</Text>
					))}
					{filtered.length === 0 && <Text data-swarm-empty>No events match.</Text>}
				</Stack>
			</div>
			{held.can.write && (
				<Stack gap="small">
					<TextArea value={draft} onValueChange={setDraft} data-swarm-steer-input placeholder={`Steer ${selectedPeer || "system"}…`} aria-label="Steer message" />
					<Button data-swarm-steer pending={action.pending} disabled={!draft.trim()} onClick={() => action.run(async (ctx) => {
						await held.can.write!.steer({ agent: selectedPeer || "system", text: draft.trim() }, ctx);
						setDraft("");
					})}>{t("steer")}</Button>
				</Stack>
			)}
			<Text data-swarm-board>{record.boardPath || "—"}</Text>
			<ErrorLine text={action.error} />
		</Stack>
	);
}

function ReportScreen({ held }: ThingViewProps<typeof RunKind, ["record", "snapshot"]>) {
	const { snapshot } = held.data;
	const action = useAction(held);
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
			<Heading level={2} data-swarm-report-title>Report</Heading>
			<CodeText code={text || "No report yet."} language={undefined} />
			<Text data-swarm-report>{text ? `${text.split("\n").length} lines` : "No report yet."}</Text>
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
			<Text data-swarm-peers>{t("peers")}: {peers.length ? peers.map((p) => `${p.name} (${p.state})`).join(", ") : record.peers.join(", ") || "—"}</Text>
			<Text data-swarm-board>{record.boardPath || "—"}</Text>
			{record.summary && <Text data-swarm-summary>{record.summary}</Text>}
			{held.can.write && record.status !== "cancelled" && record.status !== "done" && (
				<Button data-swarm-cancel pending={action.pending} onClick={() => action.run((ctx) => held.can.write!.cancel({}, ctx))}>{t("cancel")}</Button>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}