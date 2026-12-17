#!/usr/bin/env node
// ledger.mjs - the session-history ledger as an OKF v0.3 bundle (do-it one-home CONTRACT section 8).
// Zero dependencies, Node 18+. No network. Authored by DevOtts (https://github.com/DevOtts).
//
//   node ledger.mjs convert [--dry-run] [--repair] [--root PROJECT | --ledger DIR] [--json]
//
// convert (one-time, idempotent; do-it migrate calls it, or calls convert() from this module):
//   1. Every existing card gets `type: Session Card` and `title` (first `# ` heading, else `session`, else the file
//      name), inserted right after the opening `---`. A card without frontmatter gets a block with just those two
//      keys. A `status` value that is not an OKF lifecycle value (draft | stable | deprecated) is renamed in place
//      to `x-conclude-it-outcome` (the value text is kept; a plain value YAML would reject or cut at " #" is quoted).
//      Every other line and the body stay byte-identical; a byte-order mark before the opening `---` is dropped
//      (OKF: the file starts with the `---` line).
//   2. INDEX.md becomes index.md (bundle-root frontmatter, one `# YYYY-MM` section per month, newest first, one
//      bullet per card) and log.md (`## YYYY-MM-DD`, newest first). INDEX.md rows are table rows AND list items
//      (`- YYYY-MM-DD · [name](alias/file.md) — summary` and its variants); every row link is rewritten relative to
//      the ledger folder (`.agents/history/X`, `./X`, an absolute path inside it -> `X`). Two rows for one card are
//      merged and reported; a row whose link reaches no card keeps its link and is reported; no other row is dropped.
//      Cards with no row get a bullet too. The description is the prose before the first table or list, never a row.
//      On a case-insensitive filesystem INDEX.md -> index.md goes through a temp name (git mv when tracked).
//   --repair: index.md is already OKF (written by 2.4.0 from a prefixed or list-format INDEX.md). Rebuilds index.md
//      from its own bullets, the rows left in its Notes, a list-shaped description, and the cards (links normalised,
//      one bullet per card, list items out of Notes, description reset), and fixes log.md the same way (links
//      normalised, one entry per card). Idempotent; with --dry-run it writes nothing. With only an INDEX.md (no
//      index.md yet) --repair is the plain convert.
//   --root PROJECT: the ledger is ledgerDir(PROJECT) (<main checkout>/.agents/history). --ledger DIR: the bundle root
//   itself (use it for the vault mirror tier). --dry-run writes nothing (no lock, no temp file, no folder).
// Exit codes: 0 ok (or nothing to do) | 1 refused (problems listed, nothing written) | 2 usage.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ledgerDir } from '../../../lib/do-it-paths.mjs';

export const CARD_TYPE = 'Session Card';
export const OKF_STATUS = new Set(['draft', 'stable', 'deprecated']);
export const OUTCOME_KEY = 'x-conclude-it-outcome';
const RESERVED = new Set(['index.md', 'log.md', 'readme.md', 'agents.md', 'claude.md', 'contributing.md', 'changelog.md']);
const DATED = /^\d{4}-\d{2}-\d{2}--.+\.md$/;
const DATE = /^(\d{4}-\d{2}-\d{2})/;

class Fail extends Error { constructor(m, code = 1) { super(m); this.exitCode = code; } }

// ---------- plugin version (generated.by) ----------
export function pluginVersion() {
  try {
    const p = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.claude-plugin', 'plugin.json');
    return JSON.parse(fs.readFileSync(p, 'utf8')).version || '0.0.0';
  } catch { return '0.0.0'; }
}
export const generatedBy = () => `conclude-it/${pluginVersion()}`;
export const isoNow = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
// A YAML 1.2 double-quoted scalar (JSON strings are valid YAML double-quoted scalars). Newlines are flattened.
export const yq = (s) => JSON.stringify(String(s ?? '').replace(/[\r\n]+/g, ' ').trim());

// The OKF frontmatter profile (CONTRACT 7) for a Markdown file conclude-it generates (closeouts, debrief notes, the
// conclude report source). runId -> x-do-it-run (env DO_IT_RUN_ID when the caller has nothing better).
export function okfHeader({ type, title, description, tags = [], sources = [], runId = null, extra = {} }, env = process.env) {
  const L = ['---', `type: ${type}`, `title: ${yq(title)}`];
  if (description) L.push(`description: ${yq(description)}`);
  L.push(`tags: [${tags.map((t) => String(t).replace(/[^A-Za-z0-9._-]/g, '-')).join(', ')}]`);
  L.push(`generated: { by: ${yq(generatedBy())}, at: ${yq(isoNow())} }`);
  if (sources.length) { L.push('sources:'); for (const x of sources) L.push(`  - { id: ${yq(x.id)}, resource: ${yq(x.resource)} }`); }
  for (const [k, v] of Object.entries(extra)) if (v != null) L.push(`${k}: ${yq(v)}`);
  const run = runId || env.DO_IT_RUN_ID;
  if (run) L.push(`x-do-it-run: ${yq(run)}`);
  L.push('---', '');
  return L.join('\n');
}

