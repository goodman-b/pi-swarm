import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BOARD_BIN = join(dirname(fileURLToPath(import.meta.url)), 'board', 'swarm-board');

export function component(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value)) throw new Error('Invalid run/session identifier');
  return value;
}

export function atomicJson(path: string, value: unknown): void {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
}

// ---------------------------------------------------------------- storage helpers

const TS_FLOOR = 1_000_000_000; // 2001-09-09; below this is not a real timestamp

/** Filesystem-safe component. Rejects traversal rather than mangling it; always prefixes
 * dot-leading / all-dot results so '..a' stays distinct from 'a' (board/swarm-board safe_name). */
export function safeName(raw: string): string {
  const out = String(raw).replace(/[^\p{L}\p{N}_.\-]/gu, '_');
  if (!out || out.startsWith('.') || out.replace(/\./g, '') === '') return '_' + out;
  return out;
}

function sha1_10(text: string): string {
  return createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 10);
}

function lockTimeoutMs(): number {
  const v = Number(process.env.SWARM_BOARD_LOCK_TIMEOUT ?? '');
  return Number.isFinite(v) && v > 0 ? Math.min(v * 1000, 120_000) : 10_000;
}

/** Resolve a run dir inside root, refusing escape. create=true materialises dir+claims/. */
export function runDirFor(root: string, runId: string, create = true): string {
  const base = resolve(root);
  const d = resolve(base, safeName(runId));
  if (d !== base && !d.startsWith(base + sep)) throw new Error('refusing: --run escapes the board root');
  if (d === base) throw new Error('refusing: --run escapes the board root');
  if (create) mkdirSync(join(d, 'claims'), { recursive: true, mode: 0o700 });
  return d;
}

function coerceTs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

/** The one JSONL parser: torn/malformed lines skipped, non-dict / non-string-kind records
 * dropped, ts coerced to a finite number (0 when unusable). Never throws on bad content. */
export function parseBoardEvents(file: string): any[] {
  let raw: string;
  try { raw = readFileSync(file, 'utf8'); } catch { return []; }
  const out: any[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: any;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || typeof obj.kind !== 'string') continue;
    obj.ts = coerceTs(obj.ts);
    out.push(obj);
  }
  return out;
}

export function events(dir: string): any[] {
  return parseBoardEvents(join(dir, 'board.jsonl'));
}

function claimsDirOf(dir: string): string {
  const nested = join(dir, 'claims');
  if (existsSync(nested)) return nested;
  return basename(dir) === 'claims' ? dir : nested;
}

/** Sorted claims/*.json (run dir or claims dir), skipping in-flight .tmp / lock files and
 * unparsable payloads; keeps only records with string slice + agent. */
export function readClaimsDir(dir: string): { slice: string; agent: string; ts?: unknown; note?: unknown }[] {
  let names: string[];
  try { names = readdirSync(claimsDirOf(dir)).sort(); } catch { return []; }
  const out: any[] = [];
  for (const name of names) {
    if (/\.(tmp|lock)$/.test(name)) continue;
    try {
      const c = JSON.parse(readFileSync(join(claimsDirOf(dir), name), 'utf8'));
      if (c && typeof c === 'object' && typeof c.slice === 'string' && typeof c.agent === 'string') out.push(c);
    } catch { /* publication can be in flight */ }
  }
  return out;
}

// ---------------------------------------------------------------- locking

const chainByLock = new Map<string, Promise<unknown>>();

