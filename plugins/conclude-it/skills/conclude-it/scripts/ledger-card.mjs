#!/usr/bin/env node
// ledger-card.mjs - conclude-it Step 2.5 helper: upgrade an open card (an /init-it card or a do-it run's stub card)
// in place, or write a new OKF Session Card; keep the ledger's index.md/log.md (or a not-yet-converted INDEX.md
// table) current; set ended_at and close an implementation through build-it's status-write (never by hand).
// The ledger is ledgerDir() of --repo (<main checkout>/.agents/history); build state is read through the do-it-paths
// resolver (.do-it/build/state, or the legacy .taskstate of an un-migrated checkout).
// Zero dependencies, Node 18+. No network, no model calls.
// Exit codes: 0 ok | 1 refused (close pre-check or status-write refusal) | 2 usage | 4 status-write not found
// Authored by DevOtts (https://github.com/DevOtts).
//
//   ledger-card upgrade --repo R --status concluded|shipped --body-file F [--session-id ID] [--alias A]
//                       [--session NAME] [--project P] [--date YYYY-MM-DD] [--cwd C] [--tags a,b]
//                       [--summary TEXT] [--title TEXT] [--implementation a,b] [--do-it-run RUN_ID] [--mirror DIR]
//                       --status is the family outcome (written to x-conclude-it-outcome; --outcome is an alias).
//                       --do-it-run (or env DO_IT_RUN_ID) also finds a do-it stub card by its x-do-it-run.
//                       --mirror DIR copies the card into a second ledger (the vault tier) and updates its index too.
//   ledger-card close   --repo R (--impl NAME | --dir PKG_DIR) [--owner-note TEXT]
//                       a package already in 0-done/ is closed in place; a frozen board not yet moved (PARTIAL_FAILED) is moved
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ledgerDir, stageDirActive } from '../../../lib/do-it-paths.mjs';
import { CARD_TYPE, OUTCOME_KEY, OKF_STATUS, outcomeOf, frontmatterView, yq, generatedBy, isoNow, upsertIndexBullet, addLogEntry, indexMode, exactNames, defaultIndexMeta } from './ledger.mjs';

class Fail extends Error { constructor(m, code = 1) { super(m); this.exitCode = code; } }
const BOOL = new Set([]);
function parseArgs(argv) {
  const pos = []; const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); if (BOOL.has(k)) flags[k] = true; else { if (i + 1 >= argv.length) throw new Fail(`--${k} needs a value`, 2); flags[k] = argv[++i]; } }
    else pos.push(a);
  }
  return { pos, flags };
}
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

// ---------- regular-file-only reads (CP-03 R6: a FIFO or a /dev symlink as a board must not hang the close) ----------
// A board file (status.json, CLOSEOUT.md, plan.json, STATUS.md) is read only when it is a regular file of at most
// BOARD_CAP bytes, never through a symlink: opened O_NONBLOCK | O_NOFOLLOW (so a FIFO opens without waiting for a
// writer and a symlink is refused by the kernel), then fstat'ed on the same descriptor. Anything else throws
// Unreadable with a short reason. A missing file is `null` (readRegular) / false (openRegular).
export const BOARD_CAP = 64 << 20;
export class Unreadable extends Error {}
const KIND = (st) => (st.isFIFO() ? 'a FIFO' : st.isCharacterDevice() ? 'a character device' : st.isBlockDevice() ? 'a block device' : st.isSocket() ? 'a socket' : st.isDirectory() ? 'a directory' : st.isSymbolicLink() ? 'a symlink' : 'not a regular file');
function openRegular(file, cap = BOARD_CAP) {
  const C = fs.constants;
  let fd;
  try { fd = fs.openSync(file, C.O_RDONLY | (C.O_NONBLOCK ?? 0) | (C.O_NOFOLLOW ?? 0)); } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') { let st = null; try { st = fs.lstatSync(file); } catch { return false; } throw new Unreadable(st.isSymbolicLink() ? 'is a symlink (a board is never read through a link)' : `cannot be opened (${e.code})`); }
    if (e.code === 'ELOOP' || e.code === 'EMLINK' || e.code === 'EFTYPE') throw new Unreadable('is a symlink (a board is never read through a link)');
    throw new Unreadable(`cannot be opened (${e.code || e.message})`);
  }
  let st;
  try { st = fs.fstatSync(fd); } catch (e) { fs.closeSync(fd); throw new Unreadable(`cannot be read (${e.code || e.message})`); }
  // No O_NOFOLLOW on this platform: refuse a link by lstat (best effort).
  if (!C.O_NOFOLLOW) { try { if (fs.lstatSync(file).isSymbolicLink()) { fs.closeSync(fd); throw new Unreadable('is a symlink (a board is never read through a link)'); } } catch (e) { if (e instanceof Unreadable) throw e; } }
  if (!st.isFile()) { fs.closeSync(fd); throw new Unreadable(`is ${KIND(st)}, not a regular file`); }
  if (st.size > cap) { fs.closeSync(fd); throw new Unreadable(`is ${st.size} bytes, over the ${cap}-byte limit`); }
  return fd;
}
// True when `file` is present as a regular file; false when absent; throws Unreadable for anything else.
export function regularFile(file, cap = BOARD_CAP) { const fd = openRegular(file, cap); if (fd === false) return false; fs.closeSync(fd); return true; }
export function readRegular(file, cap = BOARD_CAP) {
  const fd = openRegular(file, cap); if (fd === false) return null;
  try {
    const chunks = []; let total = 0; const buf = Buffer.alloc(1 << 16);
    for (;;) {
      let n;
      try { n = fs.readSync(fd, buf, 0, buf.length, null); } catch (e) { if (e.code === 'EAGAIN') throw new Unreadable('cannot be read without blocking'); throw new Unreadable(`cannot be read (${e.code || e.message})`); }
      if (n === 0) break;
      total += n; if (total > cap) throw new Unreadable(`grew past the ${cap}-byte limit while being read`);
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { fs.closeSync(fd); }
}
// Present at all (lstat): a dangling symlink, a FIFO or a device counts as present (existsSync would follow the link).
export const present = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

// ---------- card format (same as init-it's ledger.mjs; pinned by both test suites) ----------
function stripComment(v) {
  let depth = 0; let q = null;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '[') depth++; else if (c === ']') depth = Math.max(0, depth - 1);
    else if (c === '#' && depth === 0 && i > 0 && /\s/.test(v[i - 1])) return v.slice(0, i).trimEnd();
  }
  return v;
}
export function parseCard(text) {
  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  const fields = {}; const order = [];
  if (lines[0]?.trim() !== '---') return { fields, order, body: lines.join('\n'), ok: false };
  let end = -1; for (let i = 1; i < lines.length; i++) if (lines[i].trim() === '---') { end = i; break; }
  if (end < 0) return { fields, order, body: lines.join('\n'), ok: false };
  for (let i = 1; i < end; i++) {
    const c = lines[i].indexOf(':'); if (c <= 0) continue;
    const k = lines[i].slice(0, c).trim(); if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(k)) continue;
    if (!(k in fields)) order.push(k);
    fields[k] = stripComment(lines[i].slice(c + 1).trim());
  }
  return { fields, order, body: lines.slice(end + 1).join('\n'), ok: true };
}
export function parseList(v) {
  if (v == null) return null; const s = String(v).trim();
  if (s === '' || s === '[]') return [];
  const inner = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s;
  return inner.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}
