// one-home adoption in conclude-it: the setup file and stage folders follow the resolver (legacy folder only ->
// legacy, read AND write; new folder -> only the new), and no shipped file writes an old prefix (grep gate).
// Authored by DevOtts (https://github.com/DevOtts).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CP = path.join(REPO, 'plugins/conclude-it/skills/conclude-it/scripts/conclude-paths.mjs');
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^DO_IT_|^GIT_/.test(k)));
const tmp = [];
after(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });
const mk = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oh-'))); tmp.push(d); return d; };
const cp = (args, env = {}) => { const r = spawnSync(process.execPath, [CP, ...args], { encoding: 'utf8', env: { ...ENV, ...env } }); return { code: r.status, out: r.stdout.trim(), err: r.stderr }; };

test('OH-01 setup file: only .conclude-it/ -> the legacy file (one notice); .do-it/conclude/ in use -> only the new; neither -> new', () => {
  const a = mk(); fs.mkdirSync(path.join(a, '.conclude-it')); fs.writeFileSync(path.join(a, '.conclude-it', 'config.md'), '## conclude-it — project setup\n');
  const ra = cp(['config', '--repo', a]);
  assert.equal(ra.code, 0); assert.equal(ra.out, path.join(a, '.conclude-it', 'config.md'));
  assert.equal((ra.err.match(/legacy folder .*\.conclude-it in use — run do-it migrate/g) || []).length, 1);
  const b = mk(); fs.mkdirSync(path.join(b, '.conclude-it')); fs.mkdirSync(path.join(b, '.do-it', 'conclude'), { recursive: true });
  fs.writeFileSync(path.join(b, '.do-it', 'conclude', 'config.md'), 'x\n');
  const rb = cp(['config', '--repo', b]);
  assert.equal(rb.out, path.join(b, '.do-it', 'conclude', 'config.md')); assert.equal(rb.err, '');
  const c = mk();
  assert.equal(cp(['config', '--repo', c]).out, path.join(c, '.do-it', 'conclude', 'config.md'));
  assert.equal(fs.existsSync(path.join(c, '.do-it')), false, 'read-only: nothing created');
});

test('OH-02 stage folders, ledger and home through the resolver; unknown stage/kind is a usage error', () => {
  const a = mk(); fs.mkdirSync(path.join(a, '.taskstate'));
  const s = cp(['stage', 'build', '--kind', 'state', '--repo', a]);
  assert.equal(s.out, path.join(a, '.taskstate')); assert.match(s.err, /legacy folder/);
  fs.mkdirSync(path.join(a, '.fable-it-reports'));
  const rep = cp(['stage', 'build', '--kind', 'reports', '--repo', a]);
  assert.deepEqual(rep.out.split('\n'), [path.join(a, '.do-it', 'build', 'reports'), `${path.join(a, '.fable-it-reports')}\t(read-only legacy, read it too)`]);
  assert.equal(cp(['ledger', '--repo', a]).out, path.join(a, '.agents', 'history'));
  assert.equal(cp(['home', '--repo', a]).out, path.join(a, '.do-it'));
  assert.equal(cp(['stage', 'nope', '--repo', a]).code, 2);
  assert.equal(cp(['stage', 'plan', '--kind', 'state', '--repo', a]).code, 2);
});

// Grep gate (one-home DoD 1): an old per-stage prefix may appear only in the vendored resolver, CHANGELOG, tests,
// .gitignore, and in lines that explain legacy/migration (they say "legacy", "migrat…" or "not yet migrated").
const OLD = /(^|[^A-Za-z0-9_-])\.(plan-it|taskstate|build-it-reports|fable-it-reports|review-it|deploy-it|conclude-it)(?![A-Za-z0-9_-])/;
const ALLOW_LINE = /legacy|migrat/i;
test('OH-03 grep gate: no shipped file writes an old prefix', () => {
  const files = spawnSync('git', ['ls-files', '-co', '--exclude-standard'], { cwd: REPO, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const skip = (f) => f === 'CHANGELOG.md' || f.startsWith('tests/') || f.endsWith('.test.mjs') || f === '.gitignore' || f.endsWith('/lib/do-it-paths.mjs') || /\.(svg|png|jpg|gif)$/.test(f);
  const bad = [];
  for (const f of files.filter((x) => !skip(x))) {
    let text; try { text = fs.readFileSync(path.join(REPO, f), 'utf8'); } catch { continue; }
    text.split('\n').forEach((l, i) => { if (OLD.test(l) && !ALLOW_LINE.test(l)) bad.push(`${f}:${i + 1}: ${l.trim().slice(0, 140)}`); });
  }
  assert.deepEqual(bad, []);
});

test('OH-A5 DO_IT_PROJECT_DIR set to a non-git parent: cwd inside a repo under it wins (no --repo, no host project passed as project)', () => {
  const parent = mk(); const repo = path.join(parent, 'repo'); fs.mkdirSync(repo);
  spawnSync('git', ['init', '-q'], { cwd: repo, env: ENV });
  const r = spawnSync(process.execPath, [CP, 'stage', 'build', '--kind', 'state'], { cwd: repo, encoding: 'utf8', env: { ...ENV, DO_IT_PROJECT_DIR: parent } });
  assert.equal(r.stdout.trim(), path.join(repo, '.do-it', 'build', 'state'));
  const l = spawnSync(process.execPath, [CP, 'ledger'], { cwd: repo, encoding: 'utf8', env: { ...ENV, DO_IT_PROJECT_DIR: parent } });
  assert.equal(l.stdout.trim(), path.join(repo, '.agents', 'history'));
});
