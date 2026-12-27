// Shared read-only run discovery under boardRoot() — imported by worker.ts without pulling
// in @earendil-works/pi-roam/v1/server (which is not available in worker facets).

import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { EpochMs } from "@earendil-works/pi-roam/v1";

/** Default root directory where Pi Swarm stores run boards. */
export function boardRoot(): string {
	return process.env.PI_SWARM_BOARD_ROOT || join(homedir(), ".pi", "swarm-boards");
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
};

async function readRunCandidate(rootReal: string, dir: string, fallbackSession: string, fallbackId: string): Promise<DiscoveredRun | undefined> {
	const confined = await confineDir(rootReal, dir);
	if (!confined) return undefined;
	let run: Record<string, unknown>;
	try { run = JSON.parse(await readFile(join(confined, "run.json"), "utf8")); } catch { return undefined; }
	const mtime = await stat(confined).then((s) => s.mtimeMs).catch(() => 0);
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
