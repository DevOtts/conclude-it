// conclude-it 2.4.0+ ledger (do-it one-home CONTRACT section 8): `ledger convert` on an anonymised fixture shaped like
// a real ledger (INDEX table Date | Alias | Project | Session | Status | Tags | Summary, cards with
// session/alias/session_id/project/cwd/date/status/tags), plus ledger-card on a converted ledger, stub cards, the
// vault mirror, and the build-state legacy fallback. Authored by DevOtts (https://github.com/DevOtts).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCard } from '../../plugins/conclude-it/skills/conclude-it/scripts/ledger-card.mjs';
import { convert, frontmatterView } from '../../plugins/conclude-it/skills/conclude-it/scripts/ledger.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixture', 'history');
const SCRIPTS = path.resolve(HERE, '../../plugins/conclude-it/skills/conclude-it/scripts');
const LEDGER = path.join(SCRIPTS, 'ledger.mjs');
const CARD = path.join(SCRIPTS, 'ledger-card.mjs');
const tmp = [];
after(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });

// A clean env: no inherited DO_IT_* (DO_IT_PROJECT_DIR outranks --root/cwd) and no git overrides.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^DO_IT_|^GIT_/.test(k)));
const run = (file, args, cwd, env = {}) => { const r = spawnSync(process.execPath, [file, ...args], { cwd, encoding: 'utf8', env: { ...ENV, HOME: os.tmpdir(), ...env } }); return { code: r.status, out: r.stdout || '', err: r.stderr || '' }; };
const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...a], { cwd, encoding: 'utf8', env: ENV }); assert.equal(r.status, 0, r.stderr); return r.stdout; };

const CRLF_CARD = '\uFEFF' + ['---', 'session: fix-crlf', 'alias: beta', 'session_id: 00000000-0000-0000-0000-000000000007', 'project: sample-project', 'cwd: C:\\work\\sample', 'date: 2026-10-01', 'status: CONCLUDED', '# a YAML comment line', 'tags: [crlf]', '---', '```', '# not a heading (inside a fence)', '```', '# fix-crlf — Windows line endings', 'body', ''].join('\r\n');

// The fixture copied into a project: <project>/.agents/history (optionally a git repo with everything committed).
function mkProject({ gitRepo = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-')));
  tmp.push(root);
  const hist = path.join(root, '.agents', 'history');
  fs.cpSync(FIXTURE, hist, { recursive: true });
  fs.writeFileSync(path.join(hist, 'beta', '2026-10-01--fix-crlf.md'), CRLF_CARD);
  fs.writeFileSync(path.join(hist, 'gamma', ODD_NAME), '---\nsession: odd-name\nalias: gamma\ndate: 2026-09-26\nstatus: done\n---\nA card whose file name needs percent-encoding.\n');
  if (gitRepo) { git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'fixture'); }
  return { root, hist };
}
function snapshot(dir) {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== '.git') walk(p); } else { const st = fs.statSync(p); out[path.relative(dir, p)] = { bytes: fs.readFileSync(p).toString('base64'), mtime: st.mtimeMs }; } } };
  walk(dir); return out;
}
const read = (p) => fs.readFileSync(p, 'utf8');
const ROWS = 7;
const ODD_NAME = '2026-09-26--a+b (draft), é.md';
const ODD_LINK = 'gamma/2026-09-26--a%2Bb%20%28draft%29%2C%20%C3%A9.md';

