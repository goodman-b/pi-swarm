import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { Board, events, parseBoardEvents, readClaimsDir, releaseAgentClaims, sliceKey, withFileLock } from '../board.ts';

let checks = 0;
const ok = (v: unknown, msg: string) => { assert.ok(v, msg); checks++; };
const root = mkdtempSync(join(tmpdir(), 'board-ts-'));
const board = (run: string) => new Board(root, run);
const raw = (run: string) => readFileSync(join(root, run, 'board.jsonl'), 'utf8');
const rejects = async (p: Promise<unknown>, msg: string) => { await assert.rejects(p, undefined, msg); checks++; };

// goal set/get + post + done/blocked
{
  const b = board('basic');
  ok((await b.call('system', ['goal', '--set', 'GOAL\nDo X'])) === 'goal set', 'goal set');
  ok((await b.call('system', ['goal'])).includes('Do X'), 'goal get round-trips');
  ok((await b.call('peer-1', ['post', 'main', '--', 'hello $(whoami) `id`'])).includes('posted'), 'post returns posted');
  ok(raw('basic').includes('$(whoami)'), 'post preserves shell metacharacters verbatim');
  ok((await b.call('peer-1', ['done', '--artifact', '/x/a.md', '--', 'finished'])).includes('DONE'), 'done');
  ok((await b.call('peer-1', ['blocked', '--', 'stuck'])).includes('BLOCKED'), 'blocked');
  const evs = events(join(root, 'basic'));
  ok(evs.length === 4 && evs[0].kind === 'goal' && evs[3].kind === 'blocked', 'events in order');
  ok((await b.call('peer-1', ['budget'])).includes('events:    4'), 'budget counts events');
  ok((await b.call('peer-1', ['team'])).includes('peer-1'), 'team lists peer');
  ok((await b.call('peer-1', ['log', '--tail', '1'])).includes('BLOCKED'), 'log tail');
  ok((await b.call('peer-1', ['log', '--tail', '0'])) === '', 'log --tail 0 empty');
}

// empty / omitted --me and empty post
await rejects(board('basic').call('', ['post', 'main', '--', 'x']), 'empty --me rejected');
await rejects(board('basic').call('a', ['post', 'main', '--', '   ']), 'empty post rejected');
ok((await board('basic').call('a', ['claim', '--', 's'])).startsWith('claimed:'), 'claim recorded');

// read-only verbs never materialise a run
{
  const b = board('ghost-run');
  ok((await b.call('x', ['claims'])) === 'no active claims', 'claims on missing run');
  ok((await b.call('x', ['team'])) === 'no agents yet', 'team on missing run');
  ok((await b.call('x', ['goal'])) === 'no goal set', 'goal on missing run');
  ok((await b.call('x', ['log'])) === '', 'log on missing run empty');
  await rejects(b.call('x', ['inbox']), 'inbox on missing run throws');
  ok(!existsSync(join(root, 'ghost-run')), 'read verbs did not materialise run dir');
}

// path containment: '..a' distinct from 'a', traversal stays inside root
{
  await board('a').call('w', ['post', 'main', '--', 'one-a']);
  await board('..a').call('w', ['post', 'main', '--', 'two-dot-a']);
  ok(events(board('a').dir).some(e => e.text === 'one-a') && !events(board('a').dir).some(e => e.text === 'two-dot-a'), "'a' board separate");
  ok(events(board('..a').dir).some(e => e.text === 'two-dot-a'), "'..a' board separate");
  const esc = board('../../escape-xyz');
  ok(esc.dir.startsWith(root + sep), 'traversal run id stays inside root');
  await esc.call('w', ['post', 'main', '--', 'inside']);
  ok(!existsSync(join(root, '..', 'escape-xyz')), 'no file escaped root');
}