export async function withFileLock<T>(lockPath: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = chainByLock.get(lockPath) ?? Promise.resolve();
  let openGate!: () => void;
  const gate = new Promise<void>(r => { openGate = r; });
  chainByLock.set(lockPath, prev.then(() => gate));
  await prev;
  const timeout = lockTimeoutMs();
  const deadline = Date.now() + timeout;
  let fd: number | undefined;
  let myIno: number | undefined;
  try {
    for (;;) {
      try {
        fd = openSync(lockPath, 'wx', 0o600);
        writeFileSync(fd, `${process.pid}\n`);
        myIno = statSync(lockPath).ino;
        break;
      } catch (e: any) {
        if (e.code !== 'EEXIST') throw e;
        // Stale-lock guard: only reclaim a timed-out lock whose PID is dead/invalid and
        // whose inode is unchanged between inspect and unlink (a live holder on slow
        // GC/fsync must never lose mutual exclusion to a reclaimer).
        try {
          const st1 = statSync(lockPath);
          if (Date.now() - st1.mtimeMs > timeout) {
            let pid = 0; try { pid = parseInt(readFileSync(lockPath, 'utf8').trim(), 10); } catch { /* invalid */ }
            let dead = !Number.isFinite(pid) || pid <= 0;
            if (!dead) { try { process.kill(pid, 0); dead = false; } catch (e: any) { dead = e?.code === 'ESRCH'; } }
            if (dead && statSync(lockPath).ino === st1.ino) { unlinkSync(lockPath); continue; }
          }
        } catch { continue; }
        if (Date.now() > deadline) throw new Error('board is locked by another process');
        await new Promise(r => setTimeout(r, 20));
      }
    }
    try { return await fn(); }
    finally {
      try { closeSync(fd!); } catch { /* already closed */ }
      // Only unlink the lock we created: a reclaimer may have replaced it after
      // a stale timeout, and unlinking the new holder's lock would break exclusion.
      try { if (statSync(lockPath).ino === myIno) unlinkSync(lockPath); } catch { /* replaced or already gone */ }
    }
  } finally { openGate(); }
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)); }
void sleep;

// ---------------------------------------------------------------- rendering

const CTRL = new Set([...Array(32).keys()].filter(c => c !== 9).concat([127]));

export function clean(x: unknown, limit = 2000): string {
  let out = String(x).replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, ' ¶ ');
  out = [...out].filter(ch => !CTRL.has(ch.codePointAt(0)!)).join('');
  return out.length <= limit ? out : out.slice(0, limit) + '… [truncated — full text in board.jsonl]';
}

function fmtTime(ts: unknown): string {
  const d = new Date((typeof ts === 'number' && Number.isFinite(ts) ? ts : 0) * 1000);
  return Number.isNaN(d.getTime()) ? '00:00:00' : d.toTimeString().slice(0, 8);
}

export function fmtEvent(ev: any): string {
  const t = fmtTime(ev.ts);
  const who = ev.agent ?? '-';
  if (ev.kind === 'post') return `[${t}] ${clean(who)} @${clean(ev.thread ?? 'main')}: ${clean(ev.text ?? '')}`;
  if (ev.kind === 'claim' || ev.kind === 'release') {
    return `[${t}] ${clean(who)} ${String(ev.kind).toUpperCase()} ${clean(ev.slice ?? '')}${ev.note ? ` — ${clean(ev.note)}` : ''}`;
  }
  if (ev.kind === 'done') return `[${t}] ${clean(who)} DONE: ${clean(ev.reason ?? '')}${ev.artifact ? ` -> ${clean(ev.artifact)}` : ''}`;
  if (ev.kind === 'blocked') return `[${t}] ${clean(who)} BLOCKED: ${clean(ev.reason ?? '')}`;
  if (ev.kind === 'goal') return `[${t}] GOAL SET`;
  return `[${t}] ${clean(String(who))} ${clean(String(ev.kind ?? '?'))}: ${clean(JSON.stringify(ev))}`;
}

function identKey(name: string): string {
  return `${safeName(name).slice(0, 32)}.${sha1_10(String(name))}`;
}

/** Slices completed by a 'done' event: map of sliceKey -> {slice, agent} (first completer wins).
 * Only slices recorded on a done event's `slices` array count; a bare done with no slices
 * completes nothing. */
