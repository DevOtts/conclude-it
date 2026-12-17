// do-it one-home: the vendored resolver passes the shared golden vectors and stays byte-identical to the canonical
// file (do-it core/paths/do-it-paths.mjs at e83e1c5). Authored by DevOtts (https://github.com/DevOtts).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as js from '../../plugins/conclude-it/lib/do-it-paths.mjs';
import { runVectors } from './vectors-runner.mjs';

const sha = (u) => crypto.createHash('sha256').update(fs.readFileSync(fileURLToPath(u))).digest('hex');

test('do-it-paths vectors', (t) => {
  const r = runVectors({ vectorsFile: fileURLToPath(new URL('./vectors.json', import.meta.url)), js, pyDir: null });
  assert.deepEqual(r.failures, []);
  if (r.python === 'missing') t.diagnostic('IMPLEMENTED-NOT-VERIFIED: python3 missing');
});

test('vendored files are byte-identical to the canonical ones (pinned sha256, do-it e83e1c5)', () => {
  assert.equal(sha(new URL('../../plugins/conclude-it/lib/do-it-paths.mjs', import.meta.url)), 'a3d6e0edf04e7bf5f3725eab5a7571d5c1500c7e75076bc106009320e907446e');
  assert.equal(sha(new URL('./vectors.json', import.meta.url)), '7eb8da3fbb96d49d1d2ada87bddd0d4e08e3312f6f56f8b4f3f8f02dfc36c1cc');
  assert.equal(sha(new URL('./vectors-runner.mjs', import.meta.url)), 'b562a851c633dad168c97811689806f873f4213541ef465ae5e5b5f4bdc5d4d2');
  assert.equal(js.DO_IT_PATHS_VERSION, '1.0.0');
});
