import { closeSync, openSync, fstatSync, readSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { boardOverview, type DisplayRun, type BoardOverview } from './history.ts';
import { completedSlices } from './board.ts';
import { GRANTABLE } from './capabilities.ts';
import { peerCounts, peerCachePct, runCachePct } from './runtime.ts';
import type { Settings } from './settings.ts';

export const clean = (s: unknown) => String(s ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ').replace(/\t/g, '    ');
export const oneLine = (s: unknown) => clean(s).replace(/[\n\r\t]+/g, ' · ');
const pad = (s: string, n: number) => s + ' '.repeat(Math.max(0, n - visibleWidth(s)));
export interface DeadlineOverrun { phase: string; budgetSeconds: number; elapsedSeconds: number; detail?: string }
// Runtime may not yet record deadlineOverruns (core-safety merge pending); read it
// defensively so this view compiles and renders before and after that merge.
function deadlineOverrunLines(r: DisplayRun): string[] {
  const raw = (r as DisplayRun & { deadlineOverruns?: DeadlineOverrun[] }).deadlineOverruns;
  if (!Array.isArray(raw)) return [];
  const overruns = raw.filter(o => o && typeof o.phase === 'string' && Number.isFinite(o.budgetSeconds) && Number.isFinite(o.elapsedSeconds));
  if (!overruns.length) return [];
  const parts = overruns.map(o => `${oneLine(o.phase)} ${o.budgetSeconds}s budget / ${o.elapsedSeconds}s elapsed${o.detail ? ` — ${oneLine(o.detail)}` : ''}`);
  return [`Deadline overruns (${overruns.length}): ${parts.join(' · ')}`];
}
export const TABS = ['Overview', 'Board', 'Peers', 'Report'] as const;
type Tab = typeof TABS[number];
type Filter = 'all' | 'findings' | 'claims';
export type PeerSort = 'state' | 'tokens' | 'activity';
export const PEER_SORTS: readonly PeerSort[] = ['state', 'tokens', 'activity'];
type Bucket = 'running' | 'queued' | 'failed' | 'done' | 'harvest';
const BUCKETS: readonly Bucket[] = ['running', 'queued', 'failed', 'done', 'harvest'];
export interface RenderTheme { fg: (name: string, s: string) => string }
const identityTheme: RenderTheme = { fg: (_name, s) => s };
export interface ViewOptions {
  settings?: Settings; initialTab?: Tab; initialPeer?: string;
  cycle?: (delta: number) => void; controls?: () => boolean;
  steer?: (peer: string, message: string) => Promise<void>; cancel?: () => Promise<void>;
}
/** Navigation/render state captured so offline tooling can render 1:1 authentic frames. */
export interface RenderState {
  tab?: Tab; peer?: number; offset?: number; inspector?: boolean; lane?: boolean;
  filter?: Filter; search?: string; searchMode?: boolean; follow?: boolean;
  grouped?: boolean; sort?: PeerSort; collapsed?: boolean;
  board?: BoardOverview; report?: string; conversation?: string[]; laneText?: string;
  active?: boolean; cycle?: boolean; terminalRows?: number;
}
/** Compact token formatting: 1.52M / 70.3k / 912. */
export function fmtK(n: number | undefined): string {
  const v = typeof n === 'number' && Number.isFinite(n) ? Math.max(0, n) : 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(Math.round(v));
}
export function progressBar(done: number, total: number, cells = 6): string {
  const filled = total > 0 ? Math.min(cells, Math.max(0, Math.round(done / total * cells))) : 0;
  return `[${'█'.repeat(filled)}${'░'.repeat(cells - filled)}]`;
}
function fileTail(file: string, limit = 131072): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, 'r'); const size = fstatSync(fd).size, start = Math.max(0, size - limit);
    const buf = Buffer.alloc(size - start); const n = readSync(fd, buf, 0, buf.length, start);
    const text = buf.subarray(0, n).toString('utf8');
    return start ? '[Earlier content omitted]\n' + text.slice(text.indexOf('\n') + 1) : text;
  } catch { return ''; }
  finally { if (fd !== undefined) closeSync(fd); }
}
function stateGlyph(state: string): string {
  if (state === 'running') return '●';
  if (state === 'done') return '✓';
  if (['failed', 'blocked', 'aborted'].includes(state)) return '✕';
  if (state === 'queued') return '○';
  return '·';
}
function stateColor(state: string): string {
  if (state === 'running') return 'success';
  if (state === 'done') return 'accent';
  if (['failed', 'blocked', 'aborted'].includes(state)) return 'error';
  if (state === 'queued') return 'muted';
  return 'warning';
}
function peerBucket(p: { name: string; state: string }): Bucket {
  if (['harvest', 'reduce'].includes(p.name)) return 'harvest';
  if (p.state === 'running') return 'running';
  if (p.state === 'queued') return 'queued';
  if (['failed', 'blocked', 'aborted'].includes(p.state)) return 'failed';
  return 'done';
}
/** Active claim plus last completed slice per peer, derived from board events. */
export function peerSlices(b: BoardOverview): Map<string, { active?: string; done?: string }> {
  const m = new Map<string, { active?: string; done?: string }>();
  for (const c of b.claims) {
    const cur = m.get(c.agent) ?? {};
    if (c.slice) cur.active = oneLine(c.slice);
    m.set(c.agent, cur);
  }
  for (const e of b.events) {
    if (typeof e.agent !== 'string') continue;
    const cur = m.get(e.agent) ?? {};
    if (e.kind === 'done') {
      const s = Array.isArray(e.slices) ? e.slices.join(', ') : e.slice;
      if (typeof s === 'string' && s.trim()) cur.done = oneLine(s);
    } else if (e.kind === 'claim' && typeof e.slice === 'string' && e.slice.trim() && !cur.active) cur.active = oneLine(e.slice);
    m.set(e.agent, cur);
  }
  return m;
}
/** Grouped/sorted/filtered peer entries; `index` is the position in `r.peers`. */
export function peerOrder(r: DisplayRun, b: BoardOverview, opts: { grouped?: boolean; sort?: PeerSort; search?: string } = {}): { peer: DisplayRun['peers'][number]; index: number }[] {
  const grouped = opts.grouped ?? true, sort = opts.sort ?? 'state';
  const slices = peerSlices(b), q = (opts.search ?? '').toLowerCase();
  return r.peers.map((peer, index) => ({ peer, index })).filter(({ peer }) => {
    if (!q) return true;
    const s = slices.get(peer.name) ?? {}, ch = peerCachePct(peer);
    return `${peer.name} ${peer.state} ${fmtK(peer.tokens)} ${ch === undefined ? '' : `CH ${ch}%`} ${s.active ?? ''} ${s.done ?? ''}`.toLowerCase().includes(q);
  }).sort((a, z) => {
    if (grouped) {
      const bk = BUCKETS.indexOf(peerBucket(a.peer)) - BUCKETS.indexOf(peerBucket(z.peer));
      if (bk) return bk;
    }
    if (sort === 'tokens') return (z.peer.tokens || 0) - (a.peer.tokens || 0) || a.index - z.index;
    if (sort === 'activity') return (z.peer.lastActivity || 0) - (a.peer.lastActivity || 0) || a.index - z.index;
    return a.index - z.index;
  });
}
function eventBadge(e: any): string {
  if (e.kind === 'steer' || e.thread === 'steer') return '[STEER]';
  if (e.kind === 'goal') return '[GOAL]';
  if (e.kind === 'claim') return '[CLAIM]';
  if (e.kind === 'release') return '[REL]';
  if (e.kind === 'done') return '[DONE]';
  if (e.kind === 'blocked') return '[BLCK]';
  if (e.thread === 'findings') return '[FIND]';
  return '[POST]';
}
function badgeColor(badge: string): string {
  if (badge === '[FIND]' || badge === '[GOAL]') return 'accent';
  if (badge === '[CLAIM]' || badge === '[REL]' || badge === '[POST]') return 'muted';
  if (badge === '[DONE]') return 'success';
  if (badge === '[STEER]') return 'warning';
  return 'error';
}
const preview = (s: unknown, max = 200) => {
  const t = oneLine(s);
  return t.length > max ? t.slice(0, max) + '…' : t;
};
function transcriptBody(r: DisplayRun, selected: number): string[] {
  const p = r.peers[selected]; if (!p) return ['No peer selected.'];
  const lines: string[] = [...(p.error ? [clean(p.error)] : [])];
  let source = '';
  try { if (p.transcript && realpathSync(p.transcript).startsWith(realpathSync(r.dir) + sep)) source = fileTail(p.transcript); } catch { /* absent */ }
  if (source.startsWith('[Earlier content omitted]')) lines.push('[Earlier transcript omitted; full history is in the file above.]');
  for (const row of source.split('\n')) {
    try {
      const entry = JSON.parse(row), m = entry.message;
      if (!m || typeof m.role !== 'string') continue;
      lines.push(oneLine(`── ${m.role}${m.toolName ? ' · ' + m.toolName : ''} ──`));
      if (typeof m.content === 'string') lines.push(clean(m.content));
      else for (const c of m.content ?? []) {
        if (c.type === 'text') lines.push(clean(c.text));
        else if (c.type === 'toolCall') {
          const args = JSON.stringify(c.arguments ?? {});
          lines.push(clean(`${c.name}: ${args.slice(0, 2000)}${args.length > 2000 ? '… [truncated]' : ''}`));
        }
      }
    } catch { /* partial JSONL */ }
  }
  if (!source) lines.push(clean(p.text || 'No text recorded yet.'));
  else if (p.state === 'running' && p.text) lines.push('── latest live text ──', clean(p.text));
  return lines;
}
export function peerInspectorLines(r: DisplayRun, selected: number, b?: BoardOverview, theme: RenderTheme = identityTheme, active = false): string[] {
  const p = r.peers[selected]; if (!p) return ['No peer selected.'];
  const ch = peerCachePct(p), slices = peerSlices(b ?? boardOverview(r.dir)).get(p.name) ?? {}, slice = slices.active ?? slices.done;
  const lane = p.artifact ?? join(r.dir, 'lanes', `${p.name}.md`);
  return [
    theme.fg('accent', `${oneLine(p.name)} · ${oneLine(p.state)}${slice ? ` · ${slice}` : ''}`),
    theme.fg('muted', `${fmtK(p.tokens)} tok · $${(p.cost || 0).toFixed(4)}${ch === undefined ? '' : ` · CH ${ch}%`} · ${p.turns} turns · ${p.toolCalls} tools`),
    `Artifact: ${oneLine(lane)}`,
    `Transcript: ${oneLine(p.transcript ?? '(not available for this board)')}`,
    theme.fg('muted', `l lane · s steer${active && p.state === 'running' ? ' (active)' : ''} · ↑↓ PgUp/PgDn scroll · Esc back`),
    '',
    ...transcriptBody(r, selected),
  ];
}
export function frame(lines: string[], width: number, paint = (s: string) => s): string[] {
  if (width < 4) return lines.map(l => truncateToWidth(l, Math.max(0, width)));
  const inner = width - 4;
  return [paint('╭' + '─'.repeat(width - 2) + '╮'),
    ...lines.map(l => { const text = truncateToWidth(l, inner); return paint('│ ') + text + ' '.repeat(Math.max(0, inner - visibleWidth(text))) + paint(' │'); }),
    paint('╰' + '─'.repeat(width - 2) + '╯')];
}
export function toolkitLines(r: DisplayRun): string[] {
  const t = r.toolkit, sb = r.sandbox;
  const out: string[] = [];
  if (!t) out.push('Toolkit: not recorded (run from before toolkits)');
  else if (t.mode === 'grants') {
    out.push(`Toolkit: grants · ${t.grants.map(g => GRANTABLE[g]?.label ?? g).join(', ') || 'none'}`);
    if (t.effects.length) out.push(`Effects: ${t.effects.join(', ')}`);
  } else if (t.mode === 'inherit') {
    out.push(`Toolkit: inherit · ${t.toolNames.length} inherited tools`);
    out.push('Inherited extension effects are undeclared.');
  } else out.push('Toolkit: minimal · read/grep/find/ls only (no shell/network/writes)');
  if (!sb) out.push('Sandbox: not recorded');
  else if (!sb.available && sb.warning) out.push(`Sandbox: ${oneLine(sb.warning)}`);
  else {
    out.push(`Sandbox: ${oneLine(sb.requested)} · available${sb.available && sb.scope ? ` · ${oneLine(sb.scope)}` : ''}`);
    if (sb.warning) out.push(`Sandbox: ${oneLine(sb.warning)}`); // e.g. nested-userns lockdown unavailable
  }
  return out;
}
export function overviewLines(r: DisplayRun, b: BoardOverview): string[] {
  const first = b.events.find(e => e.kind === 'claim' && typeof e.ts === 'number');
  // A legacy board carries no run.json: its roster is what the board events record
  // (the original Math.max(peers, b.roster) fallback that used to live inline here).
  const c = peerCounts(r.peers, r.phase === 'legacy board' ? b.roster : 0);
  // INCOMPLETE only after a terminal run - a live run with queued/running peers must not look failed.
  const terminal = r.phase === 'settled' || r.phase === 'legacy board';
  const incomplete = terminal && c.unfinished + c.failed + c.aborted + c.blocked > 0;
  return [
    `Status: ${oneLine(r.phase)} / ${oneLine(r.state)}${incomplete ? ' · INCOMPLETE' : ''}`,
    ...deadlineOverrunLines(r),
    `Peers: ${c.done}/${c.total} done · ${c.aborted} aborted · ${c.failed} failed · ${c.blocked} blocked · ${c.unfinished} unfinished`,
    `${b.findings} findings · ${b.collisions} collisions · ${b.claims.length} held claims`,
    ...(first && Number.isFinite(first.ts) ? [`First claim: ${Math.max(0, Math.round((first.ts * 1000 - r.started) / 1000))}s`] : []),
    `Model: ${oneLine(r.model || 'not recorded')} · goal verified: ${r.metGoal === undefined ? 'unknown / pending' : r.metGoal ? 'yes' : 'no'}`,
    ...toolkitLines(r),
    r.phase === 'legacy board' ? 'Usage: not recorded for this board.' : `Tokens: ${r.peers.reduce((n, p) => n + (p.tokens || 0), 0)} · recorded cost: $${r.peers.reduce((n, p) => n + (p.cost || 0), 0).toFixed(4)}`,
    ...(r.error ? ['', oneLine(r.error)] : []), '',
    `Goal: ${oneLine(r.goal || b.goal || '(not seeded yet)')}`,
    ...(r.done ? [`Done when: ${oneLine(r.done)}`] : []), '', 'Held claims',
    ...(b.claims.length ? b.claims.map(c => `  ${oneLine(c.agent)} → ${oneLine(c.slice)}`) : ['  None']),
    '', `Artifacts: ${oneLine(r.dir)}`, ...(r.report ? [`Report: ${oneLine(r.report)}`] : []),
  ];
}
function boardLines(b: BoardOverview, state: RenderState, th: RenderTheme): string[] {
  const filter = state.filter ?? 'all', search = state.search ?? '', collapsed = state.collapsed ?? false;
  const q = search.toLowerCase();
  const ev = b.events.filter(e => (filter === 'all' || e.thread === filter || (filter === 'claims' && ['claim', 'release'].includes(e.kind)))
    && (!q || `${e.agent ?? ''} ${e.thread ?? ''} ${e.kind ?? ''} ${e.text ?? ''} ${e.reason ?? ''} ${e.slice ?? ''}`.toLowerCase().includes(q)));
  const chatter = ev.filter(e => e.kind === 'claim' || e.kind === 'release');
  const shown = collapsed ? ev.filter(e => e.kind !== 'claim' && e.kind !== 'release') : ev;
  const lines = [`${filter}${search ? ` · /${search}` : ''} · last ${Math.min(200, shown.length)} of ${shown.length} events · f filter · / search · c ${collapsed ? 'expand' : 'collapse'}`];
  if (collapsed && chatter.length) lines.push(th.fg('muted', `[…] ${chatter.length} claim/release events collapsed · c expand`));
  for (const e of shown.slice(-200)) {
    const badge = eventBadge(e);
    const thread = e.thread && e.thread !== 'main' ? `${oneLine(e.thread)} · ` : '';
    lines.push(`${th.fg(badgeColor(badge), pad(badge, 7))} ${pad(oneLine(e.agent ?? 'system'), 11)} ${thread}${preview(e.text ?? e.reason ?? e.slice ?? e.kind)}`);
  }
  return lines;
}
function peersLines(r: DisplayRun, b: BoardOverview, inner: number, state: RenderState, th: RenderTheme): { lines: string[]; selectedRow: number } {
  if (!r.peers.length) return { lines: ['No peers have started.'], selectedRow: 0 };
  const grouped = state.grouped ?? true;
  const selected = Math.max(0, Math.min(state.peer ?? 0, r.peers.length - 1));
  const slices = peerSlices(b);
  const entries = peerOrder(r, b, { grouped, sort: state.sort, search: state.search });
  const cols = inner >= 80 ? 2 : 1, gap = cols === 2 ? 1 : 0;
  const cell = Math.max(8, Math.floor((inner - gap * (cols - 1)) / cols));
  const sections: { title?: string; entries: typeof entries }[] = [];
  if (grouped) {
    for (const bucket of BUCKETS) {
      const sub = entries.filter(({ peer }) => peerBucket(peer) === bucket);
      if (sub.length) sections.push({ title: `${bucket} (${sub.length})`, entries: sub });
    }
  } else sections.push({ entries });
  const lines: string[] = [];
  let selectedRow = 0;
  for (const sec of sections) {
    if (sec.title) lines.push(th.fg('accent', sec.title));
    for (let i = 0; i < sec.entries.length; i += cols) {
      const row = sec.entries.slice(i, i + cols);
      const cells = row.map(({ peer, index }) => {
        const ch = peerCachePct(peer), s = slices.get(peer.name) ?? {}, slice = s.active ?? s.done ?? '';
        const rest = ` ${pad(oneLine(peer.name), 13)} ${pad(oneLine(peer.state), 9)} ${pad(fmtK(peer.tokens), 6)} tok${ch === undefined ? '' : ` CH ${ch}%`}${slice ? ` · ${slice}` : ''}`;
        const head = `${index === selected ? '›' : ' '}${th.fg(stateColor(peer.state), stateGlyph(peer.state))}`;
        const text = head + (index === selected ? th.fg('accent', rest) : rest);
        const t = truncateToWidth(text, cell);
        return t + ' '.repeat(Math.max(0, cell - visibleWidth(t)));
      });
      if (row.some(({ index }) => index === selected)) selectedRow = lines.length;
      lines.push(cells.join(' '.repeat(gap)));
    }
  }
  return { lines, selectedRow };
}
/** Pure frame renderer: the TUI widget and offline screenshot tooling share this exact path. */
export function renderRunLines(r: DisplayRun, state: RenderState, width: number, theme: RenderTheme = identityTheme): string[] {
  if (width < 6) return [];
  const th = theme, totalRows = state.terminalRows ?? 30;
  if (totalRows < 10) return frame(['Swarm · enlarge terminal', 'Esc back'], width, s => th.fg('borderAccent', s));
  const tab = state.tab ?? 'Overview', inspector = state.inspector ?? false, lane = state.lane ?? false;
  const b = state.board ?? boardOverview(r.dir), inner = Math.max(1, width - 4);
  const peer = Math.max(0, Math.min(state.peer ?? 0, r.peers.length - 1));
  const active = state.active ?? false;
  let lines: string[], selectedRow = 0;
  if (inspector && lane) {
    const p = r.peers[peer], file = join(r.dir, 'lanes', `${p.name}.md`);
    lines = [th.fg('accent', `Lane · ${oneLine(p.name)} · ${oneLine(file)}`), '',
      ...clean((state.laneText ?? fileTail(file)) || '(no lane file yet)').split('\n')];
  } else if (inspector) {
    lines = state.conversation ?? peerInspectorLines(r, peer, b, th, active);
  } else if (tab === 'Overview') lines = overviewLines(r, b);
  else if (tab === 'Board') lines = boardLines(b, state, th);
  else if (tab === 'Report') lines = state.report ? clean(state.report).split('\n') : ['No report yet.', 'The independent harvest writes REPORT.md after peer work.', `Artifacts remain at ${r.dir}`];
  else { const res = peersLines(r, b, inner, state, th); lines = res.lines; selectedRow = res.selectedRow; }
  const rows = (tab === 'Board' || (tab === 'Peers' && !inspector))
    ? lines.map(l => truncateToWidth(l, inner)) : lines.flatMap(l => wrapTextWithAnsi(l, inner));
  const height = Math.max(1, totalRows - 8); // 2 fewer chrome rows than the old 9-line frame
  let offset = state.offset ?? 0;
  if (tab === 'Peers' && !inspector) offset = Math.max(0, Math.min(selectedRow - Math.floor(height / 2), rows.length - height));
  if (state.follow && (tab !== 'Peers' || inspector)) offset = Math.max(0, rows.length - height);
  offset = Math.max(0, Math.min(offset, Math.max(0, rows.length - height)));
  const counts = peerCounts(r.peers, r.phase === 'legacy board' ? b.roster : 0);
  const tokens = r.peers.reduce((n, p) => n + (p.tokens || 0), 0), ch = runCachePct(r.peers);
  const slicesDone = completedSlices(b.events).size;
  const metrics = `${progressBar(counts.done, counts.total)} ${counts.done}/${counts.total} done · ${b.findings} findings · ${b.collisions} collisions · ${b.claims.length} claims · ${slicesDone} slices · ${fmtK(tokens)} tok · CH ${ch === undefined ? '—' : `${ch}%`}`;
  const claimsStrip = tab === 'Board' && !inspector
    ? th.fg('muted', truncateToWidth(`Claims: ${b.claims.length} held · ${slicesDone} done${b.claims.length ? ` · ${b.claims.map(c => `${oneLine(c.agent)} → ${oneLine(c.slice)}`).join(' · ')}` : ''}`, inner))
    : undefined;
  const hints = inspector ? (lane ? 'l transcript · Esc back' : 'l lane · s steer · Esc back')
    : tab === 'Peers' ? '↑↓ select · Enter inspect · g group · t sort · / search'
    : tab === 'Board' ? '↑↓ PgUp/PgDn scroll · f filter · / search · c collapse'
    : '↑↓ PgUp/PgDn scroll';
  const status = `${offset + 1}–${Math.min(rows.length, offset + height)} / ${rows.length}`
    + (tab === 'Board' && !inspector ? ` · f ${state.filter ?? 'all'} · / search${state.searchMode ? ' (typing)' : ''} · c ${state.collapsed ? 'expand' : 'collapse'}` : '')
    + (tab === 'Peers' && !inspector ? ` · ${state.grouped === false ? 'flat' : 'grouped'} · sort:${state.sort ?? 'state'}${state.search ? ` · /${state.search}` : ''}${state.searchMode ? ' (typing)' : ''}` : '')
    + (state.follow && (tab !== 'Peers' || inspector) ? ' · following' : '')
    + (state.cycle ? ' · n/p run' : '')
    + (active ? (tab === 'Peers' && r.peers[peer]?.state === 'running' ? ' · s steer' : '') + ' · x cancel' : ' · read-only')
    + ` · ${hints} · Tab section · Esc back`;
  return frame([
    th.fg('accent', `Swarm · ${oneLine(r.id)} · ${oneLine(r.phase)}/${oneLine(r.state)}`),
    th.fg('muted', metrics),
    inner < 48 ? th.fg('accent', `${TABS.indexOf(tab) + 1}/4 [${tab}] · Tab →`)
      : TABS.map(t => t === tab ? th.fg('accent', `[${t}]`) : th.fg('muted', ` ${t} `)).join(' '),
    th.fg('border', '─'.repeat(inner)),
    ...(claimsStrip ? [claimsStrip] : []),
    ...Array.from({ length: height }, (_, i) => rows[offset + i] ?? ''),
    th.fg('muted', truncateToWidth(status, inner)),
  ], width, s => th.fg('borderAccent', s));
}
export async function showRun(ctx: ExtensionContext, get: () => DisplayRun, opts: ViewOptions = {}) {
  // Headless (Pi -p, Pi Roam workers): ctx.ui.* must never be touched. Throw the
  // plain-text summary instead so the host can surface it without a UI.
  if (!ctx.hasUI) throw new Error(overviewLines(get(), boardOverview(get().dir)).join('\n'));
  if (ctx.mode !== 'tui') { ctx.ui.notify(overviewLines(get(), boardOverview(get().dir)).join('\n'), 'info'); return; }
  let tab: Tab = opts.initialTab ?? 'Overview', peer = Math.max(0, get().peers.findIndex(p => p.name === opts.initialPeer));
  if (opts.initialPeer && !get().peers.some(p => p.name === opts.initialPeer)) throw new Error('Unknown peer: ' + opts.initialPeer);
  let offset = 0, inspector = false, lane = false, filter: Filter = 'all', follow = tab === 'Board', search = '', searchMode = false;
  let grouped = true, sort: PeerSort = 'state', collapsed = false;
  let conversation: string[] | undefined, laneText = '';
  while (true) {
    let timer: ReturnType<typeof setInterval> | undefined;
    let action: string | undefined;
    try {
      action = await ctx.ui.custom<string | undefined>((tui, theme, _keys, done) => {
        let b: BoardOverview = boardOverview(get().dir), report = '';
        const laneFor = (r: DisplayRun, idx: number) => join(r.dir, 'lanes', `${r.peers[idx].name}.md`);
        const refresh = () => {
          try {
            const r = get(); b = boardOverview(r.dir); report = fileTail(join(r.dir, 'REPORT.md'));
            const sel = Math.max(0, Math.min(peer, r.peers.length - 1));
            if (inspector) {
              conversation = peerInspectorLines(r, sel, b, theme, opts.controls?.() === true);
              if (lane && r.peers[sel]) laneText = fileTail(laneFor(r, sel));
            }
          } catch { /* board may disappear during refresh; keep last snapshot */ }
          tui.requestRender();
        };
        const dispose = () => { if (timer) { clearInterval(timer); timer = undefined; } };
        refresh(); timer = setInterval(refresh, opts.settings?.refreshMs ?? 2000);
        return {
          dispose, invalidate() {},
          handleInput(key: string) {
            const r = get();
            if (searchMode) {
              if (matchesKey(key, 'escape')) { search = ''; searchMode = false; } // Esc clears the query
              else if (matchesKey(key, 'enter')) searchMode = false; // Enter keeps the filter active
              else if (matchesKey(key, 'backspace')) search = search.slice(0, -1);
              else if (key.length === 1) search += key;
              offset = 0; follow = true; refresh(); return;
            }
            if (key === 'q' || matchesKey(key, 'escape') || matchesKey(key, 'ctrl+c')) {
              if (inspector && lane) { lane = false; offset = 0; refresh(); }
              else if (inspector) { inspector = false; offset = 0; refresh(); }
              else { dispose(); done(undefined); } return;
            }
            if (matchesKey(key, 'tab') || matchesKey(key, 'shift+tab')) {
              tab = TABS[(TABS.indexOf(tab) + (matchesKey(key, 'tab') ? 1 : TABS.length - 1)) % TABS.length];
              inspector = false; lane = false; offset = 0; follow = tab === 'Board';
            } else if (key === 'n' || key === 'p') { opts.cycle?.(key === 'n' ? 1 : -1); offset = peer = 0; inspector = false; lane = false; follow = tab === 'Board'; }
            else if (key === 'l' && tab === 'Peers' && inspector && r.peers[peer]) {
              lane = !lane; offset = 0; follow = true;
            }
            else if ((matchesKey(key, 'enter') || key === 'c') && tab === 'Peers' && !inspector) { inspector = true; offset = 0; follow = true; }
            else if (key === 'c' && tab === 'Board' && !inspector) { collapsed = !collapsed; offset = 0; follow = true; }
            else if (key === 'g' && tab === 'Peers' && !inspector) { grouped = !grouped; offset = 0; }
            else if (key === 't' && tab === 'Peers' && !inspector) { sort = PEER_SORTS[(PEER_SORTS.indexOf(sort) + 1) % PEER_SORTS.length]; offset = 0; }
            else if ((key === 's' || (inspector && !lane && matchesKey(key, 'enter'))) && tab === 'Peers' && opts.controls?.() && r.peers[peer]?.state === 'running') { dispose(); done('steer'); return; }
            else if (key === 'x' && opts.controls?.()) { dispose(); done('cancel'); return; }
            else if (key === 'f' && tab === 'Board') { filter = (['all', 'findings', 'claims'] as const)[(['all', 'findings', 'claims'].indexOf(filter) + 1) % 3]; offset = 0; follow = true; }
            else if (key === '/' && (tab === 'Board' || (tab === 'Peers' && !inspector))) { searchMode = true; offset = 0; follow = true; }
            else if (matchesKey(key, 'up') || matchesKey(key, 'down')) {
              const delta = matchesKey(key, 'down') ? 1 : -1;
              if (tab === 'Peers' && !inspector) peer = Math.max(0, Math.min(r.peers.length - 1, peer + delta));
              else { offset = Math.max(0, offset + delta); follow = false; }
            } else if (matchesKey(key, 'pageDown')) { offset += 10; follow = false; }
            else if (matchesKey(key, 'pageUp')) { offset = Math.max(0, offset - 10); follow = false; }
            else if (matchesKey(key, 'home')) { offset = 0; follow = false; }
            else if (matchesKey(key, 'end')) follow = true;
            refresh();
          },
          render(width: number) {
            return renderRunLines(get(), {
              tab, peer, offset, inspector, lane, filter, search, searchMode, follow,
              grouped, sort, collapsed, board: b, report, conversation, laneText,
              active: opts.controls?.() === true, cycle: !!opts.cycle,
              terminalRows: tui.terminal.rows ?? 30,
            }, width, theme);
          },
        };
      }, { overlay: true, overlayOptions: { width: '95%', maxHeight: '95%' } });
    } finally { if (timer) clearInterval(timer); }
    if (!action) return;
    try {
      if (action === 'steer' && opts.controls?.()) {
        const p = get().peers[peer];
        const message = await ctx.ui.input(`Steer ${p.name}`);
        if (message?.trim() && opts.controls?.()) await opts.steer?.(p.name, message);
      } else if (action === 'cancel' && opts.controls?.() && await ctx.ui.confirm('Cancel this swarm?', 'Stops this run only. Artifacts survive; applied changes are not rolled back.') && opts.controls?.()) await opts.cancel?.();
    } catch (e: any) { ctx.ui.notify(String(e.message || e), 'error'); }
  }
}
