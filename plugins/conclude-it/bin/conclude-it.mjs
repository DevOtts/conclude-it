#!/usr/bin/env node
// conclude-it CLI entry point for other tools (do-it migrate sets DO_IT_CONCLUDE_CLI to this file).
//   node conclude-it.mjs ledger convert --root <main checkout> [--dry-run] [--repair] [--ledger DIR] [--json]
// Exit 0: converted, or already converted (idempotent). Any other exit: failed, nothing written.
// Zero dependencies, Node 18+. Authored by DevOtts (https://github.com/DevOtts).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as ledgerMain } from '../skills/conclude-it/scripts/ledger.mjs';

export function main(argv = process.argv.slice(2), env = process.env) {
  if (argv[0] === 'ledger') return ledgerMain(argv.slice(1), env);
  process.stderr.write('usage: conclude-it ledger convert --root <dir> [--dry-run] [--repair]\n');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