const yamlList = (xs) => `[${xs.join(', ')}]`;
const cell = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|').trim();
function splitCells(line) {
  const t = line.trim(); if (!t.startsWith('|')) return null;
  const out = []; let cur = '';
  for (let i = 1; i < t.length; i++) { const ch = t[i]; if (ch === '\\' && t[i + 1] === '|') { cur += '\\|'; i++; continue; } if (ch === '|') { out.push(cur.trim()); cur = ''; continue; } cur += ch; }
  if (cur.trim() !== '') out.push(cur.trim());
  return out;
}
const HDR8 = '| date | alias | project | impl | session | status | tags | summary |';
const SEP8 = '|---|---|---|---|---|---|---|---|';
const isSep = (l) => /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(l);
function headerAt(lines) {
  let first = null; // prefer a table that already has the Impl column anywhere in the file
  for (let i = 0; i < lines.length; i++) {
    const c = splitCells(lines[i] || ''); if (!c || !isSep(lines[i + 1] || '')) continue;
    const low = c.map((x) => x.toLowerCase());
    if (low.includes('date') && low.includes('session')) { if (low.includes('impl')) return { i, impl: true }; if (!first) first = { i, impl: false }; }
  }
  return first;
}
// A row belongs to a card only when its session cell (first cell that is exactly one link) points at it;
// a summary that quotes another card's link never matches (INIT-08).
function rowLinksTo(line, link) {
  const cells = splitCells(line); if (!cells) return false;
  const c = cells.find((x) => /^\[[^\]]*\]\([^()\s]+\)$/.test(x)); if (!c) return false;
  const t = /\]\(([^()\s]+)\)$/.exec(c)[1];
  return t === link || t.endsWith(`/${link}`);
}
// r: {date, alias, project, impl (string|null), session, link, status, tags, summary}
function upsertIndex(text, r) {
  const row8 = `| ${cell(r.date)} | ${cell(r.alias)} | ${cell(r.project)} | ${cell(r.impl ?? '')} | [${cell(r.session)}](${r.link}) | ${cell(r.status)} | ${cell(r.tags)} | ${cell(r.summary)} |`;
  const row7 = `| ${cell(r.date)} | ${cell(r.alias)} | ${cell(r.project)} | [${cell(r.session)}](${r.link}) | ${cell(r.status)} | ${cell(r.tags)} | ${cell(r.summary)} |`;
  if (text == null || text.trim() === '') {
    return r.impl == null
      ? `# Session history (${r.project})\n\n| date | alias | project | session | status | tags | summary |\n|---|---|---|---|---|---|---|\n${row7}\n`
      : `# Session history (${r.project})\n\n${HDR8}\n${SEP8}\n${row8}\n`;
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (rowLinksTo(l, r.link)) {
      // Replace in place, keeping the row's own layout: 8 cells stay 8, a legacy 7-cell row stays 7 unless an impl must be shown.
      const n = (splitCells(l) || []).length;
      lines[i] = n >= 8 || r.impl ? row8 : row7;
      return { text: lines.join(eol), replaced: true };
    }
  }
  const h = headerAt(lines);
  if (!h) return { text: `${text}${text.endsWith('\n') ? '' : eol}${eol}${HDR8}${eol}${SEP8}${eol}${row8}${eol}`, replaced: false };
  if (h.impl) lines.splice(h.i + 2, 0, row8);
  else if (r.impl == null) lines.splice(h.i + 2, 0, row7); // exactly as before init-it
  else lines.splice(h.i, 0, HDR8, SEP8, row8, '');
  return { text: lines.join(eol), replaced: false };
}