export function completedSlices(evs: any[]): Map<string, { slice: string; agent: string }> {
  const out = new Map<string, { slice: string; agent: string }>();
  for (const e of evs) {
    if (e?.kind !== 'done' || !Array.isArray(e.slices)) continue;
    for (const s of e.slices) {
      if (typeof s !== 'string' || !s.trim()) continue;
      const k = sliceKey(s);
      if (!out.has(k)) out.set(k, { slice: s, agent: typeof e.agent === 'string' ? e.agent : '?' });
    }
  }
  return out;
}

export function sliceKey(name: string): string {
  const norm = String(name).split(/\s+/).filter(Boolean).join(' ').toLowerCase();
  return `${safeName(norm).slice(0, 40)}.${sha1_10(norm)}`;
}

class BoardExit extends Error {
  constructor(readonly output: string, readonly code = 3) { super(output); }
}

// ---------------------------------------------------------------- Board

export interface BoardCallOpts { me?: string; signal?: AbortSignal }

export class Board {
  constructor(readonly root: string, readonly runId: string) {
    if (typeof runId !== 'string' || !runId) throw new Error('Invalid run identifier');
  }
  get dir(): string { return runDirFor(this.root, this.runId, false); }

  private dirFor(create: boolean): string { return runDirFor(this.root, this.runId, create); }
  private readEvents(): any[] { return parseBoardEvents(join(this.dirFor(false), 'board.jsonl')); }

  private async append(event: any): Promise<any> {
    const dir = this.dirFor(true);
    return withFileLock(join(dir, 'board.lock'), () => {
      const path = join(dir, 'board.jsonl');
      const fd = openSync(path, 'a');
      try {
        // Terminate a torn tail so a crashed write only loses its own record.
        try {
          const size = statSync(path).size;
          if (size > 0) {
            const probe = openSync(path, 'r');
            try {
              const buf = Buffer.alloc(1);
              readSync(probe, buf, 0, 1, size - 1);
              if (buf[0] !== 0x0a) writeFileSync(fd, '\n');
            } finally { closeSync(probe); }
          }
        } catch { /* fresh / empty file */ }
        event.ts = Date.now() / 1000; // stamped inside the lock: disk order == ts order
        writeFileSync(fd, JSON.stringify(event) + '\n');
        fsyncSync(fd);
      } finally { closeSync(fd); }
      return event;
    });
  }

  async call(who: string | string[], args: string[] = [], signal?: AbortSignal): Promise<string> {
    let me = '';
    if (Array.isArray(who)) { const opts = (args as any) as BoardCallOpts; me = opts?.me ?? ''; signal = opts?.signal ?? signal; args = who; }
    else me = who;
    if (signal?.aborted) throw new Error('Board operation aborted');
    const verb = args[0];
    if (!verb) throw new Error('Board operation failed: no verb given');
    if (['post', 'claim', 'release', 'done', 'blocked', 'inbox'].includes(verb) && !me.trim())
      throw new Error(`${verb} needs --me <name>; it is how peers know who you are`);
    try {
      switch (verb) {
        case 'goal': return await this.cmdGoal(args.slice(1));
        case 'post': return await this.cmdPost(me, args.slice(1));
        case 'inbox': return await this.cmdInbox(me, args.slice(1));
        case 'claim': return await this.cmdClaim(me, args.slice(1));
        case 'release': return await this.cmdRelease(me, args.slice(1));
        case 'claims': return this.cmdClaims();
        case 'team': return this.cmdTeam();
        case 'budget': return this.cmdBudget();
        case 'log': return this.cmdLog(args.slice(1));
        case 'done': return await this.cmdDone(me, args.slice(1));
        case 'blocked': return await this.cmdBlocked(me, args.slice(1));
        case 'reap': return await this.cmdReap(args.slice(1));
        case 'rescue': return await this.cmdRescue(me, args.slice(1));
        default: throw new Error(`Board operation failed: unknown verb ${verb}`);
      }
    } catch (e: any) {
      if (e instanceof BoardExit) return e.output;
      throw e;
    }
  }

  // -- verbs ---------------------------------------------------------------

