import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { GRANTABLE, TOOLKITS, applyGrants, resetGrants, type Grant } from './capabilities.ts';

export const SETTINGS_PATH = join(homedir(), '.pi', 'swarm.json');
/** Resolved per call so tests (and a second operator home) can point it elsewhere. */
export function settingsPath(): string { return process.env.SWARM_SETTINGS_PATH || SETTINGS_PATH; }
/** Operator-facing problems found while loading. Drained by the UI layer, never silent. */
const DIAGNOSTICS: string[] = [];
export function drainDiagnostics(): string[] { return DIAGNOSTICS.splice(0, DIAGNOSTICS.length); }
let unreadable = false;
export function settingsLocked(): boolean { return unreadable; }
export const DEFAULTS = {
  defaultAgents: 4, maxAgents: 1000, defaultModel: '', defaultEffort: 'low',
  peerMaxTurns: 120, harvestMaxTurns: 60, reduceMaxTurns: 60, graceTurns: 5, wallSeconds: 0, maxConcurrent: 8,
  // Bound for the single machine gate (reduceGate) run after the reducer. Distinct from
  // wallSeconds, which bounds agent phases; a slow test suite needs its own budget.
  gateTimeoutSeconds: 600,
  // For the WHOLE run (not per peer). Size it from the LANE, not the roster - the two known
  // lane shapes differ by 40x:
  //   audit/read-only sweep of a ~1800-line package: 65k-130k per peer (4 peers -> 300-500k)
  //   evidence-verification lane that must re-read canonical docs and emit file:line quotes:
  //   4.6M-5.1M per peer (measured 2026-09-29, 6-peer run sw-4b4b7313)
  // At 256k the cap cut 4-of-4 audit peers with zero lane files. At 12M it cut 5-of-6
  // verification peers with one lane file, and the harvest re-derived everything from source -
  // the same failure at a different scale. Under-sizing looks like a peer problem; check the
  // per-peer share before blaming a peer for thrashing.
  // OFF by default (0): never silently kill 4/20/99/999-peer runs. Peers are bounded by
  // peerMaxTurns + loop-guard + cancel; set a cap explicitly only when the lane needs one.
  runTokenCap: 0,
  boardRoot: join(homedir(), '.pi', 'swarm-boards'),
  widget: true, notifyOnSettle: true, refreshMs: 2000,
  defaultToolkit: 'minimal' as const, defaultTools: [] as string[], sandbox: 'auto' as const,
  grants: {} as Record<string, Grant | null>,
};
export type Settings = typeof DEFAULTS;
export type SandboxTier = 'auto' | 'bwrap' | 'worktree' | 'off';
/** Realistic roster ceiling (stress-tested scale); no artificial 16-peer code limit. */
export const MAX_PEERS = 2048;
const ranges = {
  // No hardcoded 16 ceiling on peer counts (issue #5), but the roster keys stop at the
  // structural array bound above. Concurrency is queue admission, not memory: safe integers.
  defaultAgents: [2, MAX_PEERS], maxAgents: [2, MAX_PEERS], peerMaxTurns: [1, 500], maxConcurrent: [1, Number.MAX_SAFE_INTEGER],
  harvestMaxTurns: [1, 100], reduceMaxTurns: [1, 100], graceTurns: [0, 10], wallSeconds: [0, 86400], refreshMs: [250, 60000],
  gateTimeoutSeconds: [10, 3600],
  runTokenCap: [0, 10_000_000_000],
} as const;
export const EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function parseSettings(raw: unknown): Settings {
  const out = { ...DEFAULTS };
  // Grants FIRST, ahead of every early return. The registry is process-global, so a top-level
  // value that is not an object (null, [], 42, "x") parses fine, skips loadSettings' catch and
  // used to return at the guard below - leaving the PREVIOUS run's grants grantable. Revocation
  // must not depend on the shape of the rest of the file. v0.3.2.
  try { out.grants = applyGrants((raw as any)?.grants); }
  catch (e: any) {
    resetGrants(); out.grants = {};
    DIAGNOSTICS.push(`grants: ${e?.message ?? e} - grant definitions dropped, other settings kept`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const [key, [lo, hi]] of Object.entries(ranges)) {
    const v = r[key];
    if (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi) (out as any)[key] = v;
  }
  for (const key of ['widget', 'notifyOnSettle'] as const) if (typeof r[key] === 'boolean') out[key] = r[key];
  if (typeof r.boardRoot === 'string' && isAbsolute(r.boardRoot)) out.boardRoot = r.boardRoot;
  if (typeof r.defaultModel === 'string' && r.defaultModel.trim()) out.defaultModel = r.defaultModel.trim();
  // defaultTools names are validated against the registry built above; a broken grants block
  // dropped ITSELF only - never the whole file - and left the registry empty (fail closed).
  if (typeof r.defaultEffort === 'string' && EFFORTS.includes(r.defaultEffort)) out.defaultEffort = r.defaultEffort;
  if (typeof r.defaultToolkit === 'string' && TOOLKITS.includes(r.defaultToolkit as any)) out.defaultToolkit = r.defaultToolkit as typeof out.defaultToolkit;
  if (Array.isArray(r.defaultTools)) {
    // Whole-field fallback, unchanged: one unusable name refuses the list. Now it says so.
    const list = [...new Set(r.defaultTools.map(x => typeof x === 'string' ? x.trim() : '').filter(Boolean))];
    const bad = r.defaultTools.filter(x => typeof x !== 'string' || !x.trim() || !Object.hasOwn(GRANTABLE, String(x).trim()));
    if (list.length && !bad.length) out.defaultTools = list;
    if (bad.length) DIAGNOSTICS.push(`defaultTools: refused the whole list (unknown grant name: ${bad.map(x => String(x)).join(', ')}) - grantable: ${Object.keys(GRANTABLE).join(', ')}`);
  }
  if (r.sandbox === 'auto' || r.sandbox === 'bwrap' || r.sandbox === 'worktree' || r.sandbox === 'off') out.sandbox = r.sandbox;
  else if (r.sandbox !== undefined) DIAGNOSTICS.push(`sandbox: invalid value ${JSON.stringify(r.sandbox)} - falling back to ${JSON.stringify(out.sandbox)} (expected auto|bwrap|worktree|off)`);
  out.defaultAgents = Math.min(out.defaultAgents, out.maxAgents);
  return out;
}
export function loadSettings(): Settings {
  const file = settingsPath();
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e: any) {
    // Missing file is normal. An unreadable one must never be replaced by defaults.
    unreadable = existsSync(file);
    if (unreadable) DIAGNOSTICS.push(`${file} is unreadable (${e?.message ?? e}) - running on defaults; saves are refused until you fix the file`);
    // The registry is process-global, so both branches must state it explicitly: a broken file
    // FAILS CLOSED (nothing grantable), a missing one gets the shipped defaults. Returning
    // DEFAULTS without touching GRANTABLE left last run's capabilities live either way.
    if (unreadable) resetGrants(); else applyGrants(DEFAULTS.grants);
    return { ...DEFAULTS };
  }
  unreadable = false;
  return parseSettings(raw);
}
export function saveSettings(raw: unknown): Settings {
  const file = settingsPath();
  // Re-check the disk, not the stale module-level flag from an earlier loadSettings():
  // the operator may have fixed the file since. Refuse only if it is still present and
  // unreadable / not valid JSON right now.
  if (existsSync(file)) {
    try { JSON.parse(readFileSync(file, 'utf8')); unreadable = false; }
    catch { throw new Error(`Refusing to overwrite ${file}: it is unreadable. Fix or remove it, then retry.`); }
  } else unreadable = false;
  const settings = parseSettings(raw);
  mkdirSync(dirname(file), { recursive: true });
  // Same rule as board.ts atomicJson: unique name, chmod (mode is only honoured on create),
  // unlink on every path. A pid-only name collides on pid reuse and a throw left litter behind.
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } finally { rmSync(tmp, { force: true }); }
  return settings;
}