test('LC-CONV-01 --dry-run writes nothing (no lock, no temp, no folder) and reports the plan', () => {
  const { root, hist } = mkProject();
  const before = snapshot(root);
  const r = run(LEDGER, ['convert', '--dry-run', '--root', root], os.tmpdir());
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(snapshot(root), before);
  assert.match(r.out, new RegExp(`^ledger: ${hist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
  assert.match(r.out, /INDEX rows 7; list rows 0; cards without a row 5; rows whose card is missing 1; duplicate rows merged 0/);
  assert.match(r.out, /INDEX\.md -> index\.md \(12 bullet\(s\)/);
  assert.match(r.out, /warning: gamma\/2026-09-28--odd-type\.md: type is "Playbook"/);
  assert.match(r.out, /warning: gamma\/2026-09-27--both\.md: has both a non-OKF status and x-conclude-it-outcome/);
  assert.match(r.out, /skipped \(not a card\): notes\/scratch\.md/);
  assert.doesNotMatch(r.out, /README|\.hidden/);
  // unknown flags fail before any work; --dry-run never swallows the next token
  assert.equal(run(LEDGER, ['convert', '--dry-run', '--bogus'], root).code, 2);
  assert.equal(run(LEDGER, ['convert', '--root'], root).code, 2);
  assert.deepEqual(snapshot(root), before);
});

test('LC-CONV-02 apply: cards backfilled byte-preserving, INDEX.md -> index.md (exact name) + log.md, no row dropped', () => {
  const { root, hist } = mkProject();
  const orig = snapshot(hist);
  const r = run(LEDGER, ['convert', '--root', root], os.tmpdir());
  assert.equal(r.code, 0, r.err);
  const names = fs.readdirSync(hist);
  assert.ok(names.includes('index.md') && names.includes('log.md'));
  assert.ok(!names.includes('INDEX.md'), 'INDEX.md renamed (exact-name check, case-insensitive disks included)');
  assert.ok(!names.some((n) => n.startsWith('.INDEX') || n.endsWith('.tmp') || n === '.ledger.lock'), names.join(','));

  // Every changed card: undo the inserted lines and the key rename -> the original bytes.
  for (const [rel, o] of Object.entries(orig)) {
    if (!rel.endsWith('.md') || rel === 'INDEX.md') continue;
    const before = Buffer.from(o.bytes, 'base64').toString('utf8').replace(/^\uFEFF/, ''); // the BOM is the one byte dropped
    const now = read(path.join(hist, rel));
    if (now === before) continue;
    let undone = now;
    const v = frontmatterView(now);
    if (!frontmatterView(before).fm && v.fm) undone = v.bom + v.lines.slice(v.end + 1).join('');
    else undone = now.replace(/^(\uFEFF?---\r?\n)type: Session Card\r?\n/, '$1').replace(/^(\uFEFF?---\r?\n)title: "[^\r\n]*"\r?\n/, '$1').replace(/^x-conclude-it-outcome(\s*):/m, before.match(/^status\s*:/m) && !now.match(/^status\s*:/m) ? 'status$1:' : 'x-conclude-it-outcome$1:');
    undone = undone.replace(/^(status\s*:\s*)"((?:[^"\\]|\\.)*)"(\r?)$/m, (_, k, q, cr) => `${k}${JSON.parse(`"${q}"`)}${cr}`);
    assert.equal(undone, before, `${rel} differs beyond the convert edits`);
  }
  // Specific shapes
  const ship = read(path.join(hist, 'alpha/2026-11-20--ship-widget.md'));
  assert.match(ship, /^---\ntype: Session Card\ntitle: "ship-widget"\nsession: ship-widget\n/);
  assert.match(ship, /^x-conclude-it-outcome: "shipped — 3 PRs merged #12 → abc1234"$/m, 'a value YAML would cut at " #" is quoted whole');
  assert.doesNotMatch(ship, /^status:/m);
  assert.match(read(path.join(hist, 'alpha/2026-11-02--plan-gadget.md')), /^title: "plan-gadget — planning the gadget: spec frozen"$/m);
  const drain = read(path.join(hist, 'beta/2026-10-15--drain-backlog.md'));
  assert.ok(drain.startsWith('---\ntype: Session Card\ntitle: "Session: drain-backlog \\"weekly\\""\n---\n# Session: drain-backlog'));
  const crlf = read(path.join(hist, 'beta/2026-10-01--fix-crlf.md'));
  assert.ok(crlf.startsWith('---\r\ntype: Session Card\r\ntitle: "fix-crlf — Windows line endings"\r\nsession: fix-crlf\r\n'));
  assert.match(crlf, /\r\nx-conclude-it-outcome: CONCLUDED\r\n# a YAML comment line\r\n/);
  assert.equal(read(path.join(hist, 'gamma/2026-09-29--stub.md')), Buffer.from(orig['gamma/2026-09-29--stub.md'].bytes, 'base64').toString(), 'stub card (status: draft) untouched');
  assert.equal(read(path.join(hist, 'gamma/2026-09-28--odd-type.md')), Buffer.from(orig['gamma/2026-09-28--odd-type.md'].bytes, 'base64').toString(), 'foreign type untouched');
  assert.match(read(path.join(hist, 'gamma/2026-09-27--both.md')), /^status: done$/m, 'conflict: status kept, never a duplicate key');
  assert.equal(read(path.join(hist, 'README.md')), Buffer.from(orig['README.md'].bytes, 'base64').toString());
  assert.equal(read(path.join(hist, 'notes/scratch.md')), Buffer.from(orig['notes/scratch.md'].bytes, 'base64').toString());
  assert.equal(read(path.join(hist, '.hidden/2026-01-01--x.md')), Buffer.from(orig['.hidden/2026-01-01--x.md'].bytes, 'base64').toString());

  // index.md: bundle-root frontmatter, month sections newest first, one bullet per row + one per card with no row.
  const idx = read(path.join(hist, 'index.md'));
  assert.ok(idx.startsWith('---\nokf_version: "0.3"\ntitle: "Session History Ledger — sample-project"\ndescription: "Index of every session'));
  const months = [...idx.matchAll(/^# (\d{4}-\d{2})$/gm)].map((m) => m[1]);
  assert.deepEqual(months, ['2026-11', '2026-10', '2026-09']);
  assert.match(idx, /^# Undated$/m, 'the undated card.md is listed, not dropped');
  const bullets = idx.split('\n').filter((l) => l.startsWith('* '));
  assert.equal(bullets.length, ROWS + 5);
  assert.ok(bullets.includes(`* [odd-name](${ODD_LINK})`), 'a file name with + ( ) , space and non-ASCII is a parseable link');
  for (const link of ['alpha/2026-11-20--ship-widget.md', 'alpha/2026-11-02--plan-gadget.md', 'beta/2026-11-08--late-row.md', 'beta/2026-10-15--drain-backlog.md', 'beta/2026-10-01--fix-crlf.md', 'gamma/2026-09-27--both.md', 'gamma/2026-09-20--gone-card.md', 'beta/card.md', 'gamma/2026-09-30--already-ok.md', 'gamma/2026-09-29--stub.md', 'gamma/2026-09-28--odd-type.md']) {
    assert.equal(bullets.filter((b) => b.includes(`](${link})`)).length, 1, link);
  }
  assert.ok(bullets.includes('* [drain-backlog](beta/2026-10-15--drain-backlog.md) - Drained 12 cards; a pipe | inside the summary'));
  assert.ok(bullets.includes('* [both-keys](gamma/2026-09-27--both.md) - Card with both status and outcome | overflow cell kept'));
  assert.ok(bullets.includes('* [fix-crlf](beta/2026-10-01--fix-crlf.md)'), 'short row: no summary, still a bullet');
  const nov = idx.slice(idx.indexOf('# 2026-11'), idx.indexOf('# 2026-10'));
  assert.ok(nov.indexOf('ship-widget') < nov.indexOf('late-row') && nov.indexOf('late-row') < nov.indexOf('plan-gadget'), 'sorted newest first inside the month');

  // log.md: no frontmatter, ## YYYY-MM-DD newest first, every dated entry.
  const log = read(path.join(hist, 'log.md'));
  assert.ok(!log.startsWith('---'));
  const days = [...log.matchAll(/^## (\d{4}-\d{2}-\d{2})$/gm)].map((m) => m[1]);
  assert.deepEqual(days, [...days].sort().reverse());
  assert.equal(log.split('\n').filter((l) => l.startsWith('* **Session**: ')).length, ROWS + 4);
  assert.ok(log.includes('* **Session**: [ship-widget](alpha/2026-11-20--ship-widget.md) — alpha · shipped — 3 PRs merged #12 → abc1234'));
});

test('LC-CONV-03 idempotent: a second convert writes nothing (bytes and mtimes)', () => {
  const { root, hist } = mkProject();
  assert.equal(run(LEDGER, ['convert', '--root', root], os.tmpdir()).code, 0);
  const once = snapshot(hist);
  const r = run(LEDGER, ['convert', '--root', root], os.tmpdir());
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /nothing to convert/);
  assert.deepEqual(snapshot(hist), once);
  assert.equal(read(path.join(hist, 'index.md')).split('\n').filter((l) => l.includes(ODD_LINK)).length, 1);
  assert.equal(run(LEDGER, ['convert', '--dry-run', '--root', root], os.tmpdir()).code, 0);
  assert.deepEqual(snapshot(hist), once);
});

test('LC-CONV-04 tracked INDEX.md: git mv through a temp name, git sees index.md (case-insensitive disks too)', () => {
  const { root } = mkProject({ gitRepo: true });
  const r = run(LEDGER, ['convert', '--root', root], root);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /INDEX\.md -> index\.md \(12 entries, git mv\)/);
  const files = git(root, 'ls-files').split('\n');
  assert.ok(files.includes('.agents/history/index.md'), files.join(','));
  assert.ok(!files.includes('.agents/history/INDEX.md'));
  assert.ok(!files.some((f) => f.includes('.INDEX.md.pre-convert')));
});

test('LC-CONV-05 an interrupted rename (backup left, no index) is completed by the next run', () => {
  const { root, hist } = mkProject();
  fs.renameSync(path.join(hist, 'INDEX.md'), path.join(hist, '.INDEX.md.pre-convert'));
  const r = run(LEDGER, ['convert', '--root', root], root);
  assert.equal(r.code, 0, r.err);
  const names = fs.readdirSync(hist);
  assert.ok(names.includes('index.md') && !names.includes('.INDEX.md.pre-convert') && !names.includes('INDEX.md'), names.join(','));
  assert.equal(read(path.join(hist, 'index.md')).split('\n').filter((l) => l.startsWith('* ')).length, ROWS + 5);
});

test('LC-CONV-06 the vault tier (--ledger DIR, flat root cards) and the module API (do-it migrate) convert the same way', () => {
  const vault = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'))); tmp.push(vault);
  fs.writeFileSync(path.join(vault, 'INDEX.md'), '# Session History Index — global\n\n| Date | Alias | Project | Session | Status | Tags | Summary |\n| 2026-12-01 | alpha | sample | [flat-card](2026-12-01--sample--flat-card.md) | shipped | x | a flat root card |\n');
  fs.writeFileSync(path.join(vault, '2026-12-01--sample--flat-card.md'), '---\nsession: flat-card\nalias: alpha\ndate: 2026-12-01\nstatus: shipped\n---\nbody\n');
  fs.mkdirSync(path.join(vault, '.do-it'));
  fs.writeFileSync(path.join(vault, '.do-it', 'x.md'), 'not part of the bundle\n');
  const dry = convert({ ledger: vault, dryRun: true, env: ENV });
  assert.equal(dry.code, 0); assert.equal(dry.plan.stats.rows, 1);
  assert.ok(fs.readdirSync(vault).includes('INDEX.md'));
  const r = convert({ ledger: vault, env: ENV });
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.match(read(path.join(vault, '2026-12-01--sample--flat-card.md')), /^---\ntype: Session Card\ntitle: "flat-card"\n[\s\S]*^x-conclude-it-outcome: shipped$/m);
  assert.match(read(path.join(vault, 'index.md')), /^\* \[flat-card\]\(2026-12-01--sample--flat-card\.md\) - a flat root card$/m);
  assert.equal(read(path.join(vault, '.do-it', 'x.md')), 'not part of the bundle\n');
});

// ---------- ledger-card on a converted ledger ----------
const body = (root) => { const f = path.join(root, 'body.md'); fs.writeFileSync(f, '**Objective:** close the run.\n'); return f; };

test('LC-CARD-01 a do-it stub card is found by --do-it-run and closed: status dropped (stable), outcome set, one bullet, a log entry', () => {
  const { root, hist } = mkProject();
  assert.equal(run(LEDGER, ['convert', '--root', root], root).code, 0);
  const before = fs.readdirSync(path.join(hist, 'gamma')).sort();
  const r = run(CARD, ['upgrade', '--repo', root, '--session-id', 'some-other-session', '--do-it-run', 'run-20260929-abc', '--status', 'shipped', '--body-file', body(root), '--summary', 'run closed', '--date', '2026-12-02'], root, { DOIT_STATUS_WRITE: process.execPath });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(fs.readdirSync(path.join(hist, 'gamma')).sort(), before, 'no second card');
  const c = parseCard(read(path.join(hist, 'gamma/2026-09-29--stub.md')));
  assert.equal(c.fields.status, undefined);
  assert.equal(c.fields['x-conclude-it-outcome'], 'shipped');
  assert.equal(c.fields['x-do-it-run'], 'run-20260929-abc');
  assert.equal(c.fields.type, 'Session Card');
  assert.equal(c.fields.title, '"do-it run stub"');
  assert.equal(c.fields.description, '"run closed"');
  assert.deepEqual(c.order.slice(0, 3), ['type', 'title', 'description']);
  const idx = read(path.join(hist, 'index.md'));
  assert.equal(idx.split('\n').filter((l) => l.includes('](gamma/2026-09-29--stub.md)')).length, 1);
  assert.ok(idx.includes('* [do-it run stub](gamma/2026-09-29--stub.md) - run closed'));
  assert.match(read(path.join(hist, 'log.md')), /^## 2026-12-02\n\* \*\*Session\*\*: \[do-it run stub\]\(gamma\/2026-09-29--stub\.md\) — gamma · shipped$/m);
  assert.ok(!fs.readdirSync(hist).includes('INDEX.md'));
  // the run is closed: a second upgrade finds no open card for it
  assert.equal(run(CARD, ['upgrade', '--repo', root, '--session-id', 'some-other-session', '--do-it-run', 'run-20260929-abc', '--status', 'shipped', '--body-file', body(root)], root).code, 2);
});

test('LC-CARD-02 a fresh ledger gets an OKF index.md + log.md (no INDEX.md); the vault mirror gets the card and its own index', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-'))); tmp.push(root);
  const mirror = path.join(root, 'vault-tier');
  const r = run(CARD, ['upgrade', '--repo', root, '--session-id', 's-1', '--status', 'concluded', '--body-file', body(root), '--alias', 'alpha', '--session', 'first-close', '--date', '2026-12-03', '--project', 'sample', '--summary', 'first close: done', '--do-it-run', 'run-x', '--mirror', mirror], root);
  assert.equal(r.code, 0, r.err);
  const hist = path.join(root, '.agents', 'history');
  assert.deepEqual(fs.readdirSync(hist).filter((n) => !n.startsWith('.')).sort(), ['alpha', 'index.md', 'log.md']);
  const card = read(path.join(hist, 'alpha/2026-12-03--first-close.md'));
  assert.match(card, /^---\ntype: Session Card\ntitle: "first-close"\ndescription: "first close: done"\nsession: first-close\n/);
  assert.match(card, /^x-conclude-it-outcome: concluded$/m);
  assert.match(card, /^x-do-it-run: run-x$/m);
  assert.doesNotMatch(card, /^status:/m);
  const idx = read(path.join(hist, 'index.md'));
  assert.equal(idx, '---\nokf_version: "0.3"\ntitle: "Session history (sample)"\ndescription: "One card per session that worked here, newest first. Read the card before distilling a transcript."\n---\n\n# 2026-12\n\n* [first-close](alpha/2026-12-03--first-close.md) - first close: done\n');
  assert.equal(read(path.join(hist, 'log.md')), '# Session log\n\n## 2026-12-03\n* **Session**: [first-close](alpha/2026-12-03--first-close.md) — alpha · concluded\n');
  assert.equal(read(path.join(mirror, 'alpha/2026-12-03--first-close.md')), card);
  assert.equal(read(path.join(mirror, 'index.md')), idx);
  // re-running the same close rewrites its own card, keeps one bullet and one log line
  assert.equal(run(CARD, ['upgrade', '--repo', root, '--session-id', 's-1', '--status', 'concluded', '--body-file', body(root), '--alias', 'alpha', '--session', 'first-close', '--date', '2026-12-03', '--project', 'sample', '--summary', 'first close: done'], root).code, 0);
  assert.equal(read(path.join(hist, 'index.md')).split('\n').filter((l) => l.startsWith('* ')).length, 1);
  assert.equal(read(path.join(hist, 'log.md')).split('\n').filter((l) => l.startsWith('* ')).length, 1);
  // a newer month goes on top, an older one below
  run(CARD, ['upgrade', '--repo', root, '--session-id', 's-2', '--status', 'shipped', '--body-file', body(root), '--alias', 'alpha', '--session', 'jan', '--date', '2027-01-04'], root);
  run(CARD, ['upgrade', '--repo', root, '--session-id', 's-3', '--status', 'shipped', '--body-file', body(root), '--alias', 'alpha', '--session', 'oct', '--date', '2026-10-04'], root);
  assert.deepEqual([...read(path.join(hist, 'index.md')).matchAll(/^# (\S+)$/gm)].map((m) => m[1]), ['2027-01', '2026-12', '2026-10']);
  assert.deepEqual([...read(path.join(hist, 'log.md')).matchAll(/^## (\S+)$/gm)].map((m) => m[1]), ['2027-01-04', '2026-12-03', '2026-10-04']);
});

test('LC-CARD-03 an un-converted ledger (INDEX.md only) keeps the table and says to convert; nothing is split', () => {
  const { root, hist } = mkProject();
  const r = run(CARD, ['upgrade', '--repo', root, '--session-id', 's-9', '--status', 'concluded', '--body-file', body(root), '--alias', 'beta', '--session', 'legacy-close', '--date', '2026-12-04'], root);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /legacy INDEX\.md in use .* ledger\.mjs convert/);
  const names = fs.readdirSync(hist);
  assert.ok(names.includes('INDEX.md') && !names.includes('index.md') && !names.includes('log.md'), names.join(','));
  assert.match(read(path.join(hist, 'INDEX.md')), /\| 2026-12-04 \| beta \| .* \| \[legacy-close\]\(beta\/2026-12-04--legacy-close\.md\) \| concluded \|/);
});

test('LC-CARD-04 a card converted from `status: open` (init-it) is still found as open and upgraded in place', () => {
  const { root, hist } = mkProject();
  fs.writeFileSync(path.join(hist, 'alpha', '2026-12-05--open-one.md'), '---\nsession: open-one\nalias: alpha\nsession_id: sid-open\ndate: 2026-12-05\nstatus: open\nimplementation: []\ntags: [init-it]\n---\nopen\n');
  assert.equal(run(LEDGER, ['convert', '--root', root], root).code, 0);
  assert.match(read(path.join(hist, 'alpha/2026-12-05--open-one.md')), /^x-conclude-it-outcome: open$/m);
  const r = run(CARD, ['upgrade', '--repo', root, '--session-id', 'sid-open', '--status', 'concluded', '--body-file', body(root)], root);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readdirSync(path.join(hist, 'alpha')).filter((f) => f.includes('open-one')).length, 1);
  assert.equal(parseCard(read(path.join(hist, 'alpha/2026-12-05--open-one.md'))).fields['x-conclude-it-outcome'], 'concluded');
});

// ---------- build state through the resolver (legacy .taskstate vs .do-it/build/state) ----------
function implRepo() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'impl-'))); tmp.push(root);
  for (const n of ['alpha', 'beta']) fs.mkdirSync(path.join(root, 'docs', 'implementations', n), { recursive: true });
  return root;
}
const close = (root, sid) => run(CARD, ['upgrade', '--repo', root, '--session-id', sid, '--status', 'concluded', '--body-file', body(root), '--alias', 'alpha', '--session', sid, '--date', '2026-12-06'], root);
const implOf = (root, sid) => parseCard(read(path.join(root, '.agents/history/alpha', `2026-12-06--${sid}.md`))).fields.implementation;

test('LC-PATHS-01 only the legacy .taskstate: read from it, one legacy notice; .do-it/build/state wins when it is in use; nothing is created', () => {
  const a = implRepo();
  fs.mkdirSync(path.join(a, '.taskstate')); fs.writeFileSync(path.join(a, '.taskstate', 'implementation'), 'alpha\n');
  const r = close(a, 's-legacy');
  assert.equal(r.code, 0, r.err);
  assert.equal(implOf(a, 's-legacy'), '[alpha]');
  assert.equal((r.err.match(/legacy folder .*\.taskstate in use — run do-it migrate/g) || []).length, 1);
  assert.equal(fs.existsSync(path.join(a, '.do-it')), false, 'no new folder created beside the legacy one');

  const b = implRepo();
  fs.mkdirSync(path.join(b, '.taskstate')); fs.writeFileSync(path.join(b, '.taskstate', 'implementation'), 'alpha\n');
  fs.mkdirSync(path.join(b, '.do-it', 'build', 'state'), { recursive: true }); fs.writeFileSync(path.join(b, '.do-it', 'build', 'state', 'implementation'), 'beta\n');
  const rb = close(b, 's-new');
  assert.equal(rb.code, 0, rb.err);
  assert.equal(implOf(b, 's-new'), '[beta]', 'only the new folder is read');
  assert.doesNotMatch(rb.err, /legacy folder/);
});

// DoD 4: the generated files pass do-it's okf-lint (env OKF_LINT = path of do-it scripts/okf-lint.mjs).
test('LC-OKF-01 okf-lint: a converted ledger and a fresh helper-written ledger have no OKF error', (t) => {
  const lint = process.env.OKF_LINT;
  if (!lint || !fs.existsSync(lint)) { t.diagnostic('IMPLEMENTED-NOT-VERIFIED: set OKF_LINT to do-it scripts/okf-lint.mjs'); t.skip('okf-lint not given'); return; }
  const { root, hist } = mkProject();
  assert.equal(run(LEDGER, ['convert', '--root', root], root).code, 0);
  assert.equal(run(CARD, ['upgrade', '--repo', root, '--session-id', 'sid-l', '--status', 'shipped', '--body-file', body(root), '--alias', 'alpha', '--session', 'lint-me', '--summary', 'a: summary with # and: colons', '--date', '2026-12-07'], root).code, 0);
  const r = spawnSync(process.execPath, [lint, hist, '--json'], { encoding: 'utf8' });
  const res = JSON.parse(r.stdout);
  const errors = (res.findings || res.results || []).filter((f) => f.level === 'error' || f.severity === 'error');
  assert.equal(r.status, 0, r.stdout);
  assert.deepEqual(errors, []);
});

test('LC-CARD-05 a stub with quoted values and nested blocks: found, closed, nested lines and unknown keys kept', () => {
  const { root, hist } = mkProject();
  assert.equal(run(LEDGER, ['convert', '--root', root], root).code, 0);
  const stub = ['---', 'type: Session Card', 'title: "nested stub"', 'session: nested', 'alias: gamma', 'session_id: "sid-nested"', 'date: "2026-12-08"',
    'status: "draft"', 'x-conclude-it-outcome: "open"', 'x-do-it-run: "run-nested-1"', 'generated:', '  by: "do-it/1.2.0"', '  at: "2026-12-08T10:00:00Z"',
    'sources:', '  - { id: plan, resource: docs/plan.md }', '  - id: kickoff', '    resource: docs/kickoff.md', 'x-other-tool: keep me # with a comment', 'tags:', '  - do-it', '  - stub', '---', 'stub body', ''].join('\n');
  fs.writeFileSync(path.join(hist, 'gamma', '2026-12-08--nested.md'), stub);
  const r = run(CARD, ['upgrade', '--repo', root, '--session-id', 'unrelated', '--do-it-run', 'run-nested-1', '--status', 'shipped', '--body-file', body(root), '--summary', 'nested closed'], root);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readdirSync(path.join(hist, 'gamma')).filter((f) => f.includes('nested')).length, 1, 'no second card');
  const text = read(path.join(hist, 'gamma/2026-12-08--nested.md'));
  assert.doesNotMatch(text, /^status:/m);
  assert.match(text, /^x-conclude-it-outcome: shipped$/m);
  assert.equal((text.match(/^x-conclude-it-outcome:/gm) || []).length, 1);
  for (const l of ['sources:', '  - { id: plan, resource: docs/plan.md }', '  - id: kickoff', '    resource: docs/kickoff.md', 'x-other-tool: keep me # with a comment', 'tags:', '  - do-it', '  - stub', 'x-do-it-run: "run-nested-1"', 'session_id: "sid-nested"']) {
    assert.ok(text.split('\n').includes(l), `kept: ${l}`);
  }
  assert.match(text, /^generated: \{ by: "conclude-it\/\d+\.\d+\.\d+", at: "[^"]+" \}$/m);
  assert.doesNotMatch(text, /^ {2}by: "do-it/m, 'the old block-style generated is replaced whole, no stray nested lines');
  assert.doesNotMatch(text, /^(by|at|id|resource):/m, 'no nested key promoted to the top level');
  assert.match(text, /^description: "nested closed"$/m);
  assert.match(text, /\n---\n\*\*Objective:\*\* close the run\.\n$/);
  // with the quoted session_id the same session finds it too (re-run is refused: nothing open any more)
  assert.equal(run(CARD, ['upgrade', '--repo', root, '--session-id', 'sid-nested', '--status', 'shipped', '--body-file', body(root)], root).code, 2);
  if (process.env.OKF_LINT && fs.existsSync(process.env.OKF_LINT)) {
    const l = spawnSync(process.execPath, [process.env.OKF_LINT, path.join(hist, 'gamma/2026-12-08--nested.md')], { encoding: 'utf8' });
    assert.equal(l.status, 0, l.stdout + l.stderr);
  }
});

test('LC-CARD-06 an open card found by a quoted session_id and a quoted "open" outcome', () => {
  const { root, hist } = mkProject();
  fs.writeFileSync(path.join(hist, 'alpha', '2026-12-09--q.md'), '---\ntype: Session Card\ntitle: "q"\nsession: q\nalias: alpha\nsession_id: "sid-q"\ndate: 2026-12-09\nx-conclude-it-outcome: "open"\n---\nq\n');
  const r = run(CARD, ['upgrade', '--repo', root, '--session-id', 'sid-q', '--status', 'concluded', '--body-file', body(root)], root);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /upgraded open card in place/);
  assert.equal(fs.readdirSync(path.join(hist, 'alpha')).filter((f) => f.includes('--q')).length, 1);
});

// do-it migrate's interface: `node $DO_IT_CONCLUDE_CLI ledger convert --root <main checkout> [--dry-run]`, or the
// `conclude-it` executable on PATH with the same argv. Exit 0 = converted or already converted.
test('LC-CLI-01 the conclude-it CLI (DO_IT_CONCLUDE_CLI) and its PATH wrapper run ledger convert', () => {
  const BIN = path.resolve(HERE, '../../plugins/conclude-it/bin');
  const { root, hist } = mkProject();
  const before = snapshot(root);
  const dry = run(path.join(BIN, 'conclude-it.mjs'), ['ledger', 'convert', '--root', root, '--dry-run'], os.tmpdir());
  assert.equal(dry.code, 0, dry.err); assert.deepEqual(snapshot(root), before);
  const sh = spawnSync('conclude-it', ['ledger', 'convert', '--root', root], { encoding: 'utf8', env: { ...ENV, PATH: `${BIN}${path.delimiter}${ENV.PATH}` } });
  assert.equal(sh.status, 0, sh.stderr);
  assert.ok(fs.readdirSync(hist).includes('index.md'));
  assert.equal(run(path.join(BIN, 'conclude-it.mjs'), ['ledger', 'convert', '--root', root], os.tmpdir()).code, 0, 'already converted: exit 0');
  assert.equal(run(path.join(BIN, 'conclude-it.mjs'), ['ledger', 'nope'], os.tmpdir()).code, 2);
  assert.equal(run(path.join(BIN, 'conclude-it.mjs'), ['other'], os.tmpdir()).code, 2);
});

// The do-it 1.2.0 stub card exactly as do-it writes it (w3-core, do-it 413a238): matched by x-do-it-run through env
// DO_IT_RUN_ID even when the session id differs; no index entry until conclude-it closes it.
test('LC-CARD-07 the do-it stub shape: env DO_IT_RUN_ID, another session id, closed in place with an index bullet', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'stub-'))); tmp.push(root);
  const dir = path.join(root, '.agents', 'history', 'do-it'); fs.mkdirSync(dir, { recursive: true });
  const name = '2026-12-10--add-widget-1a2b.md';
  fs.writeFileSync(path.join(dir, name), ['---', 'type: Session Card', 'title: "do-it run: add a widget"', 'description: "Run started by do-it; conclude-it closes it."', 'tags: ["do-it", "standard"]',
    'generated: { by: "do-it/1.2.0", at: "2026-12-10T09:00:00Z" }', 'status: draft', 'session: "add-widget-1a2b"', 'alias: "do-it"', 'project: "sample"', 'cwd: "/work/sample"', 'date: "2026-12-10"',
    'x-conclude-it-outcome: open', 'x-do-it-run: "run-20261210-9f1a2b"', '---', 'stub', ''].join('\n'));
  const r = run(CARD, ['upgrade', '--repo', root, '--status', 'concluded', '--body-file', body(root), '--alias', 'other', '--session', 'other-name', '--date', '2026-12-11'], root, { DO_IT_RUN_ID: 'run-20261210-9f1a2b', CLAUDE_CODE_SESSION_ID: 'a-different-session' });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /upgraded open card in place/);
  assert.deepEqual(fs.readdirSync(path.join(root, '.agents', 'history')).filter((n) => !n.startsWith('.')).sort(), ['do-it', 'index.md', 'log.md'], 'no card written for --alias other');
  const text = read(path.join(dir, name));
  assert.doesNotMatch(text, /^status:/m);
  assert.match(text, /^x-conclude-it-outcome: concluded$/m);
  assert.match(text, /^x-do-it-run: "run-20261210-9f1a2b"$/m);
  assert.match(text, /^tags: \["do-it", "standard"\]$/m);
  assert.ok(read(path.join(root, '.agents/history/index.md')).includes(`* [do-it run: add a widget](do-it/${name}) - Run started by do-it; conclude-it closes it.`));
  assert.match(read(path.join(root, '.agents/history/log.md')), /^## 2026-12-11\n\* \*\*Session\*\*: \[do-it run: add a widget\]\(do-it\/2026-12-10--add-widget-1a2b\.md\) — do-it · concluded$/m);
});

// Real ledgers hold cards whose frontmatter has an unquoted value with ": " (invalid YAML) on a key convert does not
// own. Convert still adds type + title line by line, leaves that line byte-identical, warns, and exits 0.
test('LC-CONV-07 a card with an invalid-YAML line on another key: backfilled, the line untouched, a warning, exit 0', () => {
  const { root, hist } = mkProject();
  const bad = 'session: closeout-orchestrator (second run: weekly-drain)';
  const src = ['---', bad, 'alias: gamma', 'session_id: 00000000-0000-0000-0000-000000000009', 'date: 2026-09-25', 'status: concluded', 'tags: [drain]', '---', 'body', ''].join('\n');
  fs.writeFileSync(path.join(hist, 'gamma', '2026-09-25--bad-yaml.md'), src);
  const dry = run(LEDGER, ['convert', '--dry-run', '--root', root], root);
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /warning: gamma\/2026-09-25--bad-yaml\.md: frontmatter line \d+ \(session\): unquoted value contains ": ", YAML parsers reject it \(left as is\)/);
  const r = run(LEDGER, ['convert', '--root', root], root);
  assert.equal(r.code, 0, r.err);
  const text = read(path.join(hist, 'gamma/2026-09-25--bad-yaml.md'));
  assert.equal(text, ['---', 'type: Session Card', 'title: "closeout-orchestrator (second run: weekly-drain)"', bad, 'alias: gamma', 'session_id: 00000000-0000-0000-0000-000000000009', 'date: 2026-09-25', 'x-conclude-it-outcome: concluded', 'tags: [drain]', '---', 'body', ''].join('\n'));
  assert.ok(read(path.join(hist, 'index.md')).includes('](gamma/2026-09-25--bad-yaml.md)'));
  assert.equal(run(LEDGER, ['convert', '--root', root], root).code, 0, 'idempotent on the bad card too');
});