// ---------- byte-preserving frontmatter view ----------
// Splits a file into its lines WITH their line endings, so an edit can touch single lines and keep every other byte.
function splitKeep(text) { const out = []; const re = /[^\n]*\n|[^\n]+$/g; let m; while ((m = re.exec(text))) { if (m[0] === '') break; out.push(m[0]); } return out; }
const bare = (l) => l.replace(/\r?\n$/, '');
export function frontmatterView(text) {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const lines = splitKeep(text.slice(bom.length));
  const eol = (lines[0] && /\r\n$/.test(lines[0])) ? '\r\n' : '\n';
  if (!lines.length || bare(lines[0]).trim() !== '---') return { bom, lines, eol, fm: false };
  let end = -1; for (let i = 1; i < lines.length; i++) if (bare(lines[i]).trim() === '---') { end = i; break; }
  if (end < 0) return { bom, lines, eol, fm: false, unterminated: true };
  const keys = new Map(); // top-level key -> line index (first occurrence)
  for (let i = 1; i < end; i++) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/.exec(bare(lines[i]));
    if (m && !keys.has(m[1])) keys.set(m[1], i);
  }
  return { bom, lines, eol, fm: true, end, keys };
}
// The plain value of a top-level key (quotes and a trailing comment removed). Null when absent.
export function fmValue(v, key) {
  if (!v.fm || !v.keys.has(key)) return null;
  let s = bare(v.lines[v.keys.get(key)]).replace(/^[^:]*:/, '').trim();
  if (/^".*"$/.test(s)) { try { return JSON.parse(s); } catch { return s.slice(1, -1); } }
  if (/^'.*'$/.test(s)) return s.slice(1, -1).replace(/''/g, "'");
  const c = s.search(/\s#/); if (c >= 0) s = s.slice(0, c).trim();
  return s;
}
// The card's outcome: x-conclude-it-outcome, else a non-OKF status (cards written before 2.4.0), else null.
export function outcomeOf(fields) {
  const o = fields[OUTCOME_KEY];
  if (o != null && String(o).trim() !== '') return String(o).trim();
  const s = fields.status == null ? '' : String(fields.status).trim();
  return s && !OKF_STATUS.has(s) ? s : null;
}
// First `# ` heading of the body, outside code fences.
export function firstHeading(v) {
  let fence = false;
  for (let i = v.fm ? v.end + 1 : 0; i < v.lines.length; i++) {
    const l = bare(v.lines[i]);
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; continue; }
    if (fence) continue;
    const m = /^#\s+(.+?)\s*#*\s*$/.exec(l);
    if (m) return m[1].trim();
  }
  return null;
}
export function cardTitle(v, file) {
  return firstHeading(v) || fmValue(v, 'session') || path.basename(file, '.md').replace(/^\d{4}-\d{2}-\d{2}--/, '');
}

