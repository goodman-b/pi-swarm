// The swarm plugin's web facet: a run's page — its record (goal, status, phase, peers, board path and
// summary), its read-only board snapshot, and a cancel action for those who may manage it.

import { Button, Stack, Text } from "@earendil-works/elanor-react";
import { useState } from "react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	GroupIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { RunKind, RunView } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, RunKind, {
		title: messages.message("kindTitle"),
		icon: GroupIcon,
		views: [
			{ id: RunView, title: messages.message("view"), area: "main", component: RunScreen, read: ["record"] },
		],
	});
	self.contribute(Translations, messages.translations);
});

/** A swarm run: its record, its board snapshot, and cancel for those who may manage it. */
function RunScreen({ held }: ThingViewProps<typeof RunKind, ["record"]>) {
	const { record } = held.data;
	const write = held.can.write;
	const action = useAction(held);
	const { t } = useMessages(messages);
	const [board, setBoard] = useState<{ claims: string[]; posts: { actor: string; text: string }[] } | undefined>();
	return (
		<Stack gap="small">
			<Text data-swarm-goal>{record.goal}</Text>
			<Text data-swarm-status>
				{record.status} · {record.phase}
			</Text>
			<Text data-swarm-peers>
				{t("peers")}: {record.peers.length ? record.peers.join(", ") : "—"}
			</Text>
			<Text data-swarm-board>
				{t("board")}: {record.boardPath || "—"}
			</Text>
			{record.summary && (
				<Text data-swarm-summary>
					{t("summary")}: {record.summary}
				</Text>
			)}
			<Text data-swarm-updated>
				{t("updated")}: {new Date(record.updatedAt).toLocaleString()}
			</Text>
			{held.can.read !== undefined && (
				<Button
					data-swarm-board-load
					pending={action.pending}
					onClick={() =>
						action.run(async (ctx) => {
							const snapshot = await held.can.read!.board({}, ctx);
							setBoard(snapshot);
						})
					}
				>
					{t("board")}
				</Button>
			)}
			{board && (
				<Stack gap="small">
					{board.claims.map((claim) => (
						<Text key={claim} data-swarm-claim>
							{claim}
						</Text>
					))}
					{board.posts.map((post, index) => (
						<Text key={`${post.actor}-${index}`} data-swarm-post>
							{post.actor}: {post.text}
						</Text>
					))}
				</Stack>
			)}
			{write !== undefined && record.status !== "cancelled" && record.status !== "done" && (
				<Button
					data-swarm-cancel
					pending={action.pending}
					onClick={() => action.run((ctx) => write.cancel({}, ctx))}
				>
					{t("cancel")}
				</Button>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}