// concurrent posts: no interleaving, ts order == disk order
{
  const b = board('conc');
  await Promise.all(Array.from({ length: 30 }, (_, i) => b.call(`w${i}`, ['post', 'main', '--', `m${i}`])));
  const evs = events(join(root, 'conc'));
  ok(evs.length === 30 && new Set(evs.map(e => e.text)).size === 30, '30 concurrent posts all intact');
  ok(evs.every((e, i) => i === 0 || e.ts >= evs[i - 1].ts), 'disk order == ts order');
}

// torn tail + malformed / non-finite lines
{
  const b = board('torn');
  await b.call('a', ['post', 'main', '--', 'first']);
  const p = join(root, 'torn', 'board.jsonl');
  writeFileSync(p, readFileSync(p, 'utf8') + '{"kind":"post","agent":"ghost","text":"TORN\n' + '{"kind":"post","agent":"x","ts":1e999,"text":"poison"}\nnull\n{"kind":5}\n', 'utf8');
  await b.call('b', ['post', 'main', '--', 'second']);
  const evs = events(join(root, 'torn'));
  ok(evs.some(e => e.text === 'second') && !evs.some(e => e.text === 'TORN'), 'torn tail loses only itself');
  ok(evs.some(e => e.text === 'poison' && e.ts === 0), 'non-finite ts coerced to 0');
  ok((await b.call('b', ['team'])).length > 0 && (await b.call('b', ['budget'])).includes('events:'), 'team/budget survive non-finite ts');
  ok(parseBoardEvents(join(root, 'nonexistent', 'board.jsonl')).length === 0, 'parseBoardEvents missing file -> []');
}

// claims: collisions, punctuation, owner rules, modes
{
  const b = board('claims');
  ok((await b.call('w1', ['claim', '--', 'auth-layer'])).startsWith('claimed:'), 'claim succeeds');
  ok((await b.call('w2', ['claim', '--', 'auth-layer'])).startsWith('DENIED'), 'exact duplicate denied');
  ok((await b.call('w2', ['claim', '--', 'Auth-Layer'])).startsWith('DENIED'), 'case variant denied');
  ok((await b.call('w2', ['claim', '--', 'a b'])).startsWith('claimed:'), "'a b' claimed");
  ok((await b.call('w2', ['claim', '--', 'a_b'])).startsWith('claimed:'), "'a_b' distinct from 'a b'");
  ok((await b.call('w2', ['claim', '--', 'a/b'])).startsWith('claimed:'), "'a/b' distinct");
  ok((await b.call('w1', ['claim', '--', 'auth-layer'])).startsWith('already yours'), 'owner re-claim idempotent');
  ok((await b.call('w1', ['claim', '--note', 'note text is not the slice', '--', 'note-before-slice'])).startsWith('claimed: note-before-slice'), '--note before slice: slice is the positional, not the note text');
  ok(readClaimsDir(join(root, 'claims')).some(r => r.slice === 'note-before-slice'), '--note-before-slice claim recorded under its slice');
  ok((await b.call('w1', ['release', '--', 'note-before-slice'])).startsWith('released:'), '--note claim releases cleanly');
  ok((await b.call('w2', ['release', '--', 'auth-layer'])).startsWith('not yours'), 'non-owner release refused');
  const before = events(join(root, 'claims')).filter(e => e.kind === 'release').length;
  ok((await b.call('w2', ['release', '--', 'never-held'])).startsWith('not held'), 'never-held release refused');
  ok(events(join(root, 'claims')).filter(e => e.kind === 'release').length === before, 'no phantom release logged');
  ok((await b.call('w1', ['release', '--', 'auth-layer'])).startsWith('released:'), 'owner release');
  const files = readdirSync(join(root, 'claims', 'claims'));
  ok(files.length > 0 && files.every(f => (statSync(join(root, 'claims', 'claims', f)).mode & 0o777) === 0o600), 'claim files are 0600');
  const rows = readClaimsDir(join(root, 'claims'));
  ok(rows.length === 3 && rows.every(r => typeof r.slice === 'string' && typeof r.agent === 'string'), 'readClaimsDir returns live claims');
  ok((await b.call('x', ['claims'])).includes('active claims'), 'claims verb lists');
  ok(sliceKey('Auth-Layer') === sliceKey('auth-layer') && sliceKey('a b') !== sliceKey('a_b'), 'sliceKey normalisation');
  // concurrent claim race: exactly one winner
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => b.call(`racer${i}`, ['claim', '--', 'race-slice'])));
  ok(results.filter(r => r.startsWith('claimed:')).length === 1, 'concurrent claim: one winner');
}

