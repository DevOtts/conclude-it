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

test('vendored files are byte-identical to the canonical ones (pinned sha256, do-it 12385e2, 1.3.0)', () => {
  assert.equal(sha(new URL('../../plugins/conclude-it/lib/do-it-paths.mjs', import.meta.url)), '19b59ace87649825bae9c3605b3657008b4973cb9b9d1002fac43427baf6553d');
  assert.equal(sha(new URL('./vectors.json', import.meta.url)), '1fdbb13a9f0343fb439489475fa866c11998bdeb380e12f5fd0d98b2262f1ffd');
  assert.equal(sha(new URL('./vectors-runner.mjs', import.meta.url)), '973811ae08f0748e84341b032611657843d8345017867db09c337253b7535517');
  assert.equal(js.DO_IT_PATHS_VERSION, '1.3.0');
});
