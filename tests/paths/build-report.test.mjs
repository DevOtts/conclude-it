// build-report.py path handling across the one-home move: an embed path in the old layout resolves after
// `do-it migrate`, a `.do-it/...` path resolves in a project not yet migrated, and an embedded OKF report renders
// without its frontmatter. Authored by DevOtts (https://github.com/DevOtts).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../plugins/conclude-it/skills/conclude-it/build-report.py');
const tmp = [];
after(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });
const hasPy = spawnSync('python3', ['--version']).status === 0;

function build(root, embedPath) {
  const manifest = path.join(root, 'manifest.json');
  fs.writeFileSync(manifest, JSON.stringify({ title: 'T', output: 'out/CONCLUDE_REPORT.html', sections: [{ heading: 'H', cards: [{ id: 'E1', title: 'x', embeds: [{ path: embedPath, label: 'Full report' }] }] }] }));
  const r = spawnSync('python3', ['-I', PY, manifest], { cwd: root, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, html: fs.existsSync(path.join(root, 'out/CONCLUDE_REPORT.html')) ? fs.readFileSync(path.join(root, 'out/CONCLUDE_REPORT.html'), 'utf8') : '' };
}
const mk = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'br-'))); tmp.push(d); return d; };

test('BR-01 an old-layout embed path finds the migrated report; frontmatter is not rendered', (t) => {
  if (!hasPy) { t.diagnostic('IMPLEMENTED-NOT-VERIFIED: python3 missing'); t.skip('python3 missing'); return; }
  const root = mk();
  fs.mkdirSync(path.join(root, '.do-it/build/reports/run1'), { recursive: true });
  fs.writeFileSync(path.join(root, '.do-it/build/reports/run1/FINAL-REPORT.md'), '---\ntype: Build Report\ntitle: "run1"\n---\n# Final report body\n');
  const r = build(root, '.build-it-reports/run1/FINAL-REPORT.md');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.html, /# Final report body/);
  assert.doesNotMatch(r.html, /type: Build Report/);
});

test('BR-02 a .do-it embed path finds the legacy folder of a project not yet migrated; plain paths still work', (t) => {
  if (!hasPy) { t.skip('python3 missing'); return; }
  const root = mk();
  fs.mkdirSync(path.join(root, '.taskstate/x'), { recursive: true });
  fs.writeFileSync(path.join(root, '.taskstate/x/STATUS.md'), '# legacy status\n');
  const r = build(root, '.do-it/build/state/x/STATUS.md');
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.html, /# legacy status/);
  fs.writeFileSync(path.join(root, 'plain.md'), 'plain body\n');
  assert.match(build(root, 'plain.md').html, /plain body/);
  const miss = build(root, '.do-it/build/state/x/NOPE.md');
  assert.equal(miss.code, 2); assert.match(miss.out, /WARNING: embed not found/);
});