// inbox cursors: count-based, future ts safe, identities distinct
{
  const b = board('inbox');
  for (let i = 0; i < 5; i++) await b.call('w', ['post', 'main', '--', `msg${i}`]);
  ok((await b.call('reader', ['inbox'])).includes('5 new:'), 'first inbox delivers all');
  ok((await b.call('reader', ['inbox'])) === 'no new messages', 'second inbox empty');
  ok(readdirSync(join(root, 'inbox', 'inbox')).some(f => f.endsWith('.cursor')), 'cursor stored in inbox/<hash>.cursor');
  await b.call('w', ['post', 'main', '--', 'msg5']);
  ok((await b.call('..reader', ['inbox'])).includes('6 new:'), "'..reader' distinct cursor from 'reader'");
  ok((await b.call('reader', ['inbox'])).includes('msg5'), 'reader sees only new message');
  writeFileSync(join(root, 'inbox', 'board.jsonl'), readFileSync(join(root, 'inbox', 'board.jsonl'), 'utf8')
    + JSON.stringify({ kind: 'post', agent: 'z', thread: 'main', text: 'future', ts: Date.now() / 1000 + 99999 }) + '\n');
  await b.call('w', ['post', 'main', '--', 'after-future']);
  ok((await b.call('reader', ['inbox'])).includes('after-future'), 'future ts does not poison cursor');
}

// hostile rendering: ESC/NUL stripped, newline -> ¶, content preserved on disk
{
  const b = board('inj');
  await b.call('m\n  fake', ['post', 'main', '--', 'red\x1b[31mALERT\x00\na\nb']);
  const log = await b.call('m', ['log']);
  ok(!log.includes('\x1b') && !log.includes('\x00') && log.includes('¶'), 'ESC/NUL stripped, newline rendered as ¶');
  ok(events(join(root, 'inj'))[0].text.includes('\x1b'), 'raw text preserved in board.jsonl');
  ok((await b.call('m', ['team'])).split('\n').filter(l => l.includes('posts=')).length === 1, 'newline in name cannot forge team row');
}

// stale board.lock is reclaimed
{
  const b = board('stale');
  await b.call('a', ['post', 'main', '--', 'seed']);
  const lock = join(root, 'stale', 'board.lock');
  writeFileSync(lock, '99999\n');
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  ok((await b.call('b', ['post', 'main', '--', 'after-stale'])).includes('posted'), 'stale lock reclaimed');
}

// releaseAgentClaims
{
  const b = board('cleanup');
  await b.call('peer-1', ['claim', '--', 's1']);
  await b.call('peer-1', ['claim', '--', 's2']);
  await b.call('peer-2', ['claim', '--', 's3']);
  const released = await releaseAgentClaims(join(root, 'cleanup'), 'peer-1');
  ok(released.sort().join(',') === 's1,s2', 'releaseAgentClaims releases only owner claims');
  ok(readClaimsDir(join(root, 'cleanup')).length === 1, 'other agent claim survives');
  ok(events(join(root, 'cleanup')).filter(e => e.kind === 'release').length === 2, 'release events logged');
  ok((await releaseAgentClaims(join(root, 'cleanup'), 'peer-1')).length === 0, 'second releaseAgentClaims no-op');
  ok((await releaseAgentClaims(join(root, 'nope'), 'peer-1')).length === 0, 'missing dir -> []');
}