// The convert edit of one card. Returns { text, changes[], conflict } (text === input when nothing changes).
export function convertCardText(text, file) {
  const v = frontmatterView(text);
  const changes = []; let conflict = null;
  if (!v.fm) {
    if (v.unterminated) return { text, changes, conflict: 'frontmatter has no closing ---; left as is' };
    const title = cardTitle(v, file);
    const head = ['---', `type: ${CARD_TYPE}`, `title: ${yq(title)}`, '---'].map((l) => l + v.eol).join('');
    return { text: head + v.lines.join(''), changes: ['+frontmatter(type,title)', ...(v.bom ? ['-bom'] : [])], conflict };
  }
  const type = fmValue(v, 'type');
  if (type && type !== CARD_TYPE) return { text, changes, conflict: `type is "${type}", not ${CARD_TYPE}; left as is` };
  const lines = [...v.lines];
  const status = fmValue(v, 'status');
  if (status != null && status !== '' && !OKF_STATUS.has(status)) {
    if (v.keys.has(OUTCOME_KEY)) conflict = `has both a non-OKF status and ${OUTCOME_KEY}; status left as is`;
    else {
      const i = v.keys.get('status');
      // The value moves as written. A plain value YAML would reject (": ") or cut at a comment (" #") is quoted
      // with its full text, so OKF readers see the whole outcome (an outcome like "merged #736" is not a comment).
      const m = /^status(\s*):(\s*)(.*?)(\r?\n)?$/.exec(lines[i]);
      const raw = m[3];
      if (!/^["'[{|>&*!]/.test(raw) && (/:\s/.test(raw) || /\s#/.test(raw))) { lines[i] = `${OUTCOME_KEY}${m[1]}:${m[2] || ' '}${yq(raw.trimEnd())}${m[4] || ''}`; changes.push(`status->${OUTCOME_KEY}(quoted)`); }
      else { lines[i] = lines[i].replace(/^status(\s*):/, `${OUTCOME_KEY}$1:`); changes.push(`status->${OUTCOME_KEY}`); }
    }
  }
  const add = []; const tags = [];
  if (!v.keys.has('type')) { add.push(`type: ${CARD_TYPE}${v.eol}`); tags.push('+type'); }
  if (!v.keys.has('title')) { add.push(`title: ${yq(cardTitle(v, file))}${v.eol}`); tags.push('+title'); }
  changes.unshift(...tags);
  // OKF: the file starts with the `---` line, so a byte-order mark in front of it goes (the only byte dropped).
  if (v.bom) changes.push('-bom');
  lines.splice(1, 0, ...add);
  return { text: changes.length ? lines.join('') : text, changes, conflict };
}

// Lines a YAML 1.2 parser will reject or read short, found by a cheap scan (no YAML parser here): an unquoted plain
// value holding ': ' fails to parse; one holding ' #' is cut at the comment. Reported, never rewritten.
export function yamlRisks(text) {
  const v = frontmatterView(text); const out = [];
  if (!v.fm) return out;
  for (let i = 1; i < v.end; i++) {
    const m = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s+(.*)$/.exec(bare(v.lines[i])); if (!m) continue;
    const val = m[2]; if (/^["'[{|>&*!]/.test(val)) continue;
    if (/:\s/.test(val)) out.push(`frontmatter line ${i + 1} (${m[1]}): unquoted value contains ": ", YAML parsers reject it`);
    else if (/\s#/.test(val) && m[1] !== 'tags') out.push(`frontmatter line ${i + 1} (${m[1]}): " #" starts a YAML comment, readers see the value cut there`);
  }
  return out;
}

// Plain fields of a card (for listing), from the byte view.
export function cardFields(text) {
  const v = frontmatterView(text); const f = {};
  if (v.fm) for (const k of v.keys.keys()) f[k] = fmValue(v, k);
  return { v, f };
}

// ---------- the INDEX.md table (legacy) ----------
export function splitCells(line) {
  const t = line.trim(); if (!t.startsWith('|')) return null;
  const out = []; let cur = '';
  for (let i = 1; i < t.length; i++) { const ch = t[i]; if (ch === '\\' && t[i + 1] === '|') { cur += '\\|'; i++; continue; } if (ch === '|') { out.push(cur.trim()); cur = ''; continue; } cur += ch; }
  if (cur.trim() !== '') out.push(cur.trim());
  return out;
}
const isSep = (l) => /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(l);
const COLS = ['date', 'alias', 'project', 'impl', 'session', 'status', 'tags', 'summary'];
const URLISH = /^[a-z][a-z0-9+.-]*:/i;
// The first Markdown link whose target is a path (not a URL). { text, target, index, end } or null.
function firstLink(s) {
  const re = /\[((?:[^\]\\]|\\.)*)\]\(([^()\s]+)\)/g; let m;
  while ((m = re.exec(s))) if (!URLISH.test(m[2])) return { text: m[1], target: m[2], index: m.index, end: m.index + m[0].length };
  return null;
}
const GENERIC_LINK_TEXT = /^(card|link|here|session|file|md)$/i;
export const LIST_ITEM = /^ {0,3}[-*+]\s+(\S.*)$/;
// An outcome written in front of a list row's summary ("concluded-shipped: ..."): one lowercase token that has a
// hyphen or is a known outcome word, then ": ". Anything else stays part of the summary.
const OUTCOME_WORDS = new Set(['concluded', 'shipped', 'done', 'closed', 'parked', 'abandoned', 'partial', 'blocked', 'open', 'merged', 'unknown', 'superseded']);
const SEP_AFTER = /^\s*(?:—|–|-|:|·)\s+/;
const SEP_INSIDE = /\s(?:—|–|-)\s/;
// One list item of a legacy index read as a row, or null when it is prose (no card link and no ISO date). Shapes:
//   - YYYY-MM-DD · [name](alias/file.md) — summary          (also " - " for " · ", "-" for "—", "*" for "-")
//   - YYYY-MM-DD · Project · [name](alias/file.md) — status-word: summary
//   - **name** (YYYY-MM-DD, project) — summary [card](alias/file.md)
export function parseListRow(line, n = 0) {
  const m = LIST_ITEM.exec(line); if (!m) return null;
  const body = m[1].trim();
  let link = firstLink(body);
  // `**name** (date) — summary [card](path)`: the generic link is the row's own; an earlier link is a quote.
  if (link && /^\*\*/.test(body)) {
    const re = /\[((?:[^\]\\]|\\.)*)\]\(([^()\s]+)\)/g; let g;
    while ((g = re.exec(body))) if (!URLISH.test(g[2]) && GENERIC_LINK_TEXT.test(g[1].trim())) { link = { text: g[1], target: g[2], index: g.index, end: g.index + g[0].length }; break; }
  }
  const dm = /(?:^|[^\d])(\d{4}-\d{2}-\d{2})(?![\d])/.exec(body);
  if (!link && !dm) return null;
  const bold = /\*\*([^*]+)\*\*/.exec(body);
  let summary = '';
  if (link) {
    const after = body.slice(link.end); const s = SEP_AFTER.exec(after);
    if (s) summary = after.slice(s[0].length);
    else { const before = body.slice(0, link.index); const k = before.search(SEP_INSIDE); if (k >= 0) summary = before.slice(k).replace(/^\s*(?:—|–|-)\s*/, ''); }
  } else { const k = body.search(SEP_INSIDE); if (k >= 0) summary = body.slice(k).replace(/^\s*(?:—|–|-)\s*/, ''); }
  summary = summary.trim();
  let outcome = '';
  const o = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*):\s+(\S.*)$/.exec(summary);
  if (o && (o[1].includes('-') || OUTCOME_WORDS.has(o[1]))) { outcome = o[1]; summary = o[2]; }
  let title;
  if (link && !GENERIC_LINK_TEXT.test(link.text.trim())) title = link.text;
  else if (bold) title = mdText(bold[1]);
  else if (link) title = mdText(path.posix.basename(link.target).replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}--/, ''));
  else title = mdText(body.split(SEP_INSIDE)[0].replace(/^\d{4}-\d{2}-\d{2}\s*(?:·|-)?\s*/, '') || body);
  return { line: n, raw: line, kind: 'list', date: dm ? dm[1] : '', alias: '', status: outcome, summary, title, link: link ? link.target : null };
}
// Parses a legacy INDEX.md: every table row and every list item that is a row (parseListRow), in file order.
// description = the prose before the first table or list (never a list item or a table row); prose after it is
// kept as notes. Returns { title, description, rows[], notes[], problems[] }.
export function parseIndexTable(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/);
  let title = null; const pre = []; const notes = []; const rows = []; const problems = [];
  let cols = null; let started = false;
  lines.forEach((l, n) => {
    const cells = splitCells(l);
    if (!cells) {
      if (LIST_ITEM.test(l)) {
        started = true;
        const r = parseListRow(l, n + 1);
        if (r) rows.push(r); else notes.push(l);
        return;
      }
      if (!started) { const h = /^#\s+(.+?)\s*$/.exec(l); if (h && title == null) title = h[1]; else if (l.trim()) pre.push(l.trim()); }
      else if (l.trim()) notes.push(l);
      return;
    }
    started = true;
    if (isSep(l)) return;
    const low = cells.map((c) => c.toLowerCase());
    if (low.includes('date') && low.includes('session')) { cols = low; return; }
    if (!cols) { problems.push(`line ${n + 1}: table row before any header row`); return; }
    const r = { line: n + 1, raw: l, kind: 'table' };
    for (const k of COLS) { const i = cols.indexOf(k); r[k] = i >= 0 && i < cells.length ? cells[i] : ''; }
    const si = cols.indexOf('summary');
    if (si >= 0 && cells.length > cols.length) r.summary = cells.slice(si).join(' | '); // an overflowing row keeps every cell
    const m = /^\[((?:[^\]\\]|\\.)*)\]\(([^()\s]+)\)$/.exec(r.session);
    if (m) { r.title = m[1]; r.link = m[2]; }
    else {
      // A row whose cells shifted (no alias cell) or whose link sits in another cell: the first path link of the row,
      // only when it is the row's own (before the summary cell, or a generic `[card](...)` link). A summary that
      // merely quotes another session's card never claims that card (INIT-08).
      const si = cols.indexOf('summary');
      const li = cells.findIndex((c) => firstLink(c));
      let f = li >= 0 ? firstLink(cells[li]) : null;
      if (f && !(si < 0 || li < si || cells.length < cols.length || GENERIC_LINK_TEXT.test(f.text.trim()))) {
        const g = cells.slice(li).map((c) => { const re = /\[((?:[^\]\\]|\\.)*)\]\(([^()\s]+)\)/g; let m; while ((m = re.exec(c))) if (!URLISH.test(m[2]) && GENERIC_LINK_TEXT.test(m[1].trim())) return { text: m[1], target: m[2] }; return null; }).find(Boolean);
        f = g || null;
      }
      r.link = f ? f.target : null;
      r.title = f && !GENERIC_LINK_TEXT.test(f.text.trim()) ? f.text : (r.session || (f ? f.text : ''));
      if (f && cells.length < cols.length) {
        // Cells are missing (an alias cell left out, say), so the columns no longer line up: keep the date, the link
        // and the last cell as the summary; alias and outcome come from the card.
        r.alias = ''; r.status = ''; r.tags = ''; r.project = '';
        r.summary = li >= 0 && li < cells.length - 1 ? cells[cells.length - 1] : '';
      } else if (f && /\]\(/.test(r.alias)) r.alias = '';
    }
    rows.push(r);
  });
  return { title, description: pre.join(' '), rows, notes, problems };
}
const unesc = (s) => String(s ?? '').replace(/\\\|/g, '|');
// A description that is really a list item or a table row (what 2.4.0 wrote for a bullet-only INDEX.md).
export const listLike = (s) => /^\s*(?:[-*+]\s|\|)/.test(String(s ?? ''));