// ---------- fs helpers ----------
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function withLockSync(lock, fn, timeoutMs = 8000) {
  const start = Date.now(); let delay = 5;
  for (;;) {
    try { const fd = fs.openSync(lock, 'wx'); fs.writeSync(fd, `${process.pid} ${Date.now()}\n`); fs.closeSync(fd); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let seen = null; let dead = false; let age = 0;
      try { age = Date.now() - fs.statSync(lock).mtimeMs; seen = fs.readFileSync(lock, 'utf8'); const pid = parseInt(seen, 10); if (pid > 0 && pid !== process.pid) { try { process.kill(pid, 0); } catch (k) { dead = k.code === 'ESRCH'; } } } catch { continue; }
      if (age > 30000 || dead) {
        const grave = `${lock}.${process.pid}.${Date.now()}.stale`;
        try { fs.renameSync(lock, grave); } catch { continue; }
        let moved = null; try { moved = fs.readFileSync(grave, 'utf8'); } catch { /* gone */ }
        if (moved !== seen) { try { fs.linkSync(grave, lock); } catch { /* re-taken */ } }
        try { fs.unlinkSync(grave); } catch { /* gone */ }
        continue;
      }
      if (Date.now() - start > timeoutMs) throw new Fail(`could not acquire lock ${lock}`, 3);
      sleepSync(delay + Math.floor(Math.random() * delay)); delay = Math.min(delay * 2, 100);
    }
  }
  try { return fn(); } finally { try { fs.unlinkSync(lock); } catch { /* gone */ } }
}
function writeAtomicText(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  // Under the ledger lock: drop `<file>.<pid>.tmp` left by a writer killed before its rename (INIT-08).
  try {
    const base = path.basename(file);
    for (const n of fs.readdirSync(path.dirname(file))) {
      if (!n.startsWith(`${base}.`) || !n.endsWith('.tmp')) continue;
      const pid = Number(n.slice(base.length + 1, -4));
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
      let dead = false; try { process.kill(pid, 0); } catch (k) { dead = k.code === 'ESRCH'; }
      if (dead) { try { fs.unlinkSync(path.join(path.dirname(file), n)); } catch { /* gone */ } }
    }
  } catch { /* best effort */ }
  try { fs.unlinkSync(tmp); } catch { /* absent */ }
  const fd = fs.openSync(tmp, 'wx');
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if (process.env.LEDGER_CARD_TEST_CRASH === 'after-tmp') process.exit(137); // test-only hook
  fs.renameSync(tmp, file);
}
function implsDirOf(root) {
  for (const d of ['docs/implementations', 'docs/implementation']) { const p = path.join(root, d); try { if (fs.statSync(p).isDirectory()) return p; } catch { /* next */ } }
  return null;
}
function implDir(root, name) {
  const base = implsDirOf(root); if (!base || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
  for (const p of [path.join(base, name), path.join(base, '0-done', name)]) { try { if (fs.statSync(p).isDirectory()) return { dir: p, done: p.includes(`${path.sep}0-done${path.sep}`) }; } catch { /* next */ } }
  return null;
}

// ---------- status-write (by path, the single writer) ----------
const verNum = (v) => v.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
const cmpVer = (a, b) => { const x = verNum(a); const y = verNum(b); for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
export function resolveStatusWrite(env = process.env) {
  if (env.DOIT_STATUS_WRITE) { if (fs.existsSync(env.DOIT_STATUS_WRITE)) return env.DOIT_STATUS_WRITE; throw new Fail(`DOIT_STATUS_WRITE points at a missing file: ${env.DOIT_STATUS_WRITE}`, 4); }
  const home = env.HOME || os.homedir();
  const found = [];
  for (const cache of [...new Set([env.CLAUDE_CONFIG_DIR, path.join(home, '.claude')].filter(Boolean).map((d) => path.join(d, 'plugins', 'cache')))]) {
    let mkts = []; try { mkts = fs.readdirSync(cache); } catch { continue; }
    for (const m of mkts) { const b = path.join(cache, m, 'build-it'); let vs = []; try { vs = fs.readdirSync(b); } catch { continue; } for (const v of vs) { const p = path.join(b, v, 'scripts', 'status', 'status-write.mjs'); if (fs.existsSync(p)) found.push({ v, p }); } }
  }
  if (found.length) return found.sort((a, b) => cmpVer(a.v, b.v)).pop().p;
  // Last: a status-write.mjs on PATH (no developer checkout path is guessed).
  for (const d of String(env.PATH || '').split(path.delimiter).filter(Boolean)) { const p = path.join(d, 'status-write.mjs'); if (fs.existsSync(p)) return p; }
  throw new Fail('status-write.mjs not found (install build-it, set DOIT_STATUS_WRITE, or put status-write.mjs on PATH)', 4);
}
const writer = (w, args, cwd) => spawnSync(process.execPath, [w, ...args], { encoding: 'utf8', cwd });

// ---------- implementation derivation (no git command: reads .git/HEAD and the build state folder) ----------
// The build state folder comes from the do-it-paths resolver: .do-it/build/state, or the legacy .taskstate of a
// checkout that was not migrated (one notice per run through `notices`).
export function deriveImplementations(root, notices = null, env = process.env) {
  const base = implsDirOf(root); if (!base) return [];
  const names = new Set();
  for (const sub of ['', '0-done']) { try { for (const e of fs.readdirSync(path.join(base, sub), { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== '0-done' && e.name !== '1-backlog') names.add(e.name); } catch { /* none */ } }
  const out = new Set();
  try {
    const st = stageDirActive('build', { kind: 'state', project: root, cwd: root, env });
    const t = fs.readFileSync(path.join(st.dir, 'implementation'), 'utf8');
    if (st.legacy && notices && !notices.some((n) => n.startsWith('legacy folder'))) notices.push(`legacy folder ${st.dir} in use — run do-it migrate`);
    for (const n of parseList(t.trim()) || []) if (names.has(n)) out.add(n);
  } catch { /* absent */ }
  try {
    let gitDir = path.join(root, '.git');
    if (fs.statSync(gitDir).isFile()) { const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(gitDir, 'utf8')); if (m) gitDir = path.resolve(root, m[1].trim()); }
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8');
    const m = /^ref:\s*refs\/heads\/(.+)$/m.exec(head);
    if (m) for (const seg of m[1].trim().split('/')) if (names.has(seg)) out.add(seg);
  } catch { /* not a repo / detached */ }
  return [...out];
}

// ---------- find the open card ----------
// Open = outcome `open` (x-conclude-it-outcome, or the `status: open` of a card written before 2.4.0). A card matches
// by session_id, or by x-do-it-run when the run id is known (a do-it stub card).
const isOpen = (f) => outcomeOf({ status: unq(f.status), [OUTCOME_KEY]: unq(f[OUTCOME_KEY]) }) === 'open';
function findOpen(hist, sid, runId) {
  const bySid = nonEmpty(sid) && sid !== 'unknown';
  if (!bySid && !nonEmpty(runId)) return null;
  let dirs = []; try { dirs = fs.readdirSync(hist, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')); } catch { return null; }
  for (const d of dirs) {
    let fl = []; try { fl = fs.readdirSync(path.join(hist, d.name)).filter((f) => f.endsWith('.md')); } catch { continue; }
    for (const f of fl) {
      const p = path.join(hist, d.name, f); let c;
      try { c = parseCard(fs.readFileSync(p, 'utf8')); } catch { continue; }
      if (c.ok && isOpen(c.fields) && ((bySid && unq(c.fields.session_id) === sid) || (nonEmpty(runId) && unq(c.fields['x-do-it-run']) === runId))) return { path: p, alias: d.name, file: f, card: c };
    }
  }
  return null;
}

function renderCard(order, fields, body) {
  // One line per header value: a newline in a value (tags, ids) would forge another field (INIT-08).
  const head = ['---', ...order.filter((k) => fields[k] != null).map((k) => `${k}: ${String(fields[k]).replace(/[\r\n]+/g, ' ')}`), '---'];
  return `${head.join('\n')}\n${body.replace(/^\n+/, '').replace(/\s+$/, '')}\n`;
}

const unq = (v) => { if (v == null) return null; const t = String(v).trim(); if (/^".*"$/.test(t)) { try { return JSON.parse(t); } catch { return t.slice(1, -1); } } return /^'.*'$/.test(t) ? t.slice(1, -1).replace(/''/g, "'") : t; };
// One ledger's index, decided per folder like a stage folder (CONTRACT 5): index.md present -> OKF bullet + log.md
// entry; only a legacy INDEX.md (exact name: a case-insensitive disk also answers to index.md) -> the table row, as
// before, plus a notice; neither -> a new OKF index.md + log.md.
function writeIndex(dir, e, warn) {
  const out = []; const link = `${e.alias}/${e.file}`;
  const mode = indexMode(dir);
  if (mode === 'legacy') {
    const idxFile = path.join(dir, 'INDEX.md');
    const u = upsertIndex(fs.readFileSync(idxFile, 'utf8'), { date: e.date, alias: e.alias, project: e.project, impl: e.impl, session: e.session, link, status: e.status, tags: e.tags, summary: e.description });
    writeAtomicText(idxFile, u.text);
    out.push(u.replaced ? 'INDEX row updated in place' : 'INDEX row added');
    warn.push(`notice: legacy INDEX.md in use in ${dir} — convert it once with ledger.mjs convert (do-it migrate runs it)`);
    return out;
  }
  const idxFile = path.join(dir, 'index.md'); const logFile = path.join(dir, 'log.md');
  const has = exactNames(dir);
  const it = has.has('index.md') ? fs.readFileSync(idxFile, 'utf8') : null;
  const lt = has.has('log.md') ? fs.readFileSync(logFile, 'utf8') : null;
  const ni = upsertIndexBullet(it, { date: e.date, title: e.title || e.session, link, description: e.description }, defaultIndexMeta(e.project));
  if (ni !== it) { writeAtomicText(idxFile, ni); out.push(it == null ? 'index.md created' : 'index.md bullet written'); }
  const nl = addLogEntry(lt, { date: e.logDate, title: e.title || e.session, link, alias: e.alias, outcome: e.status });
  if (nl !== lt) { writeAtomicText(logFile, nl); out.push('log.md entry added'); }
  return out;
}

// Rewrites an existing card: top-level key spans (a key line plus its indented / list continuation lines and any
// stray line under it) are kept verbatim unless the key is in `set` (one new line) or `drop`. New keys go where the
// profile puts them: type/title/description first, the outcome where status was, implementation after the outcome,
// concluded_at before tags, generated and x-do-it-run last. The body is replaced; the file's line ending is kept and
// a byte-order mark is dropped (OKF: the file starts with ---). Values are single lines (a newline cannot forge a key).
function editCard(text, set, drop, body) {
  const v = frontmatterView(text);
  const eol = v.eol; const flat = (x) => String(x).replace(/[\r\n]+/g, ' ');
  const line = (k) => `${k}: ${flat(set.get(k))}`;
  const spans = []; let head = [];
  if (v.fm) {
    for (let i = 1; i < v.end; i++) {
      const raw = v.lines[i].replace(/\r?\n$/, '');
      const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:/.exec(raw);
      if (m) spans.push({ key: m[1], lines: [raw] });
      else if (spans.length) spans[spans.length - 1].lines.push(raw);
      else head.push(raw);
    }
  }
  // A replaced or dropped key loses its own value lines (indented or `- ` items); a stray unindented line that only
  // happened to sit under it is kept where it was.
  const strays = (sp) => sp.lines.slice(1).filter((l) => l.trim() !== '' && !/^[\s-]/.test(l));
  let out = spans.flatMap((sp) => {
    if (drop.includes(sp.key)) { const r = strays(sp); return [{ key: `@${sp.key}`, lines: [] }, ...(r.length ? [{ key: '', lines: r }] : [])]; }
    if (set.has(sp.key)) { const r = strays(sp); return [{ key: sp.key, lines: [line(sp.key)], src: sp }, ...(r.length ? [{ key: '', lines: r }] : [])]; }
    return [{ ...sp, src: sp }];
  });
  // a duplicate key (hand-edited card) keeps only its first span once conclude-it owns the key
  out = out.filter((x, i) => !set.has(x.key) || out.findIndex((y) => y.key === x.key) === i);
  const has = (k) => out.some((x) => x.key === k);
  const ins = (k, at) => { if (set.has(k) && !has(k)) out.splice(Math.max(0, Math.min(at, out.length)), 0, { key: k, lines: [line(k)] }); };
  const idx = (k) => out.findIndex((x) => x.key === k);
  { const at = out.findIndex((x) => x.key === '@status'); ins(OUTCOME_KEY, at >= 0 ? at : out.length); }
  out = out.filter((x) => !x.key.startsWith('@'));
  ins('implementation', idx(OUTCOME_KEY) + 1);
  ins('concluded_at', idx('tags') >= 0 ? idx('tags') : out.length);
  for (const k of ['type', 'title', 'description']) if (set.has(k) && !has(k)) { const after = ['type', 'title'].slice(0, ['type', 'title', 'description'].indexOf(k)).map(idx).filter((n) => n >= 0); ins(k, after.length ? Math.max(...after) + 1 : 0); }
  ins('generated', out.length); ins('x-do-it-run', out.length);
  const fm = ['---', ...head, ...out.flatMap((x) => x.lines), '---'];
  const b = body.replace(/^\n+/, '').replace(/\s+$/, '');
  return `${fm.join(eol)}${eol}${eol === '\r\n' ? b.replace(/\r?\n/g, '\r\n') : b}${eol}`;
}

// ---------- upgrade ----------
export function upgrade(flags, env = process.env) {
  const out = []; const warn = [];
  const root = path.resolve(flags.repo || process.cwd());
  const status = nonEmpty(flags.outcome) ? flags.outcome : flags.status; // the family outcome (x-conclude-it-outcome)
  if (!['concluded', 'shipped'].includes(status)) throw new Fail('--status must be concluded or shipped', 2);
  if (!nonEmpty(flags['body-file'])) throw new Fail('--body-file <card body markdown> is required', 2);
  let body; try { body = fs.readFileSync(flags['body-file'], 'utf8'); } catch (e) { throw new Fail(`cannot read --body-file: ${e.message}`, 2); }
  const sid = nonEmpty(flags['session-id']) ? flags['session-id'] : (nonEmpty(env.CLAUDE_CODE_SESSION_ID) ? env.CLAUDE_CODE_SESSION_ID : 'unknown');
  const runId = nonEmpty(flags['do-it-run']) ? flags['do-it-run'] : (nonEmpty(env.DO_IT_RUN_ID) ? env.DO_IT_RUN_ID : null);
  if (runId && /[\r\n]/.test(runId)) throw new Fail('unsafe --do-it-run', 2);
  const hist = ledgerDir({ project: root, cwd: root, env });
  const explicitImpl = nonEmpty(flags.implementation) ? parseList(flags.implementation) : [];
  const derived = deriveImplementations(root, warn, env);
  const date0 = flags.date || new Date().toISOString().slice(0, 10);
  const summary = (nonEmpty(flags.summary) ? flags.summary : (body.split('\n').find((l) => l.trim()) || '').replace(/\*\*[^*]+:\*\*\s*/, '').slice(0, 160)).replace(/[\r\n]+/g, ' ').trim();
  const gen = `{ by: ${yq(generatedBy())}, at: ${yq(isoNow())} }`;
  let result;
  fs.mkdirSync(hist, { recursive: true });
  withLockSync(path.join(hist, '.ledger.lock'), () => {
    const hit = findOpen(hist, sid, runId);
    let cardPath; let alias; let file; let fields; let order; let impl;
    let hitText = null;
    if (hit) {
      ({ alias, file } = hit); cardPath = hit.path;
      fields = { ...hit.card.fields };
      const prev = parseList(unq(fields.implementation)) || [];
      impl = [...new Set([...prev, ...explicitImpl, ...derived])];
      // Line-level edit of the open card (an /init-it card or a do-it stub): only the keys conclude-it owns change;
      // every other top-level key keeps its lines, nested blocks (sources:, block-style generated:) included.
      // OKF: the outcome is x-conclude-it-outcome; a closed card has no status (absent = stable). A do-it stub's
      // `status: draft` and an /init-it card's `status: open` both go; any other OKF status (deprecated) stays.
      const st = unq(fields.status);
      const set = new Map([[OUTCOME_KEY, status], ['implementation', yamlList(impl)], ['concluded_at', isoNow()], ['generated', gen]]);
      if (nonEmpty(flags.tags)) set.set('tags', yamlList(parseList(flags.tags)));
      if (!nonEmpty(unq(fields.type))) set.set('type', CARD_TYPE);
      if (nonEmpty(flags.title) || !nonEmpty(unq(fields.title))) set.set('title', yq(nonEmpty(flags.title) ? flags.title : unq(fields.session) || file.replace(/\.md$/, '')));
      if (summary && (nonEmpty(flags.summary) || !nonEmpty(unq(fields.description)))) set.set('description', yq(summary));
      if (runId && !nonEmpty(unq(fields['x-do-it-run']))) set.set('x-do-it-run', /^[A-Za-z0-9._:-]+$/.test(runId) ? runId : yq(runId));
      const drop = st != null && (!OKF_STATUS.has(st) || st === 'draft') ? ['status'] : [];
      hitText = { raw: fs.readFileSync(cardPath, 'utf8'), set, drop };
      out.push(`upgraded open card in place: ${path.relative(root, cardPath)}`);
    } else {
      for (const k of ['alias', 'session']) if (!nonEmpty(flags[k])) throw new Fail(`no open card for session ${sid}; --${k} is required to write a new card`, 2);
      alias = flags.alias; if (!/^[A-Za-z0-9_-]+$/.test(alias)) throw new Fail(`unsafe alias "${alias}"`, 2);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(flags.session)) throw new Fail(`unsafe session name "${flags.session}"`, 2);
      // Never clobber another session's card that has the same date and name: suffix -2, -3, ... like init-it.
      // The same session re-running conclude (same id, not unknown) rewrites its own card.
      const stem = `${date0}--${flags.session}`; file = `${stem}.md`;
      for (let n = 2; ; n++) {
        let other = null; try { other = parseCard(fs.readFileSync(path.join(hist, alias, file), 'utf8')); } catch { break; }
        if (sid !== 'unknown' && other.fields.session_id === sid) break;
        if (sid === 'unknown' && other.fields.session_id === 'unknown' && isOpen(other.fields)) break; // init-it's unknown-id open card

        file = `${stem}-${n}.md`;
      }
      cardPath = path.join(hist, alias, file);
      impl = [...new Set([...explicitImpl, ...derived])];
      order = ['type', 'title', 'description', 'session', 'alias', 'session_id', 'project', 'cwd', 'date', OUTCOME_KEY];
      fields = { type: CARD_TYPE, title: yq(nonEmpty(flags.title) ? flags.title : flags.session), description: yq(summary), session: flags.session, alias, session_id: sid, project: flags.project || path.basename(root), cwd: flags.cwd || process.cwd(), date: date0, [OUTCOME_KEY]: status };
      if (impl.length) { order.push('implementation'); fields.implementation = yamlList(impl); } // only when derivable
      order.push('tags'); fields.tags = yamlList(parseList(flags.tags || '') || []);
      order.push('generated'); fields.generated = gen;
      if (runId) { order.push('x-do-it-run'); fields['x-do-it-run'] = /^[A-Za-z0-9._:-]+$/.test(runId) ? runId : yq(runId); }
      fs.mkdirSync(path.dirname(cardPath), { recursive: true });
      out.push(`wrote card: ${path.relative(root, cardPath)}`);
    }
    // 0-done pointers (CARD-A section 5 step 4)
    let finalBody = body;
    for (const n of impl) { const d = implDir(root, n); if (d && d.done) { const rel = path.relative(root, d.dir); if (!finalBody.includes(rel)) finalBody = `${finalBody.replace(/\s+$/, '')}\n**Moved:** ${rel}\n`; } }
    const cardText = hitText ? editCard(hitText.raw, hitText.set, hitText.drop, finalBody) : renderCard(order, fields, finalBody);
    if (hitText) { const f2 = parseCard(cardText).fields; fields = { ...fields, ...f2 }; }
    writeAtomicText(cardPath, cardText);
    const entry = { date: unq(fields.date) || date0, logDate: flags.date || new Date().toISOString().slice(0, 10), alias, file, project: unq(fields.project), impl: impl.length || hit ? impl.join(', ') : null, session: unq(fields.session), title: unq(fields.title), description: nonEmpty(flags.summary) ? summary : (unq(fields.description) || summary), status, tags: (parseList(fields.tags) || []).join(', ') };
    out.push(...writeIndex(hist, entry, warn));
    result = { cardPath, impl, sid, cardText, entry };
  });
  // The vault mirror tier (when the setup declares one): same card, same index rules, its own lock.
  if (nonEmpty(flags.mirror)) {
    const m = path.resolve(flags.mirror);
    fs.mkdirSync(path.join(m, result.entry.alias), { recursive: true });
    withLockSync(path.join(m, '.ledger.lock'), () => {
      const dest = path.join(m, result.entry.alias, result.entry.file);
      writeAtomicText(dest, result.cardText);
      out.push(`mirrored card: ${dest}`, ...writeIndex(m, result.entry, warn).map((l) => `mirror: ${l}`));
    });
  }
  // ended_at (CARD-A section 5 step 3), through the writer only
  if (result.sid === 'unknown') warn.push('warning: session id unknown; ended_at not set in any status.json');
  else {
    let w = null;
    for (const n of result.impl) {
      const d = implDir(root, n); if (!d) { warn.push(`warning: implementation ${n} not found; ended_at not set`); continue; }
      const f = path.join(d.dir, 'status.json');
      let doc; try { const t = readRegular(f); if (t === null) throw new Error('missing'); doc = JSON.parse(t); if (!doc || typeof doc !== 'object') throw new Error('not an object'); } catch { warn.push(`warning: ${path.relative(root, f)} missing or invalid; ended_at not set`); continue; }
      const s = (doc.sessions || []).find((x) => x.session_id === result.sid);
      if (!s) { warn.push(`warning: session ${result.sid} not registered in ${path.relative(root, f)}; ended_at not set`); continue; }
      if (s.ended_at) continue;
      if (doc.closed === true) { warn.push(`warning: ${path.relative(root, f)} is closed; ended_at left as is`); continue; }
      w = w || resolveStatusWrite(env);
      const r = writer(w, ['session', 'end', '--session-id', result.sid, '--by', 'conclude-it', '--file', f], root);
      if (r.status !== 0) warn.push(`warning: session end refused for ${n}: ${(r.stderr || '').trim()}`);
      else out.push(`ended_at set on ${n}`);
    }
  }
  return { out, warn, ...result };
}

// ---------- close (all verified, or an owner note; then move to 0-done, or close in place when already there) ----------
// Outcomes (CONTRACT 3.3): CLOSED_MOVED, CLOSED_IN_PLACE (package already in 0-done/), REJECTED (unverified, no note),
// PARTIAL_FAILED (board frozen, folder not moved: re-run close to complete the move).
// --dir <package dir> may replace --impl for a package outside docs/implementation(s)/.
function locatePackage(root, flags) {
  if (nonEmpty(flags.dir)) {
    const dir = path.resolve(root, flags.dir);
    return { dir, name: path.basename(dir), done: path.basename(path.dirname(dir)) === '0-done' };
  }
  const name = flags.impl;
  if (!nonEmpty(name)) throw new Fail('--impl <name> (or --dir <package dir>) is required', 2);
  const d = implDir(root, name);
  if (!d) throw new Fail(`no status.json for implementation ${name}`, 2);
  return { dir: d.dir, name, done: d.done };
}
export function close(flags, env = process.env) {
  const out = [];
  const root = path.resolve(flags.repo || process.cwd());
  const pkg = locatePackage(root, flags);
  const file = path.join(pkg.dir, 'status.json');
  if (!present(file)) throw new Fail(`no status.json for implementation ${pkg.name}`, 2);
  // CP-03 R6: the board is read only as a regular file (a FIFO or a /dev symlink must not hang the close).
  const readDoc = () => {
    let text; try { text = readRegular(file); } catch (e) { if (e instanceof Unreadable) throw new Fail(`REJECTED: close refused: unreadable board: ${file} ${e.message}; nothing moved`, 1); throw e; }
    if (text === null) throw new Fail(`no status.json for implementation ${pkg.name}`, 2);
    try { const j = JSON.parse(text); if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('not a JSON object'); return j; } catch (e) { throw new Fail(`invalid JSON in ${file}: ${e.message}`, 1); }
  };
  const doc = readDoc();
  const note = nonEmpty(flags['owner-note']) ? flags['owner-note'] : null;
  const target = path.join(path.dirname(pkg.dir), '0-done', pkg.name);
  const w = () => resolveStatusWrite(env);
  if (doc.closed === true) {
    if (pkg.done) throw new Fail(`close refused: ${pkg.name} is already closed`, 1);
    // PARTIAL_FAILED from an earlier run: the board is frozen, only the move is left. status-write completes it
    // without a second close entry.
    if (fs.existsSync(target)) throw new Fail('close --move refused: 0-done target already exists', 1);
    const r = writer(w(), ['close', '--by', 'conclude-it', '--move', '--file', file], root);
    // status-write resumes only a freeze it recorded itself (CP-03 A1-H1). A closed flag it cannot prove (set by
    // hand, or the board edited after the freeze) is tampering, not a PARTIAL_FAILED: REJECTED, nothing moved.
    if (r.status !== 0 && /tampered/.test(r.stderr || '')) throw new Fail(`REJECTED: close refused: ${pkg.name} is marked closed but status-write did not record that freeze (tampered?): ${(r.stderr || '').trim()}; reopen it with a note and close it through the guard`, 1);
    if (r.status !== 0) throw new Fail(`PARTIAL_FAILED: board closed, folder not moved; resume refused: ${(r.stderr || '').trim()}`, r.status === 3 ? 3 : 1);
    out.push((r.stdout || '').trim() || 'closed');
    out.push(`CLOSED_MOVED ${path.relative(root, target)}`);
    return { out, moved: target, outcome: 'CLOSED_MOVED' };
  }
  const tasks = (doc.waves || []).flatMap((x) => x.tasks || []);
  const open = tasks.filter((t) => t.status !== 'verified');
  // Pre-check before ANY write, so a refused close leaves sessions and the board byte-identical.
  if (!tasks.length && !note) throw new Fail(`REJECTED: close refused: ${pkg.name} has no tasks on its board, so nothing is verified; pass --owner-note to close it knowingly`, 1);
  if (open.length && !note) throw new Fail(`REJECTED: close refused: ${open.length} task(s) not verified (${open.map((t) => t.id).join(', ')}); pass --owner-note to override`, 1);
  if (!pkg.done && fs.existsSync(target)) throw new Fail('close --move refused: 0-done target already exists', 1);
  const sw = w();
  for (const s of (doc.sessions || []).filter((x) => !x.ended_at)) {
    const r = writer(sw, ['session', 'end', '--session-id', s.session_id, '--by', 'conclude-it', '--file', file], root);
    if (r.status !== 0) throw new Fail(`session end refused for ${s.session_id}: ${(r.stderr || '').trim()}; close not attempted`, r.status === 3 ? 3 : 1);
    out.push(`session end ${s.session_id}`);
  }
  // A package already in 0-done/ is closed in place (no --move); anything else takes the guarded close with --move.
  const args = ['close', '--by', 'conclude-it', '--file', file];
  if (!pkg.done) args.push('--move');
  if (note) args.push('--owner-note', note);
  const r = writer(sw, args, root);
  if (r.status !== 0) {
    let frozenNow = false; try { frozenNow = readDoc().closed === true; } catch { /* unreadable */ }
    if (!pkg.done && frozenNow && fs.existsSync(pkg.dir)) throw new Fail(`PARTIAL_FAILED: board closed, folder not moved (${(r.stderr || r.signal || '').toString().trim()}); re-run close to complete the move`, 1);
    throw new Fail(`status-write close refused: ${(r.stderr || '').trim()}`, r.status === 3 ? 3 : 1);
  }
  out.push((r.stdout || '').trim() || 'closed');
  if (pkg.done) { out.push(`CLOSED_IN_PLACE ${path.relative(root, pkg.dir)}`); return { out, moved: null, outcome: 'CLOSED_IN_PLACE' }; }
  out.push(`CLOSED_MOVED ${path.relative(root, target)}`);
  return { out, moved: target, outcome: 'CLOSED_MOVED' };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  try {
    const { pos, flags } = parseArgs(argv);
    const cmd = pos[0];
    const r = cmd === 'upgrade' ? upgrade(flags, env) : cmd === 'close' ? close(flags, env) : null;
    if (!r) throw new Fail('usage: ledger-card upgrade|close ... (see header of ledger-card.mjs)', 2);
    for (const l of r.warn || []) process.stderr.write(`ledger-card: ${l}\n`);
    for (const l of r.out) process.stdout.write(`${l}\n`);
    return 0;
  } catch (e) {
    if (e instanceof Fail) { process.stderr.write(`ledger-card: ${e.message}\n`); return e.exitCode; }
    process.stderr.write(`ledger-card: error: ${e.stack || e.message}\n`); return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
