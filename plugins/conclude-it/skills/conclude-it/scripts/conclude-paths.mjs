#!/usr/bin/env node
// conclude-paths.mjs - where conclude-it reads and writes in a project (do-it one-home layout), through the vendored
// do-it-paths resolver. Read-only: prints paths, creates nothing. Zero dependencies, Node 18+.
// Authored by DevOtts (https://github.com/DevOtts).
//
//   conclude-paths config [--repo R]              the setup file: .do-it/conclude/config.md (legacy .conclude-it/config.md)
//   conclude-paths stage <stage> [--kind K] [--repo R]   a stage folder readers and writers use (e.g. build --kind state)
//   conclude-paths ledger [--repo R]              the session-history ledger (<main checkout>/.agents/history)
//   conclude-paths home [--repo R]                the do-it home (finish-line.json lives here)
// A legacy (or nested plan) folder in use prints the resolver's stageNotice() on stderr, e.g. "legacy folder <dir> in use — run do-it migrate".
// Exit: 0 ok | 2 usage (unknown stage or kind included).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageDirActive, stageNotice, ledgerDir, doItHome, DO_IT_STAGES } from '../../../lib/do-it-paths.mjs';

export function resolve(cmd, { repo, stage, kind } = {}, env = process.env) {
  const project = path.resolve(repo || process.cwd());
  const opts = { project, cwd: project, env };
  if (cmd === 'config') { const a = stageDirActive('conclude', opts); return { path: path.join(a.dir, 'config.md'), legacy: a.legacy, dir: a.dir, notice: stageNotice(a) }; }
  if (cmd === 'stage') { const a = stageDirActive(stage, { ...opts, kind }); return { path: a.dir, legacy: a.legacy, dir: a.dir, readOnly: a.readOnly, notice: stageNotice(a) }; }
  if (cmd === 'ledger') return { path: ledgerDir(opts), legacy: false };
  if (cmd === 'home') return { path: doItHome(opts), legacy: false };
  throw new TypeError(`unknown command ${cmd}`);
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const usage = () => { process.stderr.write('usage: conclude-paths config|ledger|home [--repo R] | stage <stage> [--kind state|reports] [--repo R]\n'); return 2; };
  const [cmd, ...rest] = argv; const flags = {}; const pos = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--repo' || rest[i] === '--kind') { if (i + 1 >= rest.length) return usage(); flags[rest[i].slice(2)] = rest[++i]; } else if (rest[i].startsWith('--')) return usage(); else pos.push(rest[i]);
  }
  if (!['config', 'stage', 'ledger', 'home'].includes(cmd) || (cmd === 'stage' ? pos.length !== 1 : pos.length)) return usage();
  if (cmd === 'stage' && !DO_IT_STAGES.includes(pos[0])) return usage();
  let r; try { r = resolve(cmd, { repo: flags.repo, stage: pos[0], kind: flags.kind }, env); } catch (e) { if (e instanceof TypeError) return usage(); throw e; }
  if (r.notice) process.stderr.write(`${r.notice}\n`);
  process.stdout.write(`${r.path}\n`);
  for (const ro of r.readOnly || []) process.stdout.write(`${ro}\t(read-only legacy, read it too)\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
