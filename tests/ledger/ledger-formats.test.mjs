// conclude-it 2.4.1 ledger formats: `ledger convert` on the INDEX.md shapes found in real ledgers (anonymised and
// invented here): a table whose links are repo-root-relative (`.agents/history/<alias>/<file>.md`), a list-format
// index (`- YYYY-MM-DD · [name](alias/file.md) — summary` and its variants), a table plus list items, and
// `--repair` of an index.md that 2.4.0 already wrote with those defects. Authored by DevOtts (https://github.com/DevOtts).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { convert, parseIndexTable, parseListRow, ledgerRel, upsertIndexBullet, defaultIndexMeta } from '../../plugins/conclude-it/skills/conclude-it/scripts/ledger.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '../../plugins/conclude-it/bin/conclude-it.mjs');
const tmp = [];
after(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^DO_IT_|^GIT_/.test(k)));
const run = (args) => { const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...ENV, HOME: os.tmpdir() } }); return { code: r.status, out: r.stdout || '', err: r.stderr || '' }; };
const read = (p) => fs.readFileSync(p, 'utf8');

const card = (session, alias, date, outcome = 'done') => `---\nsession: ${session}\nalias: ${alias}\ndate: ${date}\nstatus: ${outcome}\n---\n# ${session}\n\nInvented card for a test.\n`;
// A project with .agents/history holding the given files. Returns { root, hist }.
function mk(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-fmt-')));
  tmp.push(root);
  const hist = path.join(root, '.agents', 'history');
  for (const [rel, text] of Object.entries(files)) { const p = path.join(hist, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); }
  return { root, hist };
}
function snapshot(dir) {
  const out = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out[path.relative(dir, p)] = read(p) + fs.statSync(p).mtimeMs; } };
  walk(dir); return out;
}
// The bullets of index.md (before any Notes section) and their links.
function bullets(text) {
  const lines = text.split('\n'); const n = lines.findIndex((l) => /^# Notes/.test(l));
  return (n >= 0 ? lines.slice(0, n) : lines).filter((l) => l.startsWith('* '));
}
const linkOf = (b) => (/^\* \[(?:[^\]\\]|\\.)*\]\(([^()\s]+)\)/.exec(b) || [])[1] || null;
const notesOf = (text) => { const lines = text.split('\n'); const n = lines.findIndex((l) => /^# Notes/.test(l)); return n < 0 ? [] : lines.slice(n + 1).filter((l) => l.trim()); };
function assertOneBulletPerCard(text, cards) {
  const links = bullets(text).map(linkOf).filter(Boolean);
  assert.equal(new Set(links).size, links.length, `duplicate bullets:\n${links.join('\n')}`);
  for (const c of cards) assert.equal(links.filter((l) => l === c).length, 1, `card ${c} listed once`);
  assert.ok(!links.some((l) => l.includes('.agents/history') && cards.some((c) => l.endsWith(c))), 'no repo-root-relative link to a card left');
}

// ---------- 1. prefixed table ----------
const PREFIXED_CARDS = {
  'north/2026-05-02--alpha-run.md': card('alpha-run', 'north', '2026-05-02'),
  'north/2026-05-01--beta-run.md': card('beta-run', 'north', '2026-05-01'),
  'south/2026-04-20--gamma-run.md': card('gamma-run', 'south', '2026-04-20'),
  'south/2026-04-18--delta-run.md': card('delta-run', 'south', '2026-04-18'),
};
function prefixedIndex(hist) {
  return ['# Session History Ledger — sample-app (primary tier)', '', '| date | alias | project | session | status | tags | summary |', '|---|---|---|---|---|---|---|',
    '| 2026-05-02 | north | sample-app | [alpha-run](.agents/history/north/2026-05-02--alpha-run.md) | done | a | Alpha summary |',
    '| 2026-05-01 | north | sample-app | [beta-run](./north/2026-05-01--beta-run.md) | done | b | Beta summary |',
    `| 2026-04-20 | south | sample-app | [gamma-run](${hist}/south/2026-04-20--gamma-run.md) | shipped | c | Gamma summary (absolute link) |`,
    '| 2026-04-19 | south | sample-app | [lost-run](.agents/history/south/2026-04-19--lost-run.md) | unknown | d | Row whose card was deleted |',
    ''].join('\n');
}

test('LF-01 prefixed table: links normalised relative to the ledger, each card once, a dangling row kept and warned', () => {
  const { root, hist } = mk(PREFIXED_CARDS);
  fs.writeFileSync(path.join(hist, 'INDEX.md'), prefixedIndex(hist));
  const dry = convert({ root, dryRun: true, env: ENV });
  assert.equal(dry.code, 0, dry.lines.join('\n'));
  assert.equal(dry.plan.stats.rows, 4);
  assert.equal(dry.plan.stats.rowsWithoutCard, 1);
  assert.equal(dry.plan.stats.cardsWithoutRow, 1, 'only delta-run has no row');
  assert.equal(dry.plan.stats.duplicateRows, 0);
  assert.ok(dry.lines.some((l) => /^warning: row line 8: \.agents\/history\/south\/2026-04-19--lost-run\.md has no card file/.test(l)), dry.lines.join('\n'));
  const r = convert({ root, env: ENV });
  assert.equal(r.code, 0, r.lines.join('\n'));
  const idx = read(path.join(hist, 'index.md'));
  assertOneBulletPerCard(idx, ['north/2026-05-02--alpha-run.md', 'north/2026-05-01--beta-run.md', 'south/2026-04-20--gamma-run.md', 'south/2026-04-18--delta-run.md']);
  assert.match(idx, /^\* \[alpha-run\]\(north\/2026-05-02--alpha-run\.md\) - Alpha summary$/m);
  assert.match(idx, /^\* \[gamma-run\]\(south\/2026-04-20--gamma-run\.md\) - Gamma summary \(absolute link\)$/m);
  // The dangling row keeps its link as written (nothing to point it at) and is never dropped.
  assert.match(idx, /^\* \[lost-run\]\(\.agents\/history\/south\/2026-04-19--lost-run\.md\) - Row whose card was deleted$/m);
  assert.equal(bullets(idx).length, 5);
  const log = read(path.join(hist, 'log.md'));
  assert.equal((log.match(/alpha-run\.md/g) || []).length, 1);
  assert.ok(!/\(\.agents\/history\/north/.test(log));
});

// ---------- 2. list-format INDEX.md ----------
const LIST_CARDS = {
  'east/2026-06-10--orbit-move.md': card('orbit-move', 'east', '2026-06-10'),
  'east/2026-06-08--tool-gateway.md': card('tool-gateway', 'east', '2026-06-08'),
  'west/2026-06-05--ledger-sync.md': card('ledger-sync', 'west', '2026-06-05'),
  'west/2026-05-30--queue-fix.md': card('queue-fix', 'west', '2026-05-30'),
  'old-run/2026-05-02--legacy-run.md': card('legacy-run', 'old-run', '2026-05-02'),
  'mobile-exec/card.md': '# mobile-exec\n\nInvented card without frontmatter.\n',
};
const LIST_INDEX = ['# Session History — sample-ledger', '',
  'Every session that touched this sample, newest first.', 'Read a card before a transcript.', '',
  '- 2026-06-10 · [orbit-move](east/2026-06-10--orbit-move.md) — concluded-docs-only: moved the sample database; old copy removed',
  '* 2026-06-08 - [tool-gateway](east/2026-06-08--tool-gateway.md) - concluded-shipped: gateway live, 12 tools',
  '- 2026-06-05 · [ledger-sync](west/2026-06-05--ledger-sync.md) - sample ledger now has one source of totals',
  '- 2026-05-30 · [queue-fix](west/2026-05-30--queue-fix.md) — fix: a summary that starts with a word and a colon stays whole',
  '- **mobile-exec** (2026-05-12, sample-app) — sample bridge rebuilt, merged. [card](mobile-exec/card.md)',
  '- 2026-05-02 · [legacy-run](old-run/2026-05-02--legacy-run.md) — 8 epics to production; 6 shipped',
  ''].join('\n');

test('LF-02 list-format INDEX.md: list items are rows (variants parsed), description is the prose, no Notes', () => {
  const { root, hist } = mk(LIST_CARDS);
  fs.writeFileSync(path.join(hist, 'INDEX.md'), LIST_INDEX);
  const r = convert({ root, env: ENV });
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.equal(r.plan.stats.listRows, 6);
  assert.equal(r.plan.stats.cardsWithoutRow, 0);
  assert.equal(r.plan.stats.notes, 0);
  const idx = read(path.join(hist, 'index.md'));
  assert.match(idx, /^description: "Every session that touched this sample, newest first\. Read a card before a transcript\."$/m);
  assert.deepEqual(notesOf(idx), []);
  assert.ok(!/^# Notes/m.test(idx));
  assertOneBulletPerCard(idx, Object.keys(LIST_CARDS));
  assert.equal(bullets(idx).length, 6);
  assert.match(idx, /^\* \[orbit-move\]\(east\/2026-06-10--orbit-move\.md\) - moved the sample database; old copy removed$/m);
  assert.match(idx, /^\* \[tool-gateway\]\(east\/2026-06-08--tool-gateway\.md\) - gateway live, 12 tools$/m);
  assert.match(idx, /^\* \[queue-fix\]\(west\/2026-05-30--queue-fix\.md\) - fix: a summary that starts with a word and a colon stays whole$/m);
  assert.match(idx, /^\* \[mobile-exec\]\(mobile-exec\/card\.md\) - sample bridge rebuilt, merged\.$/m);
  const log = read(path.join(hist, 'log.md'));
  assert.match(log, /^\* \*\*Session\*\*: \[orbit-move\]\(east\/2026-06-10--orbit-move\.md\) — east · concluded-docs-only$/m);
  assert.match(log, /^## 2026-05-12\n\* \*\*Session\*\*: \[mobile-exec\]\(mobile-exec\/card\.md\)/m, 'the bold form keeps its own date');
});

test('LF-02b parseListRow: the shapes and what is not a row', () => {
  const a = parseListRow('- 2026-01-02 · Sample-Project · [x-run](a/2026-01-02--x-run.md) — shipped: done it');
  assert.deepEqual({ date: a.date, link: a.link, title: a.title, status: a.status, summary: a.summary }, { date: '2026-01-02', link: 'a/2026-01-02--x-run.md', title: 'x-run', status: 'shipped', summary: 'done it' });
  const b = parseListRow('* 2026-01-03 - [y-run](b/y.md)');
  assert.equal(b.summary, ''); assert.equal(b.title, 'y-run');
  const c = parseListRow('- **z-run** (2026-01-04, proj) — a summary. [card](z/card.md)');
  assert.deepEqual([c.title, c.date, c.link, c.summary], ['z-run', '2026-01-04', 'z/card.md', 'a summary.']);
  assert.equal(parseListRow('- Spec: see the README for the format'), null, 'prose bullet: not a row');
  assert.equal(parseListRow('- [docs](https://example.invalid/x)'), null, 'a URL is not a card link');
  // A table description never comes from a list item.
  const t = parseIndexTable('# T\n\n- 2026-01-02 · [x](a/x.md) — s\n');
  assert.equal(t.description, ''); assert.equal(t.rows.length, 1); assert.deepEqual(t.notes, []);
});

// ---------- 3. mixed: table (with a Project column) + list items ----------
test('LF-03 mixed table + list items: both parsed, deduplicated by card path, duplicates reported', () => {
  const cards = {
    'north/2026-03-03--one.md': card('one', 'north', '2026-03-03'),
    'north/2026-03-02--two.md': card('two', 'north', '2026-03-02'),
    'south/2026-02-20--three.md': card('three', 'south', '2026-02-20'),
    'south/2026-02-10--four.md': card('four', 'south', '2026-02-10'),
    'south/2026-02-01--five.md': card('five', 'south', '2026-02-01'),
  };
  const text = ['# Session History Index — global', '', 'One line per session, newest first.', '',
    '| Date | Alias | Project | Session | Status | Tags | Summary |',
    '| 2026-03-03 | north | app-a | [one](north/2026-03-03--one.md) | done | t | One |',
    '| 2026-03-02 | north | app-a | [two](north/2026-03-02--two.md) | done | t | Two |',
    '| 2026-03-02 | north | app-a | [two](north/2026-03-02--two.md) | done | t | Two again (duplicate row) |',
    '- 2026-02-20 · app-b · [three](south/2026-02-20--three.md) — three from a list item',
    '- 2026-03-03 · app-a · [one](./north/2026-03-03--one.md) — one again, as a list item',
    '| 2026-02-10 | south | app-b | [four](.agents/history/south/2026-02-10--four.md) | shipped | t | Four |',
    '| 2026-02-01 | app-b | [five](south/2026-02-01--five.md) | ✓ DONE | t | Five, a row with a missing cell |',
    '| 2026-01-15 | south | app-b | late-run (part 2) | done | t | linked in the summary → [card](south/2026-01-15--late.md) |',
    ''].join('\n');
  const { root, hist } = mk(cards);
  fs.writeFileSync(path.join(hist, 'INDEX.md'), text);
  const r = convert({ root, env: ENV });
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.equal(r.plan.stats.rows, 6);
  assert.equal(r.plan.stats.listRows, 2);
  assert.equal(r.plan.stats.duplicateRows, 2);
  assert.equal(r.plan.stats.rowsWithoutCard, 1, 'late-run links a card that does not exist');
  assert.equal(r.plan.stats.cardsWithoutRow, 0);
  const idx = read(path.join(hist, 'index.md'));
  assertOneBulletPerCard(idx, Object.keys(cards));
  assert.equal(bullets(idx).length, 6);
  assert.deepEqual(notesOf(idx), []);
  assert.match(idx, /^\* \[one\]\(north\/2026-03-03--one\.md\) - One$/m, 'first row wins');
  assert.match(idx, /^\* \[five\]\(south\/2026-02-01--five\.md\) - Five, a row with a missing cell$/m);
  assert.match(idx, /^\* \[late-run \(part 2\)\]\(south\/2026-01-15--late\.md\)/m);
  assert.match(idx, /^description: "One line per session, newest first\."$/m);
  const log = read(path.join(hist, 'log.md'));
  assert.match(log, /\[five\]\(south\/2026-02-01--five\.md\) — south · done$/m, 'a shifted row takes alias and outcome from its card');
});

// ---------- 4. --repair of a 2.4.0-converted ledger ----------
function defective() {
  const cards = {
    'north/2026-05-02--alpha-run.md': card('alpha-run', 'north', '2026-05-02'),
    'north/2026-05-01--beta-run.md': card('beta-run', 'north', '2026-05-01'),
    'east/2026-06-10--orbit-move.md': card('orbit-move', 'east', '2026-06-10'),
    'east/2026-06-08--tool-gateway.md': card('tool-gateway', 'east', '2026-06-08'),
  };
  for (const k of Object.keys(cards)) cards[k] = cards[k].replace('---\n', '---\ntype: Session Card\n').replace(/status: done/, 'x-conclude-it-outcome: done');
  const { root, hist } = mk(cards);
  // What 2.4.0 wrote: a list-format INDEX joined into the description, prefixed row bullets beside the card's own
  // bullet, list items kept in Notes.
  fs.writeFileSync(path.join(hist, 'index.md'), ['---', 'okf_version: "0.3"', 'title: "Session History — sample-ledger"',
    'description: "- 2026-06-10 · [orbit-move](east/2026-06-10--orbit-move.md) — concluded-docs-only: moved the sample database - 2026-06-08 · [tool-gateway](east/2026-06-08--tool-gateway.md) — concluded-shipped: gateway live"',
    '---', '', '# 2026-06', '',
    '* [orbit-move](east/2026-06-10--orbit-move.md)',
    '* [tool-gateway](east/2026-06-08--tool-gateway.md)', '',
    '# 2026-05', '',
    '* [alpha-run](.agents/history/north/2026-05-02--alpha-run.md) - Alpha summary',
    '* [beta-run](.agents/history/north/2026-05-01--beta-run.md) - Beta summary',
    '* [alpha-run](north/2026-05-02--alpha-run.md)',
    '* [beta-run](north/2026-05-01--beta-run.md)', '',
    '# Undated', '',
    '* [gone-run](.agents/history/north/gone.md) - a row whose card is gone', '',
    '# Notes (kept from INDEX.md)', '',
    'A prose note that stays.',
    '- 2026-05-01 · [beta-run](north/2026-05-01--beta-run.md) — beta again, from the notes', ''].join('\n'));
  fs.writeFileSync(path.join(hist, 'log.md'), ['# Session log', '', '## 2026-06-10', '* **Session**: [orbit-move](east/2026-06-10--orbit-move.md) — east · done', '',
    '## 2026-06-08', '* **Session**: [tool-gateway](east/2026-06-08--tool-gateway.md) — east · done', '',
    '## 2026-05-02', '* **Session**: [alpha-run](.agents/history/north/2026-05-02--alpha-run.md) — north · done', '* **Session**: [alpha-run](north/2026-05-02--alpha-run.md) — north · done', '',
    '## 2026-05-01', '* **Session**: [beta-run](.agents/history/north/2026-05-01--beta-run.md) — north · done', '* **Session**: [beta-run](north/2026-05-01--beta-run.md) — north · done', ''].join('\n'));
  return { root, hist, cards: Object.keys(cards) };
}

test('LF-04 --repair rebuilds a defective index.md + log.md; --dry-run writes nothing; idempotent', () => {
  const { root, hist, cards } = defective();
  const before = snapshot(hist);
  const dry = run(['ledger', 'convert', '--root', root, '--repair', '--dry-run']);
  assert.equal(dry.code, 0, dry.err);
  assert.deepEqual(snapshot(hist), before, 'dry run wrote nothing');
  assert.match(dry.out, /index\.md: rebuilt \(5 bullet\(s\)\)/);
  assert.match(dry.out, /log\.md: repaired \(2 link\(s\) relinked, 2 duplicate\(s\) dropped, 0 added\)/);
  const r = run(['ledger', 'convert', '--root', root, '--repair']);
  assert.equal(r.code, 0, r.err);
  const idx = read(path.join(hist, 'index.md'));
  assertOneBulletPerCard(idx, cards);
  assert.equal(bullets(idx).length, 5);
  assert.match(idx, /^description: "One card per session that worked here/m, 'a list-shaped description is reset');
  assert.match(idx, /^\* \[orbit-move\]\(east\/2026-06-10--orbit-move\.md\) - moved the sample database$/m, 'summary recovered from the description');
  assert.match(idx, /^\* \[alpha-run\]\(north\/2026-05-02--alpha-run\.md\) - Alpha summary$/m);
  assert.match(idx, /^\* \[gone-run\]\(\.agents\/history\/north\/gone\.md\) - a row whose card is gone$/m, 'dangling bullet kept with its link');
  assert.deepEqual(notesOf(idx), ['A prose note that stays.']);
  const log = read(path.join(hist, 'log.md'));
  assert.ok(!log.includes('.agents/history'));
  assert.equal((log.match(/alpha-run\.md/g) || []).length, 1);
  assert.equal((log.match(/beta-run\.md/g) || []).length, 1);
  const mid = snapshot(hist);
  const again = run(['ledger', 'convert', '--root', root, '--repair']);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /nothing to repair/);
  assert.deepEqual(snapshot(hist), mid, 'second repair writes nothing');
  const plain = run(['ledger', 'convert', '--root', root]);
  assert.match(plain.out, /nothing to convert/);
  assert.deepEqual(snapshot(hist), mid, 'a plain convert after repair writes nothing');
});

test('LF-05 a fresh convert is already clean: convert again and --repair both write nothing', () => {
  for (const [files, index] of [[PREFIXED_CARDS, prefixedIndex], [LIST_CARDS, () => LIST_INDEX]]) {
    const { root, hist } = mk(files);
    fs.writeFileSync(path.join(hist, 'INDEX.md'), index(hist));
    assert.equal(convert({ root, env: ENV }).code, 0);
    const s = snapshot(hist);
    assert.equal(convert({ root, env: ENV }).code, 0);
    const rep = convert({ root, repair: true, env: ENV });
    assert.equal(rep.code, 0, rep.lines.join('\n'));
    assert.ok(rep.lines.some((l) => /nothing to repair/.test(l)), rep.lines.join('\n'));
    assert.deepEqual(snapshot(hist), s);
  }
});

test('LF-06 ledgerRel and upsertIndexBullet: a prefixed or encoded bullet is the same card (no second bullet)', () => {
  assert.equal(ledgerRel('.agents/history/a/x.md'), 'a/x.md');
  assert.equal(ledgerRel('./a/x.md'), 'a/x.md');
  assert.equal(ledgerRel('a/x%20y.md'), 'a/x y.md');
  assert.equal(ledgerRel('/abs/root/.agents/history/a/x.md', '/abs/root/.agents/history'), 'a/x.md');
  assert.equal(ledgerRel('https://example.invalid/a.md'), null);
  const meta = defaultIndexMeta('sample');
  const text = ['---', 'okf_version: "0.3"', 'title: "t"', 'description: "d"', '---', '', '# 2026-05', '', '* [alpha-run](.agents/history/north/2026-05-02--alpha-run.md) - old', ''].join('\n');
  const out = upsertIndexBullet(text, { date: '2026-05-02', title: 'alpha-run', link: 'north/2026-05-02--alpha-run.md', description: 'new' }, meta);
  assert.equal(bullets(out).length, 1);
  assert.match(out, /^\* \[alpha-run\]\(north\/2026-05-02--alpha-run\.md\) - new$/m);
});

test('LF-07 okf-lint: converted prefixed, list and repaired ledgers have no OKF error', (t) => {
  const lint = process.env.OKF_LINT;
  if (!lint || !fs.existsSync(lint)) { t.diagnostic('IMPLEMENTED-NOT-VERIFIED: set OKF_LINT to do-it scripts/okf-lint.mjs'); t.skip('okf-lint not given'); return; }
  const dirs = [];
  for (const [files, index] of [[PREFIXED_CARDS, prefixedIndex], [LIST_CARDS, () => LIST_INDEX]]) {
    const { root, hist } = mk(files); fs.writeFileSync(path.join(hist, 'INDEX.md'), index(hist));
    assert.equal(convert({ root, env: ENV }).code, 0); dirs.push(hist);
  }
  const d = defective(); assert.equal(convert({ root: d.root, repair: true, env: ENV }).code, 0); dirs.push(d.hist);
  for (const hist of dirs) {
    const r = spawnSync(process.execPath, [lint, path.join(hist, 'index.md'), path.join(hist, 'log.md'), '--json'], { encoding: 'utf8' });
    const res = JSON.parse(r.stdout);
    const errors = (res.findings || res.results || []).filter((f) => f.level === 'error' || f.severity === 'error');
    assert.equal(r.status, 0, r.stdout);
    assert.deepEqual(errors, []);
  }
});

test('LF-08 a summary that quotes another card never claims it (table row and bold list item)', () => {
  const cards = { 'north/2026-03-03--one.md': card('one', 'north', '2026-03-03'), 'north/2026-03-04--two.md': card('two', 'north', '2026-03-04') };
  const text = ['# Index', '', '| Date | Alias | Project | Session | Status | Tags | Summary |', '|---|---|---|---|---|---|---|',
    '| 2026-03-03 | north | app-a | [one](north/2026-03-03--one.md) | done | t | One |',
    '| 2026-03-05 | north | app-a | follow-up | done | t | continues [one](north/2026-03-03--one.md) |',
    '- **two** (2026-03-04, app-a) — builds on [one](north/2026-03-03--one.md). [card](north/2026-03-04--two.md)',
    ''].join('\n');
  const t = parseIndexTable(text);
  assert.equal(t.rows[1].link, null, 'the quoted link is not the row link');
  assert.equal(t.rows[2].link, 'north/2026-03-04--two.md');
  const { root, hist } = mk(cards);
  fs.writeFileSync(path.join(hist, 'INDEX.md'), text);
  const r = convert({ root, env: ENV });
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.equal(r.plan.stats.duplicateRows, 0);
  const idx = read(path.join(hist, 'index.md'));
  assertOneBulletPerCard(idx, Object.keys(cards));
  assert.match(idx, /^\* \[one\]\(north\/2026-03-03--one\.md\) - One$/m);
  assert.match(idx, /^\* follow-up - continues \[one\]\(north\/2026-03-03--one\.md\)$/m, 'kept as its own link-less bullet');
  assert.match(idx, /^\* \[two\]\(north\/2026-03-04--two\.md\) - builds on \[one\]\(north\/2026-03-03--one\.md\)\.$/m);
});