  private async cmdGoal(args: string[]): Promise<string> {
    let set: string | undefined;
    for (let i = 0; i < args.length; i++) if (args[i] === '--set') set = args[++i];
    if (set) {
      const dir = this.dirFor(true);
      const meta = join(dir, 'meta.json');
      if (!existsSync(meta)) writeFileSync(meta, JSON.stringify({ session: process.env.PI_SESSION_ID ?? '', created: Date.now() / 1000 }) + '\n', { mode: 0o600 });
      await this.append({ kind: 'goal', agent: 'system', text: set });
      writeFileSync(join(dir, 'GOAL.md'), set, { mode: 0o600 });
      return 'goal set';
    }
    try { return readFileSync(join(this.dirFor(false), 'GOAL.md'), 'utf8'); } catch { return 'no goal set'; }
  }

  private async cmdPost(me: string, args: string[]): Promise<string> {
    const thread = args[0] ?? 'main';
    const parts = args.slice(1).filter(a => a !== '--');
    if (parts.includes('--stdin')) throw new Error('post --stdin is only available in the standalone board/swarm-board CLI');
    const text = parts.join(' ');
    if (!text.trim()) throw new Error('empty post — message text was lost');
    await this.append({ kind: 'post', agent: me, thread, text });
    return `posted to @${thread}`;
  }

  private async cmdInbox(me: string, args: string[]): Promise<string> {
    const dir = this.dirFor(false);
    if (!existsSync(dir)) throw new Error(`no such run: ${this.runId}`);
    const all = args.includes('--all');
    const evs = this.readEvents();
    const primary = join(dir, 'inbox', `${identKey(me)}.cursor`);
    const legacy = join(dir, `.cursor-${identKey(me)}`);
    let seen = 0;
    if (!all) {
      for (const p of [primary, legacy]) {
        try { const n = parseInt(readFileSync(p, 'utf8').trim(), 10); if (Number.isFinite(n)) seen = Math.max(seen, n); } catch { /* no cursor yet */ }
      }
    }
    seen = Math.min(Math.max(0, seen), evs.length);
    const fresh = evs.slice(seen).filter(e => e.agent !== me);
    if (!fresh.length) {
      if (!all) await this.writeCursor(dir, me, evs.length);
      return 'no new messages';
    }
    const out = `${fresh.length} new:\n` + fresh.map(e => '  ' + fmtEvent(e)).join('\n');
    if (!all) await this.writeCursor(dir, me, evs.length); // only after delivery is rendered; --all must not consume the cursor
    return out;
  }

  private async writeCursor(dir: string, me: string, count: number): Promise<void> {
    await withFileLock(join(dir, 'board.lock'), () => {
      mkdirSync(join(dir, 'inbox'), { recursive: true, mode: 0o700 });
      const writeAtomic = (target: string) => {
        const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
        try { writeFileSync(tmp, String(count), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, target); }
        finally { rmSync(tmp, { force: true }); }
      };
      writeAtomic(join(dir, 'inbox', `${identKey(me)}.cursor`));
      writeAtomic(join(dir, `.cursor-${identKey(me)}`)); // legacy cursor
    });
  }

