// Shared read-only run discovery under boardRoot() — imported by worker.ts without pulling
// in @earendil-works/pi-roam/v1/server (which is not available in worker facets).

import { existsSync, readFileSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { EpochMs } from "@earendil-works/pi-roam/v1";

/** Board root: $PI_SWARM_BOARD_ROOT, else ~/.pi/swarm.json "boardRoot" (absolute & exists), else ~/.pi/swarm-boards. */
export function boardRoot(): string {
	if (process.env.PI_SWARM_BOARD_ROOT) return process.env.PI_SWARM_BOARD_ROOT;
	try {
		const cfg = JSON.parse(readFileSync(join(homedir(), ".pi", "swarm.json"), "utf8")) as { boardRoot?: unknown };
		if (typeof cfg.boardRoot === "string" && isAbsolute(cfg.boardRoot) && existsSync(cfg.boardRoot)) return cfg.boardRoot;
	} catch { /* no config / unreadable: default below */ }
	return join(homedir(), ".pi", "swarm-boards");
}

async function confineDir(rootReal: string, dir: string): Promise<string | undefined> {
	try {
		const target = await realpath(dir);
		const rel = relative(rootReal, target);
		if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined;
		return target;
	} catch {
		return undefined;
	}
}

/** One recent run discovered under `boardRoot()`, read-only. */
export type DiscoveredRun = {
	runId: string;
	session: string;
	state: string;
	phase: string;
	peers: string[];
	updatedAt: EpochMs;
	dir: string;
	goal: string;
	source?: "extension" | "cli";
};

/** Map a fleet-CLI `members.json` member status to the canonical peer/run state. */
export function fleetMemberState(status: unknown): string {
	switch (String(status ?? "")) {
		case "working":
		case "running":
		case "active": return "running";
		case "waiting":
		case "queued": return "queued";
		case "failed":
		case "error": return "failed";
		case "killed":
		case "done": return "done";
		default: return typeof status === "string" && status ? status : "unknown";
	}
}

async function hasBoardJsonl(dir: string): Promise<boolean> {
	return stat(join(dir, "board.jsonl")).then(() => true).catch(() => false);
}

async function readRunCandidate(rootReal: string, dir: string, fallbackSession: string, fallbackId: string): Promise<DiscoveredRun | undefined> {
	const confined = await confineDir(rootReal, dir);
	if (!confined || !(await hasBoardJsonl(confined))) return undefined;
	const mtime = await stat(confined).then((s) => s.mtimeMs).catch(() => 0);
	let run: Record<string, unknown> | undefined;
	try { run = JSON.parse(await readFile(join(confined, "run.json"), "utf8")); } catch { /* fleet CLI run: members.json */ }
	if (run) {
		const updated = Number(run.updatedAt ?? run.saved ?? run.started ?? mtime);
		const peers = Array.isArray(run.peers)
			? run.peers.map((p: unknown) => typeof p === "string" ? p : (p && typeof p === "object" && typeof (p as any).name === "string" ? (p as any).name : "")).filter(Boolean)
			: [];
		return {
			runId: typeof run.id === "string" && run.id ? run.id : fallbackId,
			session: typeof run.session === "string" && run.session ? run.session : fallbackSession,
			state: typeof run.state === "string" ? run.state : "unknown",
			phase: typeof run.phase === "string" ? run.phase : "idle",
			peers,
			updatedAt: (Number.isFinite(updated) ? updated : mtime) as EpochMs,
			dir: confined,
			goal: typeof run.goal === "string" ? run.goal : "",
			source: "extension",
		};
	}
	let membersDoc: Record<string, unknown>;
	try { membersDoc = JSON.parse(await readFile(join(confined, "members.json"), "utf8")); } catch { return undefined; }
	const members = (membersDoc.members && typeof membersDoc.members === "object" ? membersDoc.members : {}) as Record<string, Record<string, unknown>>;
	const list = Object.values(members);
	const peers = list.map((m) => typeof m.name === "string" ? m.name : "").filter(Boolean);
	const mapped = list.map((m) => fleetMemberState(m.status));
	const state = mapped.some((s) => s === "running") ? "running" : mapped.some((s) => s === "queued") ? "queued" : mapped.some((s) => s === "failed") ? "failed" : peers.length ? "done" : "unknown";
	const updatedMs = list.reduce((max, m) => {
		const v = Number(m.updated_at ?? m.created_at ?? 0);
		return Number.isFinite(v) && v > 0 ? Math.max(max, v * 1000) : max;
	}, 0);
	return {
		runId: typeof membersDoc.run_id === "string" && membersDoc.run_id ? membersDoc.run_id : fallbackId,
		session: typeof membersDoc.session === "string" && membersDoc.session ? membersDoc.session : fallbackSession,
		state,
		phase: state === "running" || state === "queued" ? "peers" : "settled",
		peers,
		updatedAt: (updatedMs || mtime) as EpochMs,
		dir: confined,
		goal: typeof membersDoc.goal === "string" && membersDoc.goal ? membersDoc.goal : typeof membersDoc.title === "string" ? membersDoc.title : "",
		source: "cli",
	};
}

/** Read-only scan of boardRoot() (both <root>/<run> and <root>/<session>/<run>) newest first. */
export async function discoverRuns(limit = 20): Promise<DiscoveredRun[]> {
	let rootReal: string;
	try { rootReal = await realpath(resolve(boardRoot())); } catch { return []; }
	let entries;
	try { entries = await readdir(rootReal, { withFileTypes: true }); } catch { return []; }
	const runs: DiscoveredRun[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
		const topDir = join(rootReal, entry.name);
		const direct = await readRunCandidate(rootReal, topDir, "", entry.name);
		if (direct && !seen.has(direct.dir)) {
			seen.add(direct.dir);
			runs.push(direct);
			continue;
		}
		// Standard layout: <boardRoot>/<session>/<run>/run.json
		let sub;
		try { sub = await readdir(topDir, { withFileTypes: true }); } catch { continue; }
		for (const child of sub) {
			if (!child.isDirectory() && !child.isSymbolicLink()) continue;
			const nested = await readRunCandidate(rootReal, join(topDir, child.name), entry.name, child.name);
			if (nested && !seen.has(nested.dir)) {
				seen.add(nested.dir);
				runs.push(nested);
			}
		}
	}
	return runs.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Math.max(1, Math.min(limit, 100)));
}