// round-trip with standalone python CLI: TS writes, python reads; python writes, TS reads
{
  const b = board('pyrt');
  await b.call('a', ['goal', '--set', 'PY GOAL']);
  await b.call('a', ['claim', '--', 'py-slice']);
  const py = (args: string[]) => execFileSync('python3', [join(process.cwd(), 'board', 'swarm-board'), '--root', root, '--run', 'pyrt', ...args], { encoding: 'utf8', env: { ...process.env } });
  ok(py(['log']).includes('PY GOAL') || py(['log']).includes('GOAL SET'), 'python reads TS goal event');
  ok(py(['claims']).includes('py-slice'), 'python reads TS claim file');
  py(['--me', 'pypeer', 'post', 'main', 'from python']);
  ok(events(join(root, 'pyrt')).some(e => e.text === 'from python'), 'TS reads python post');
  ok((await b.call('x', ['claims'])).includes('py-slice'), 'TS reads python-visible claims');
}

// inbox --all must not advance cursor; cmdClaim rejects empty slice
{
  const b = board('inbox-all');
  await b.call('w', ['post', 'main', '--', 'one']);
  ok((await b.call('reader', ['inbox', '--all'])).includes('1 new:'), 'inbox --all delivers');
  ok((await b.call('reader', ['inbox'])).includes('1 new:'), 'inbox --all did not advance cursor');
  ok((await b.call('reader', ['inbox'])) === 'no new messages', 'plain inbox advances cursor');
  await rejects(b.call('r', ['claim', '--', '   ']), 'empty/whitespace claim rejected');
  await rejects(b.call('r', ['claim', '--', '']), 'empty claim rejected');
}

// withFileLock inode guard: a reclaimed lock must survive the old holder's finally
{
  const lock = join(root, 'inode-guard.lock');
  const backup = join(root, 'inode-guard.lock.orig');
  const out = await withFileLock(lock, async () => {
    // Simulate a reclaimer: move our lock aside (its inode stays alive) and
    // create a fresh lock file, which therefore cannot reuse our inode.
    renameSync(lock, backup);
    writeFileSync(lock, 'reclaimed\n');
    return 'inside';
  });
  ok(out === 'inside' && existsSync(lock) && readFileSync(lock, 'utf8') === 'reclaimed\n', 'old holder does not unlink a reclaimed lock (inode check)');
  ok(existsSync(backup), 'original lock file preserved by the simulated reclaim');
  const plain = join(root, 'plain.lock');
  await withFileLock(plain, async () => {});
  ok(!existsSync(plain), 'normal lock is unlinked on release');
}

// completed-slice tracking: done records held slices, re-claims denied, --force re-audits
{
  const b = board('completed');
  ok((await b.call('w1', ['claim', '--', 'mod-a'])).startsWith('claimed:'), 'completed: initial claim');
  ok((await b.call('w1', ['done', '--', 'audited mod-a'])).includes('DONE'), 'completed: done recorded');
  const doneEv = events(join(root, 'completed')).find(e => e.kind === 'done');
  ok(Array.isArray(doneEv?.slices) && doneEv.slices.includes('mod-a'), 'done event records held slices');
  ok(readClaimsDir(join(root, 'completed')).length === 0, 'done releases the agent claim files');
  ok((await b.call('w2', ['claim', '--', 'mod-a'])).startsWith('DENIED: slice "mod-a" was already completed by w1'), 'completed slice claim denied without --force');
  ok((await b.call('w2', ['claim', '--force', '--', 'mod-a'])).startsWith('claimed:'), '--force re-audit of a completed slice allowed');
  const claimsOut = await b.call('x', ['claims']);
  ok(claimsOut.includes('Completed slices:') && claimsOut.includes('mod-a') && claimsOut.includes('active claims'), 'claims shows both active and completed slices');
  ok((await b.call('w1', ['done', '--', 'no claims held'])).includes('DONE') && !events(join(root, 'completed')).at(-1)?.slices, 'done with no held claims omits slices');
}

console.log(`board-ts: ${checks} checks passed`);