  private async cmdClaim(me: string, args: string[]): Promise<string> {
    // Parse flags before positionals: `--note <text>` before the slice must not make the
    // note text look like the slice (the old first-non-flag scan did exactly that).
    let slice = '';
    let note = '';
    let force = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--note') { note = args[++i] ?? ''; continue; }
      if (a === '--force' || a === '--force=true') { force = true; continue; }
      if (a === '--force=false') { force = false; continue; }
      if (a === '--') continue; // separator: next arg is positional
      if (a.startsWith('--')) { if (!a.includes('=')) i++; continue; }
      if (!slice) slice = a;
    }
    if (!slice.trim()) throw new Error('claim needs a non-empty slice');
    const dir = this.dirFor(true);
    const lockPath = join(dir, 'claims', sliceKey(slice));
    return withFileLock(join(dir, 'claims.lock'), async () => {
      if (!force) {
        const doneBy = completedSlices(this.readEvents()).get(sliceKey(slice));
        if (doneBy) throw new BoardExit(`DENIED: slice "${slice}" was already completed by ${doneBy.agent}. Pick an unclaimed/uncompleted slice (or pass --force to re-audit).`);
      }
      try {
        writeFileSync(lockPath, JSON.stringify({ agent: me, ts: Date.now() / 1000, slice, note }), { flag: 'wx', mode: 0o600 });
      } catch (e: any) {
        if (e.code !== 'EEXIST') throw e;
        let held: any = null;
        try { held = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { /* unreadable */ }
        const holder = held?.agent ?? '?';
        if (holder === me) return `already yours: ${slice}`;
        await this.append({ kind: 'post', agent: me, thread: 'claims', text: `collision on '${slice}' — held by ${holder}, backing off` });
        throw new BoardExit(`DENIED: '${slice}' is held by ${holder}. Pick different work.`);
      }
      await this.append({ kind: 'claim', agent: me, slice, note });
      return `claimed: ${slice}`;
    });
  }

  private async cmdRelease(me: string, args: string[]): Promise<string> {
    const slice = args.find(a => !a.startsWith('--')) ?? '';
    const dir = this.dirFor(false);
    if (!existsSync(join(dir, 'claims'))) throw new BoardExit(`not held: ${slice} — no such run`);
    const lockPath = join(dir, 'claims', sliceKey(slice));
    return withFileLock(join(dir, 'claims.lock'), async () => {
      if (!existsSync(lockPath)) throw new BoardExit(`not held: ${slice} — nothing to release`);
      let held: any = null;
      try { held = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { /* unreadable */ }
      if (!held) throw new BoardExit(`refusing: claim file for '${slice}' is unreadable — not releasing a lock whose owner cannot be established`);
      if (held.agent !== me) throw new BoardExit(`not yours to release: ${slice} (held by ${held.agent ?? '?'})`);
      unlinkSync(lockPath);
      await this.append({ kind: 'release', agent: me, slice });
      return `released: ${slice}`;
    });
  }

  private cmdClaims(): string {
    const dir = this.dirFor(false);
    if (!existsSync(join(dir, 'claims')) && !existsSync(join(dir, 'board.jsonl'))) return 'no active claims';
    const rows = readClaimsDir(dir).filter(r => r.slice);
    const done = [...completedSlices(this.readEvents()).values()];
    if (!rows.length && !done.length) return 'no active claims';
    const parts: string[] = [];
    if (!rows.length) parts.push('no active claims');
    if (rows.length) {
      const now = Date.now() / 1000;
      const lines = rows.map(r => {
        const age = typeof r.ts === 'number' && Number.isFinite(r.ts) && r.ts > 0 ? `${Math.floor(now - r.ts)}s` : 'age?';
        return `  ${clean(r.slice)}  [${clean(r.agent)}, ${age}]${r.note ? ` — ${clean(r.note)}` : ''}`;
      });
      parts.push(`${rows.length} active claims:\n${lines.join('\n')}`);
    }
    if (done.length) parts.push(`Completed slices:\n${done.map(d => `  ${clean(d.slice)}  [completed by ${clean(d.agent)}]`).join('\n')}`);
    return parts.join('\n');
  }

  private cmdTeam(): string {
    const agents = new Map<string, { posts: number; claims: number; state: string; last: number }>();
    for (const e of this.readEvents()) {
      if (typeof e.agent !== 'string' || !e.agent || e.agent === 'system' || e.agent === 'reaper') continue;
      const s = agents.get(e.agent) ?? { posts: 0, claims: 0, state: 'active', last: 0 };
      s.last = Math.max(s.last, typeof e.ts === 'number' ? e.ts : 0);
      if (e.kind === 'post') s.posts++;
      else if (e.kind === 'claim') s.claims++;
      else if (e.kind === 'done' || e.kind === 'blocked') s.state = e.kind;
      agents.set(e.agent, s);
    }
    if (!agents.size) return 'no agents yet';
    const now = Date.now() / 1000;
    const lines = [...agents.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([who, s]) =>
      `  ${clean(who).slice(0, 16).padEnd(16)} ${s.state.padEnd(8)} posts=${String(s.posts).padEnd(3)} claims=${String(s.claims).padEnd(3)} idle=${Math.floor(now - s.last)}s`);
    return `${agents.size} agents:\n${lines.join('\n')}`;
  }

  private cmdBudget(): string {
    const evs = this.readEvents();
    let cap: any = {};
    try { const parsed = JSON.parse(readFileSync(join(this.dirFor(false), 'budget.json'), 'utf8')); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) cap = parsed; } catch { /* no cap */ }
    const real = evs.map(e => e.ts).filter((t: any) => typeof t === 'number' && Number.isFinite(t) && t > TS_FLOOR);
    const started = real.length ? Math.min(...real) : Date.now() / 1000;
    const elapsed = Math.floor(Date.now() / 1000 - started);
    const done = evs.filter(e => e.kind === 'done' || e.kind === 'blocked').length;
    const wall = typeof cap.wall_s === 'number' && Number.isFinite(cap.wall_s) ? cap.wall_s : null;
    let out = `elapsed:   ${elapsed}s${wall ? ` / ${wall}s cap` : ''}\nevents:    ${evs.length}\nfinished:  ${done} agents`;
    if (wall && elapsed > wall) out += '\nOVER WALL-CLOCK BUDGET — wrap up now, post your best partial result.';
    return out;
  }