// ---------- OKF index.md / log.md ----------
const mdText = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/([[\]])/g, '\\$1').trim();
export function bulletLine(e) {
  const t = e.titleRaw != null ? e.titleRaw : mdText(e.title);
  const head = e.link ? `* [${t}](${e.link})` : `* ${t}`;
  const d = String(e.description ?? '').replace(/[\r\n]+/g, ' ').trim();
  return d ? `${head} - ${d}` : head;
}
export function logLine(e) {
  const t = e.titleRaw != null ? e.titleRaw : mdText(e.title);
  const ref = e.link ? `[${t}](${e.link})` : t;
  const tail = [e.alias, e.outcome].map((x) => String(x ?? '').replace(/[\r\n]+/g, ' ').trim()).filter(Boolean).join(' · ');
  return `* **Session**: ${ref}${tail ? ` — ${tail}` : ''}`;
}
export function indexHeader({ title, description }) {
  return ['---', 'okf_version: "0.3"', `title: ${yq(title)}`, `description: ${yq(description)}`, '---', ''].join('\n');
}
export const defaultIndexMeta = (project) => ({
  title: `Session history${project ? ` (${project})` : ''}`,
  description: 'One card per session that worked here, newest first. Read the card before distilling a transcript.',
});
const monthOf = (d) => (/^(\d{4}-\d{2})(?:-\d{2})?(?!\d)/.exec(String(d ?? '')) || [])[1] || null;
const dayOf = (d) => (DATE.exec(String(d ?? '')) || [])[1] || null;
// Full render (convert): entries sorted by date, newest first, stable; undated entries in a last `# Undated` section.
// An entry dated by month only (YYYY-MM, a repaired bullet with no other date) sorts last within its month.
export function renderIndex(meta, entries, notes = []) {
  const sorted = entries.map((e, i) => ({ e, i })).sort((a, b) => {
    const x = dayOf(a.e.date) || monthOf(a.e.date) || ''; const y = dayOf(b.e.date) || monthOf(b.e.date) || '';
    return x === y ? a.i - b.i : (x < y ? 1 : -1);
  }).map((x) => x.e);
  const out = [indexHeader(meta)];
  let cur;
  for (const e of sorted) {
    const m = monthOf(e.date) || 'Undated';
    if (m !== cur) { out.push(`# ${m}`, ''); cur = m; }
    out.push(bulletLine(e));
    const next = sorted[sorted.indexOf(e) + 1];
    if (!next || (monthOf(next.date) || 'Undated') !== m) out.push('');
  }
  if (notes.length) out.push('# Notes (kept from INDEX.md)', '', ...notes, '');
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}
export function renderLog(entries) {
  const dated = entries.map((e, i) => ({ e, i, d: dayOf(e.date) })).filter((x) => x.d)
    .sort((a, b) => (a.d === b.d ? a.i - b.i : (a.d < b.d ? 1 : -1)));
  const out = ['# Session log', ''];
  let cur = null;
  for (const x of dated) { if (x.d !== cur) { if (cur) out.push(''); out.push(`## ${x.d}`); cur = x.d; } out.push(logLine(x.e)); }
  return `${out.join('\n').replace(/\n+$/, '')}\n`;
}
const linkOfBullet = (l) => { const m = /^\* \[(?:[^\]\\]|\\.)*\]\(([^()\s]+)\)/.exec(l); return m ? m[1] : null; };
export function indexLinks(text) { return new Set(String(text ?? '').split(/\r?\n/).map(linkOfBullet).filter(Boolean)); }
// Upsert one bullet: replace the bullet linking the same card, else insert at the top of its month section
// (creating the section in date order). Returns the new text (unchanged when equal).
export function upsertIndexBullet(text, e, meta) {
  const line = bulletLine(e);
  if (text == null || text.trim() === '') return renderIndex(meta, [e]);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  // Same card = same ledger-relative path (a `.agents/history/`-prefixed, `./` or percent-encoded link matches too).
  const want = ledgerRel(e.link);
  for (let i = 0; i < lines.length; i++) { const b = linkOfBullet(lines[i]); if (e.link && b && (b === e.link || (want && ledgerRel(b) === want))) { if (lines[i] === line) return text; lines[i] = line; return lines.join(eol); } }
  const m = monthOf(e.date) || 'Undated';
  const h = lines.findIndex((l) => l === `# ${m}`);
  if (h >= 0) { let j = h + 1; while (j < lines.length && lines[j].trim() === '') j++; lines.splice(j, 0, line); return lines.join(eol); }
  // New section: before the first month heading older than this one (Undated and Notes stay last).
  let at = -1;
  for (let i = 0; i < lines.length; i++) {
    const s = /^# (\d{4}-\d{2}|Undated|Notes.*)$/.exec(lines[i]); if (!s) continue;
    if (m === 'Undated' ? s[1].startsWith('Notes') : (!/^\d/.test(s[1]) || s[1] < m)) { at = i; break; }
  }
  const block = [`# ${m}`, '', line, ''];
  if (at < 0) { while (lines.length && lines[lines.length - 1] === '') lines.pop(); lines.push('', ...block); }
  else lines.splice(at, 0, ...block);
  return `${lines.join(eol).replace(/(\r?\n)+$/, '')}${eol}`;
}
export function addLogEntry(text, e) {
  const d = dayOf(e.date); if (!d) return text;
  const line = logLine(e);
  if (text == null || text.trim() === '') return renderLog([e]);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const h = lines.findIndex((l) => l === `## ${d}`);
  if (h >= 0) {
    for (let j = h + 1; j < lines.length && !/^##? /.test(lines[j]); j++) if (lines[j] === line) return text;
    lines.splice(h + 1, 0, line); return lines.join(eol);
  }
  let at = lines.findIndex((l) => { const s = /^## (\d{4}-\d{2}-\d{2})$/.exec(l); return s && s[1] < d; });
  const block = [`## ${d}`, line, ''];
  if (at < 0) { while (lines.length && lines[lines.length - 1] === '') lines.pop(); lines.push('', `## ${d}`, line); return `${lines.join(eol)}${eol}`; }
  lines.splice(at, 0, ...block);
  return lines.join(eol);
}

// ---------- fs helpers (shared with ledger-card.mjs) ----------
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function withLockSync(lock, fn, timeoutMs = 8000) {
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
export function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.unlinkSync(tmp); } catch { /* absent */ }
  let mode; try { mode = fs.statSync(file).mode & 0o777; } catch { /* new */ }
  const fd = fs.openSync(tmp, 'wx', mode);
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}
// Exact-name listing (a case-insensitive filesystem answers existsSync('index.md') for INDEX.md).
export function exactNames(dir) { try { return new Set(fs.readdirSync(dir)); } catch { return new Set(); } }
export function indexMode(dir) {
  const n = exactNames(dir);
  return n.has('index.md') ? 'okf' : n.has('INDEX.md') ? 'legacy' : 'none';
}

// ---------- card discovery ----------
const posix = (p) => p.split(path.sep).join('/');
function walk(root) {
  const out = [];
  const rec = (d) => {
    let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) rec(p);
      else if (e.isFile() && e.name.endsWith('.md') && !RESERVED.has(e.name.toLowerCase()) && !(d === root && e.name === 'INDEX.md')) out.push(posix(path.relative(root, p)));
    }
  };
  rec(root);
  return out;
}
// A link target as a path relative to the ledger folder, compared decoded (so `a%2Bb.md` and `a+b.md` are the same
// card). Accepted forms: `X`, `./X`, `.agents/history/X` (a repo-root-relative link, any prefix ending in
// `.agents/history/`), and an absolute path inside the ledger folder `dir`. Null for a URL or an empty link.
// Another absolute path, or one that leaves the folder, comes back normalised but unchanged otherwise.
export function ledgerRel(link, dir = null) {
  if (!link || URLISH.test(link)) return null;
  let s = String(link).split('#')[0].split('/').map((x) => { try { return decodeURIComponent(x); } catch { return x; } }).join('/');
  if (!s) return null;
  if (s.startsWith('/')) {
    if (!dir) return path.posix.normalize(s);
    const roots = [path.resolve(dir)]; try { roots.push(fs.realpathSync(dir)); } catch { /* missing */ }
    const inside = roots.map((r) => path.relative(r, s)).find((r) => r && !r.startsWith('..') && !path.isAbsolute(r));
    if (!inside) return path.posix.normalize(s);
    s = posix(inside);
  }
  s = s.replace(/^(?:\.\/)+/, '').replace(/^(?:.*\/)?\.agents\/history\//, '');
  return path.posix.normalize(s);
}
const normLink = (l, dir = null) => ledgerRel(l, dir);
// A bundle path as a Markdown link target: every segment percent-encoded, parentheses included (a bare `(` or `)`
// would end the link).
export const linkOf = (rel) => rel.split('/').map((x) => encodeURIComponent(x).replace(/[()'!*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

// ---------- convert ----------
export function resolveLedger({ root, ledger, env = process.env } = {}) {
  if (ledger) return path.resolve(ledger);
  return ledgerDir({ project: path.resolve(root || process.cwd()), cwd: path.resolve(root || process.cwd()), env });
}
// Rows (legacy table rows, list rows, or bullets read back from index.md) -> index entries: one per card, by the
// card's ledger-relative path. A link that reaches a card is rewritten to that path (relative to the ledger folder,
// where index.md lives); a link that reaches no card keeps its text and is reported. Two rows for one card are
// merged (the first wins; an empty field is filled from the later one) and counted.
function entriesFromRows(dir, rows, cardInfo) {
  const byKey = new Map(); const out = []; const duplicates = []; const dangling = [];
  for (const r of rows) {
    const rel = normLink(r.link, dir);
    const card = rel != null ? cardInfo.get(rel) : null;
    const alias = unesc(r.alias);
    const e = {
      date: dayOf(unesc(r.date)) ? unesc(r.date) : (card?.date || r.month || unesc(r.date)),
      titleRaw: r.title || '(untitled)',
      link: card ? linkOf(rel) : r.link,
      description: unesc(r.summary),
      alias: alias || card?.alias || '',
      outcome: unesc(r.status) || card?.outcome || '',
    };
    if (r.dateHint && !dayOf(unesc(r.date))) e.date = r.dateHint;
    if (rel != null && byKey.has(rel)) {
      const k = byKey.get(rel);
      for (const f of ['description', 'alias', 'outcome']) if (!k[f] && e[f]) k[f] = e[f];
      if (!dayOf(k.date) && dayOf(e.date)) k.date = e.date;
      duplicates.push(`${r.where || 'line'} ${r.line}: ${r.link} (same card as an earlier entry; merged)`);
      continue;
    }
    if (rel != null) byKey.set(rel, e);
    if (r.link && !card) dangling.push(`${r.where || 'line'} ${r.line}: ${r.link}`);
    out.push(e);
  }
  return { entries: out, keys: new Set(byKey.keys()), duplicates, dangling };
}

// An OKF index.md read back (for --repair): frontmatter title/description, the bullets of every month section (and
// `# Undated`) as rows, and the Notes section split into rows (list items, table rows) and prose that stays a note.
const OKF_BULLET = /^\* \[((?:[^\]\\]|\\.)*)\]\(([^()\s]+)\)(?: - (.*))?$/;
export function parseOkfIndex(text) {
  const v = frontmatterView(String(text ?? ''));
  const title = fmValue(v, 'title'); const description = fmValue(v, 'description');
  const body = v.fm ? v.lines.slice(v.end + 1).map(bare) : v.lines.map(bare);
  const rows = []; const notes = []; let section = null; let cols = null;
  const base = v.fm ? v.end + 2 : 1;
  body.forEach((l, i) => {
    const n = base + i;
    const h = /^# (.+?)\s*$/.exec(l);
    if (h) { section = /^\d{4}-\d{2}$/.test(h[1]) ? { month: h[1] } : h[1] === 'Undated' ? { month: null } : { notes: true }; cols = null; return; }
    if (!section) { if (l.trim()) notes.push(l); return; }
    if (!section.notes) {
      const b = OKF_BULLET.exec(l);
      if (b) { rows.push({ line: n, where: 'index.md line', kind: 'okf', title: b[1], link: b[2], summary: b[3] || '', date: '', month: section.month || '', alias: '', status: '' }); return; }
      const nb = /^\* (.+?)(?: - (.*))?$/.exec(l);
      if (nb) { rows.push({ line: n, where: 'index.md line', kind: 'okf', title: nb[1], link: null, summary: nb[2] || '', date: '', month: section.month || '', alias: '', status: '' }); return; }
      if (l.trim()) notes.push(l);
      return;
    }
    // Notes kept from INDEX.md by 2.4.0: list items and table rows there are rows that were missed.
    const cells = splitCells(l);
    if (cells) {
      if (isSep(l)) return;
      const low = cells.map((c) => c.toLowerCase());
      if (low.includes('date') && low.includes('session')) { cols = low; return; }
      if (cols) { const t = parseIndexTable([`| ${cols.join(' | ')} |`, l].join('\n')); if (t.rows.length) { rows.push({ ...t.rows[0], line: n, where: 'index.md line' }); return; } }
      notes.push(l); return;
    }
    const r = LIST_ITEM.test(l) ? parseListRow(l, n) : null;
    if (r) { rows.push({ ...r, where: 'index.md line' }); return; }
    if (l.trim()) notes.push(l);
  });
  return { title, description, rows, notes };
}
// A 2.4.0 description that holds a whole bullet-format INDEX.md joined into one line: split back into list rows.
export function rowsFromListDescription(desc) {
  if (!listLike(desc)) return [];
  return String(desc).split(/\s(?=[-*+]\s+(?:\d{4}-\d{2}-\d{2}|\*\*|\[))/).map((x, i) => parseListRow(x.trim(), i + 1)).filter(Boolean).map((r) => ({ ...r, where: 'description item' }));
}
// log.md read back: every `* **Session**: [t](link) ...` line with its `## YYYY-MM-DD` section.
const LOG_LINE = /^\* \*\*Session\*\*: \[((?:[^\]\\]|\\.)*)\]\(([^()\s]+)\)/;
function repairLog(dir, logText, entries, keyOf) {
  const lines = logText == null ? [] : logText.split(/\r?\n/);
  const eol = logText && logText.includes('\r\n') ? '\r\n' : '\n';
  const seen = new Set(); const out = []; let dropped = 0; let relinked = 0;
  for (const l of lines) {
    const m = LOG_LINE.exec(l);
    if (!m) { out.push(l); continue; }
    const rel = normLink(m[2], dir); const target = rel != null && keyOf.has(rel) ? keyOf.get(rel) : null;
    const key = rel ?? `raw:${m[2]}`;
    if (seen.has(key)) { dropped++; continue; }
    seen.add(key);
    if (target && target !== m[2]) { out.push(l.replace(`](${m[2]})`, `](${target})`)); relinked++; } else out.push(l);
  }
  // Drop a `## date` heading left with no entry.
  const kept = [];
  for (let i = 0; i < out.length; i++) {
    if (/^## \d{4}-\d{2}-\d{2}$/.test(out[i])) { let j = i + 1; while (j < out.length && out[j].trim() === '') j++; if (j >= out.length || /^##? /.test(out[j])) continue; }
    kept.push(out[i]);
  }
  let text = logText == null ? null : (dropped ? kept.join(eol).replace(/(\r?\n){3,}/g, `${eol}${eol}`) : kept.join(eol));
  let added = 0;
  for (const e of [...entries].reverse()) {
    if (!dayOf(e.date)) continue;
    const rel = normLink(e.link, dir);
    if (rel != null && seen.has(rel)) continue;
    const t = addLogEntry(text, e); if (t !== text) { text = t; added++; }
  }
  return { text, dropped, relinked, added };
}
// log.md dates by card path (first entry wins: the log is newest first), for --repair.
function logDates(dir, logText) {
  const out = new Map(); let d = null;
  for (const l of String(logText ?? '').split(/\r?\n/)) {
    const h = /^## (\d{4}-\d{2}-\d{2})$/.exec(l); if (h) { d = h[1]; continue; }
    const m = LOG_LINE.exec(l); if (!m || !d) continue;
    const rel = normLink(m[2], dir); if (rel != null && !out.has(rel)) out.set(rel, d);
  }
  return out;
}

export function planConvert(dir, { repair = false } = {}) {
  const plan = { dir, repair, cards: [], skipped: [], conflicts: [], warnings: [], problems: [], index: null, log: null, rename: null, recover: null, stats: {} };
  const names = exactNames(dir);
  if (!names.size) { plan.problems.push(`ledger folder missing or empty: ${dir}`); return plan; }
  if (names.has('.INDEX.md.pre-convert')) plan.recover = names.has('index.md') ? 'drop-backup' : 'restore-backup';
  const legacyName = names.has('INDEX.md') ? 'INDEX.md' : plan.recover === 'restore-backup' ? '.INDEX.md.pre-convert' : null;
  const legacyText = legacyName ? fs.readFileSync(path.join(dir, legacyName), 'utf8') : null;
  const okfText = names.has('index.md') ? fs.readFileSync(path.join(dir, 'index.md'), 'utf8') : null;
  const logText = names.has('log.md') ? fs.readFileSync(path.join(dir, 'log.md'), 'utf8') : null;
  const table = legacyText != null ? parseIndexTable(legacyText) : { rows: [], notes: [], problems: [], title: null, description: '' };
  plan.problems.push(...table.problems);
  const okf = okfText != null && repair ? parseOkfIndex(okfText) : null;
  const descRows = okf ? rowsFromListDescription(okf.description) : [];
  const allRows = okf ? [...okf.rows, ...descRows, ...table.rows] : table.rows;
  const linked = new Set(allRows.map((r) => normLink(r.link, dir)).filter((x) => x != null));
  // 1. cards
  const cardInfo = new Map();
  for (const rel of walk(dir)) {
    const abs = path.join(dir, rel);
    let text; try { text = fs.readFileSync(abs, 'utf8'); } catch (e) { plan.problems.push(`cannot read ${rel}: ${e.code || e.message}`); continue; }
    const { v, f } = cardFields(text);
    const shaped = linked.has(rel) || (v.fm && ('session_id' in f || 'session' in f || f.type === CARD_TYPE)) || DATED.test(path.basename(rel)) || path.basename(rel) === 'card.md';
    if (!shaped) { plan.skipped.push(rel); continue; }
    const c = convertCardText(text, rel);
    if (c.conflict) plan.conflicts.push(`${rel}: ${c.conflict}`);
    for (const w of yamlRisks(c.text)) plan.warnings.push(`${rel}: ${w} (left as is)`);
    const after = cardFields(c.text);
    cardInfo.set(rel, { title: cardTitle(after.v, rel), date: after.f.date || (DATE.exec(path.basename(rel)) || [])[1] || null, alias: after.f.alias || (rel.includes('/') ? rel.split('/')[0] : ''), outcome: outcomeOf(after.f), description: after.f.description || '' });
    if (c.text !== text) plan.cards.push({ rel, before: text, after: c.text, changes: c.changes });
  }
  // --repair: a bullet's day comes from log.md (the row date convert used), else its row, else the card.
  if (okf) { const ld = logDates(dir, logText); for (const r of allRows) { const rel = normLink(r.link, dir); if (rel != null && ld.has(rel) && !dayOf(r.date)) r.dateHint = ld.get(rel); } }
  // 2. index entries: one per card that rows link to (rows merged by card path), then one per card no row links to
  const built = entriesFromRows(dir, allRows, cardInfo);
  const rowEntries = built.entries;
  const cardEntries = [...cardInfo.entries()].filter(([rel]) => !built.keys.has(rel)).map(([rel, c]) => ({ date: c.date, title: c.title, link: linkOf(rel), description: c.description, alias: c.alias, outcome: c.outcome }));
  const existing = new Set([...indexLinks(okfText)].map((l) => normLink(l, dir)));
  const listRows = allRows.filter((r) => r.kind === 'list').length;
  plan.rowsWithoutCard = built.dangling;
  plan.duplicateRows = built.duplicates;
  const meta = { title: table.title || defaultIndexMeta(null).title, description: (!listLike(table.description) && table.description) || defaultIndexMeta(null).description };
  if (okf) {
    meta.title = okf.title || meta.title;
    meta.description = (okf.description && !listLike(okf.description)) ? okf.description : defaultIndexMeta(null).description;
  }
  const notes = okf ? [...okf.notes, ...table.notes] : table.notes;
  plan.stats = { cards: cardInfo.size, cardsChanged: plan.cards.length, rows: allRows.length - listRows, listRows, cardsWithoutRow: okfText == null || okf ? cardEntries.length : cardEntries.filter((e) => !existing.has(normLink(e.link, dir))).length, rowsWithoutCard: built.dangling.length, duplicateRows: built.duplicates.length, undatedRows: rowEntries.filter((e) => !dayOf(e.date)).length, notes: notes.length, listNotes: notes.filter((l) => LIST_ITEM.test(l)).length, skipped: plan.skipped.length };
  if (okfText == null || okf) {
    const all = [...rowEntries, ...cardEntries];
    const text = renderIndex(meta, all, notes);
    const body = text.split('\n'); const ni = body.findIndex((l) => /^# Notes/.test(l));
    const bullets = (ni >= 0 ? body.slice(0, ni) : body).filter((l) => l.startsWith('* ')).length;
    if (bullets !== all.length) plan.problems.push(`index render lost entries: ${all.length} in, ${bullets} out`);
    if (okf) {
      if (text !== okfText) plan.index = { from: 'index.md', text, entries: all.length, rebuilt: true };
      const keyOf = new Map(); for (const e of all) { const rel = normLink(e.link, dir); if (rel != null && cardInfo.has(rel)) keyOf.set(rel, e.link); }
      const lg = repairLog(dir, logText, all, keyOf);
      if (lg.text !== logText) plan.log = { text: lg.text, entries: lg.added, dropped: lg.dropped, relinked: lg.relinked, rebuilt: true };
      return plan;
    }
    plan.index = { from: legacyName, text, entries: all.length };
    if (legacyName) plan.rename = { from: legacyName, tracked: gitTracked(dir, legacyName) };
    let lt = logText;
    if (lt == null) lt = renderLog(all);
    else for (const e of [...all].reverse()) lt = addLogEntry(lt, e);
    if (lt !== logText) plan.log = { text: lt, entries: all.filter((e) => dayOf(e.date)).length };
  } else {
    // Already converted: add what is missing (rows of an INDEX.md left beside it, cards with no bullet). Idempotent.
    const add = [...rowEntries.filter((e) => !e.link || !existing.has(normLink(e.link, dir))), ...cardEntries.filter((e) => !existing.has(normLink(e.link, dir)))];
    let it = okfText; let lt = logText;
    for (const e of [...add].reverse()) { it = upsertIndexBullet(it, e, meta); lt = addLogEntry(lt, e); }
    if (it !== okfText) plan.index = { from: 'index.md', text: it, entries: add.length };
    if (lt !== logText) plan.log = { text: lt, entries: add.filter((e) => dayOf(e.date)).length };
    if (names.has('INDEX.md')) plan.conflicts.push('both index.md and INDEX.md are present; INDEX.md rows were merged into index.md and INDEX.md is left in place');
  }
  return plan;
}
function gitTracked(dir, name) {
  const r = spawnSync('git', ['ls-files', '--error-unmatch', '--', name], { cwd: dir, encoding: 'utf8' });
  return r.status === 0 && r.stdout.split('\n').some((l) => path.posix.basename(l.trim()) === name);
}
function git(dir, ...args) { const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' }); if (r.status !== 0) throw new Fail(`git ${args.join(' ')}: ${(r.stderr || '').trim()}`); }

export function applyConvert(plan) {
  const dir = plan.dir; const done = [];
  withLockSync(path.join(dir, '.ledger.lock'), () => {
    const bak = path.join(dir, '.INDEX.md.pre-convert');
    // Check every card before the first write, so a refusal writes nothing.
    for (const c of plan.cards) if (fs.readFileSync(path.join(dir, c.rel), 'utf8') !== c.before) throw new Fail(`${c.rel} changed while converting; re-run (nothing written)`);
    for (const c of plan.cards) { writeAtomic(path.join(dir, c.rel), c.after); done.push(`card ${c.rel}: ${c.changes.join(' ')}`); }
    if (plan.index) {
      if (plan.rename) {
        // INDEX.md -> index.md through a temp name, so a case-insensitive filesystem (and git) see the new case.
        if (plan.rename.from === 'INDEX.md') {
          if (plan.rename.tracked) git(dir, 'mv', '--', 'INDEX.md', '.INDEX.md.pre-convert');
          else fs.renameSync(path.join(dir, 'INDEX.md'), bak);
        }
        if (plan.rename.tracked) { git(dir, 'mv', '--', '.INDEX.md.pre-convert', 'index.md'); writeAtomic(path.join(dir, 'index.md'), plan.index.text); }
        else { writeAtomic(path.join(dir, 'index.md'), plan.index.text); fs.unlinkSync(bak); }
        done.push(`${plan.rename.from === 'INDEX.md' ? 'INDEX.md' : 'interrupted INDEX.md'} -> index.md (${plan.index.entries} entries${plan.rename.tracked ? ', git mv' : ''})`);
      } else { writeAtomic(path.join(dir, 'index.md'), plan.index.text); done.push(plan.index.rebuilt ? `index.md: rebuilt (${plan.index.entries} bullet(s))` : `index.md: ${plan.index.entries} entr${plan.index.entries === 1 ? 'y' : 'ies'} ${plan.index.from === 'index.md' ? 'added' : 'written'}`); }
    }
    if (plan.recover === 'drop-backup') { try { fs.unlinkSync(bak); done.push('removed the backup of an interrupted rename'); } catch { /* gone */ } }
    if (plan.log) { writeAtomic(path.join(dir, 'log.md'), plan.log.text); done.push(plan.log.rebuilt ? `log.md: repaired (${plan.log.relinked} link(s) relinked, ${plan.log.dropped} duplicate(s) dropped, ${plan.log.entries} added)` : `log.md: ${plan.log.entries} dated entr${plan.log.entries === 1 ? 'y' : 'ies'}`); }
  });
  return done;
}

export function describePlan(plan, { dryRun }) {
  const s = plan.stats; const L = [];
  L.push(`ledger: ${plan.dir}`);
  L.push(`${dryRun ? 'dry run (nothing written)' : 'apply'}${plan.repair ? ' --repair' : ''}: ${s.cards ?? 0} card(s), ${s.cardsChanged ?? 0} to backfill; INDEX rows ${s.rows ?? 0}; list rows ${s.listRows ?? 0}; cards without a row ${s.cardsWithoutRow ?? 0}; rows whose card is missing ${s.rowsWithoutCard ?? 0}; duplicate rows merged ${s.duplicateRows ?? 0}; undated rows ${s.undatedRows ?? 0}; notes ${s.notes ?? 0}; non-card .md skipped ${s.skipped ?? 0}`);
  for (const c of plan.cards) L.push(`card ${c.rel}: ${c.changes.join(' ')}`);
  if (plan.index) L.push(plan.rename ? `${plan.rename.from} -> index.md (${plan.index.entries} bullet(s), month sections; ${plan.rename.tracked ? 'git mv through a temp name' : 'rename through a temp name'})` : plan.index.rebuilt ? `index.md: rebuilt (${plan.index.entries} bullet(s))` : `index.md: +${plan.index.entries} bullet(s)`);
  if (plan.log) L.push(plan.log.rebuilt ? `log.md: repaired (${plan.log.relinked} link(s) relinked, ${plan.log.dropped} duplicate(s) dropped, ${plan.log.entries} added)` : `log.md: ${plan.log.entries} dated entr${plan.log.entries === 1 ? 'y' : 'ies'}`);
  if (!plan.cards.length && !plan.index && !plan.log && !plan.problems.length) L.push(plan.repair ? 'nothing to repair (index.md and log.md already clean)' : 'nothing to convert (already an OKF ledger)');
  for (const r of plan.rowsWithoutCard || []) L.push(`warning: row ${r} has no card file (link kept, bullet kept)`);
  for (const r of plan.duplicateRows || []) L.push(`warning: row ${r}`);
  for (const x of plan.skipped) L.push(`skipped (not a card): ${x}`);
  for (const c of plan.conflicts) L.push(`warning: ${c}`);
  for (const w of plan.warnings) L.push(`warning: ${w}`);
  for (const p of plan.problems) L.push(`problem: ${p}`);
  return L;
}

export function convert({ root, ledger, dryRun = false, repair = false, env = process.env } = {}) {
  const dir = resolveLedger({ root, ledger, env });
  let st = null; try { st = fs.lstatSync(dir); } catch { /* none */ }
  if (!st) return { dir, code: 0, lines: [`ledger: ${dir}`, 'no ledger folder; nothing to convert'], plan: null };
  if (!st.isDirectory()) return { dir, code: 1, lines: [`ledger: ${dir}`, 'problem: not a directory'], plan: null };
  const plan = planConvert(dir, { repair });
  const lines = describePlan(plan, { dryRun });
  if (plan.problems.length) return { dir, code: 1, lines: [...lines, 'refused: nothing written'], plan };
  if (dryRun) return { dir, code: 0, lines, plan };
  const done = applyConvert(plan);
  return { dir, code: 0, lines: [...lines.slice(0, 2), ...(done.length ? done : [repair ? 'nothing to repair (index.md and log.md already clean)' : 'nothing to convert (already an OKF ledger)'])], plan };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  try {
    const flags = { 'dry-run': false, json: false, repair: false }; const pos = [];
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (a === '--dry-run' || a === '--json' || a === '--repair') { flags[a.slice(2)] = true; continue; }
      if (a === '--root' || a === '--ledger') { if (i + 1 >= argv.length) throw new Fail(`${a} needs a value`, 2); flags[a.slice(2)] = argv[++i]; continue; }
      if (a.startsWith('--')) throw new Fail(`unknown flag ${a}`, 2);
      pos.push(a);
    }
    if (pos[0] !== 'convert' || pos.length > 1) throw new Fail('usage: ledger convert [--dry-run] [--repair] [--root PROJECT | --ledger DIR] [--json]', 2);
    if (flags.root && flags.ledger) throw new Fail('--root and --ledger are exclusive', 2);
    let r; try { r = convert({ root: flags.root, ledger: flags.ledger, dryRun: flags['dry-run'], repair: flags.repair, env }); } catch (e) { if (e instanceof Fail) throw e; throw new Fail(`convert failed: ${e.message}`, 1); }
    if (flags.json) process.stdout.write(`${JSON.stringify({ dir: r.dir, code: r.code, dry_run: flags['dry-run'], repair: flags.repair, stats: r.plan?.stats || null, lines: r.lines }, null, 2)}\n`);
    else for (const l of r.lines) process.stdout.write(`${l}\n`);
    return r.code;
  } catch (e) {
    if (e instanceof Fail) { process.stderr.write(`ledger: ${e.message}\n`); return e.exitCode; }
    process.stderr.write(`ledger: error: ${e.stack || e.message}\n`); return 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