  private cmdLog(args: string[]): string {
    let thread = '', tail = 50;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--thread') thread = args[++i] ?? '';
      if (args[i] === '--tail') tail = Number(args[++i]);
    }
    let evs = this.readEvents();
    if (thread) evs = evs.filter(e => e.thread === thread);
    if (!(tail > 0)) return '';
    return evs.slice(-tail).map(fmtEvent).join('\n');
  }

  private async cmdDone(me: string, args: string[]): Promise<string> {
    let artifact = '';
    const rest: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--artifact') artifact = args[++i] ?? '';
      else if (args[i] !== '--') rest.push(args[i]);
    }
    // Capture and release the agent's held slices first so the done event records
    // exactly what was completed; later peers must not re-audit them.
    const held = await releaseAgentClaims(this.dirFor(false), me);
    await this.append({ kind: 'done', agent: me, reason: rest.join(' '), ...(artifact ? { artifact } : {}), ...(held.length ? { slices: held } : {}) });
    return 'DONE recorded. Stop working and return your summary.';
  }

  private async cmdBlocked(me: string, args: string[]): Promise<string> {
    await this.append({ kind: 'blocked', agent: me, reason: args.filter(a => a !== '--').join(' ') });
    return 'BLOCKED recorded. This is a SUCCESSFUL outcome — stop and report. Do not work around a blocker you were not asked to remove.';
  }

  private async cmdReap(args: string[]): Promise<string> {
    let older = 1800;
    for (let i = 0; i < args.length; i++) if (args[i] === '--older-than') older = Number(args[++i]);
    if (!(Number.isFinite(older) && older >= 0)) throw new Error('refusing: --older-than must be a finite number >= 0 seconds');
    const dir = this.dirFor(false);
    if (!existsSync(join(dir, 'claims'))) return 'no claims';
    return withFileLock(join(dir, 'claims.lock'), async () => {
      let reaped = 0; const lines: string[] = [];
      for (const name of readdirSync(join(dir, 'claims')).sort()) {
        if (name.endsWith('.tmp') || name.endsWith('.lock')) continue;
        let row: any = null;
        try { row = JSON.parse(readFileSync(join(dir, 'claims', name), 'utf8')); } catch { continue; }
        if (!row || typeof row !== 'object') continue;
        const ts = row.ts;
        if (typeof ts !== 'number' || !Number.isFinite(ts) || !(ts > TS_FLOOR)) { lines.push(`skipping ${clean(name)}: claim has no usable timestamp`); continue; }
        const age = Date.now() / 1000 - ts;
        if (age < older) continue;
        unlinkSync(join(dir, 'claims', name));
        await this.append({ kind: 'release', agent: 'reaper', slice: row.slice ?? name, note: `reaped from ${row.agent ?? '?'} after ${Math.floor(age)}s` });
        lines.push(`reaped: ${clean(row.slice ?? '?')} (held by ${clean(row.agent ?? '?')}, ${Math.floor(age)}s)`);
        reaped++;
      }
      lines.push(`${reaped} reaped`);
      return lines.join('\n');
    });
  }

  private async cmdRescue(_me: string, args: string[]): Promise<string> {
    const slice = args.find(a => !a.startsWith('--')) ?? '';
    let staleAfter = 300, force = false;
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--stale-after') staleAfter = Number(args[++i]);
      if (args[i] === '--force') force = true;
    }
    const dir = this.dirFor(false);
    if (!existsSync(join(dir, 'claims'))) throw new BoardExit('nothing to rescue: no such run');
    const lockPath = join(dir, 'claims', sliceKey(slice));
    return withFileLock(join(dir, 'claims.lock'), async () => {
      if (!existsSync(lockPath)) throw new BoardExit(`not held: ${slice}`);
      let held: any = null;
      try { held = JSON.parse(readFileSync(lockPath, 'utf8')); } catch { /* unreadable */ }
      if (!held) throw new BoardExit(`refusing: claim file for '${slice}' is unreadable`);
      const holder = held.agent ?? '?';
      const lastSeen = this.readEvents().filter(e => e.agent === holder && typeof e.ts === 'number' && e.ts > TS_FLOOR)
        .reduce<number | null>((m, e) => (m === null ? e.ts : Math.max(m, e.ts)), null);
      const staleFor = lastSeen === null ? null : Date.now() / 1000 - lastSeen;
      if (!force && (staleFor === null || staleFor <= staleAfter)) {
        throw new Error(`refusing: ${holder} ${staleFor === null ? 'liveness unknown - no recent post proves it dead' : `posted ${Math.floor(staleFor)}s ago (<= ${staleAfter}s)`}; use --force to override`);
      }
      unlinkSync(lockPath);
      let why = staleFor === null ? 'no board events at all' : `dead: no event for ${Math.floor(staleFor)}s`;
      if (force) why += ' (forced)';
      await this.append({ kind: 'release', agent: 'reaper', slice: held.slice ?? slice, note: `rescued from ${holder}: ${why}` });
      return `rescued: ${slice} (held by ${holder}, ${why})`;
    });
  }
}

/** Release every claim owned by `agent` in a run dir, logging one release event each.
 * Returns the released slice names. Missing dir / no claims => []. */
export async function releaseAgentClaims(dir: string, agent: string): Promise<string[]> {
  const claimsDir = claimsDirOf(dir);
  if (!existsSync(claimsDir)) return [];
  const released: string[] = [];
  // Hold claims.lock across the whole scan+unlink so a concurrent claim cannot slip in between.
  await withFileLock(join(dir, 'claims.lock'), async () => {
    let names: string[];
    try { names = readdirSync(claimsDir).sort(); } catch { return; }
    for (const name of names) {
      if (/\.(tmp|lock)$/.test(name)) continue;
      let row: any;
      try { row = JSON.parse(readFileSync(join(claimsDir, name), 'utf8')); } catch { continue; }
      if (!row || row.agent !== agent || typeof row.slice !== 'string') continue;
      try { unlinkSync(join(claimsDir, name)); } catch { continue; }
      await withFileLock(join(dir, 'board.lock'), () => {
        const fd = openSync(join(dir, 'board.jsonl'), 'a');
        try {
          writeFileSync(fd, JSON.stringify({ kind: 'release', agent, slice: row.slice, ts: Date.now() / 1000 }) + '\n');
          fsyncSync(fd);
        } finally { closeSync(fd); }
      });
      released.push(row.slice);
    }
  });
  return released;
}