# Changelog

All notable changes to conclude-it are documented here. This project adheres to
[Semantic Versioning](https://semver.org/).

## 2.4.1 — 2026-12-17

Patch release: `ledger convert` reads the INDEX.md formats real ledgers use, and `--repair` fixes ledgers 2.4.0
already converted from them.

### Fixed
- Row links that are repo-root-relative (`.agents/history/<alias>/<file>.md`), `./`-relative or absolute were copied
  into `index.md` and `log.md` as written. Those links break because `index.md` lives inside the ledger folder, and
  the row did not match its card, so the card was listed a second time. Every row link is now rewritten relative to
  the ledger folder, and rows are matched to cards by that path. A row whose link reaches no card keeps its link, is
  still listed, and is reported as a warning (counted in `rows whose card is missing`).
- A list-format `INDEX.md` (`- YYYY-MM-DD · [name](alias/file.md) — summary`, with `*` for `-`, ` - ` for ` · `,
  `-` for `—`, an optional outcome prefix such as `concluded-shipped:`, and the `- **name** (date, project) — summary
  [card](path)` form) was read as prose: its first line became the bundle `description` and every card was listed
  again. List items are now rows (date, link, summary, outcome). They never go to `# Notes`.
- The `description` comes only from prose before the first table or list. It is never taken from a list item or a
  table row. When there is no such prose, the default text is used.
- A table plus list items (the vault mirror tier) is parsed as both. Two rows for one card, whether table or list,
  are merged into one bullet (the first row wins, and its empty fields are filled from the later one) and reported
  (`duplicate rows merged`).
- A table row whose cells shifted (a missing alias cell) or whose card link is in another cell is matched to its
  card. Its alias and outcome come from the card. A link that a summary merely quotes never claims that card.
- `upsertIndexBullet` (closing a card on a converted ledger) treats a prefixed or percent-encoded bullet for the same
  card as that card, so it no longer appends a second bullet.

### Added
- `ledger convert --repair` (also `convert({ repair: true })` and `conclude-it ledger convert --repair`): for an
  `index.md` that is already OKF but was written by 2.4.0 with these defects, it rebuilds `index.md` from its own
  bullets, the rows left in its Notes, a list-shaped description (the summaries in it are recovered), and the cards.
  The result has normalised links, one bullet per card, no list items in Notes, and a reset description. It fixes
  `log.md` the same way (links relinked, one entry per card) and keeps its dates. A bullet's day comes from `log.md`,
  then its row, then the card. Idempotent; `--dry-run` writes nothing. On a clean ledger it reports `nothing to repair`.
  A 2.4.0 bullet that lost its link (a shifted row) cannot be relinked and stays as it is. With only an `INDEX.md`,
  `--repair` is the plain convert.
- Stats line: `list rows`, `duplicate rows merged`, `notes`.

## 2.4.0 — 2026-12-17

Minor release: the do-it "one home" layout (do-it 1.2.0, one-home CONTRACT v1.0) and an OKF v0.3 session ledger.

### Added
- `plugins/conclude-it/lib/do-it-paths.mjs`: the do-it-paths resolver, vendored byte-identical from do-it
  `core/paths/do-it-paths.mjs` (commit 12385e2, module 1.3.0; A5: `DO_IT_PROJECT_DIR` yields to the repository the working
  directory is in). conclude-it never forwards the host's project dir as the explicit project: `--repo` / `--root` are
  the user-named repo, and the default is the working directory. Notices use `stageNotice()`. Golden vectors and runner in `tests/paths/`;
  a test pins the sha256 of all three files.
- `scripts/ledger.mjs convert [--dry-run] [--root PROJECT | --ledger DIR] [--json]` (zero dependencies; also
  `convert()` for do-it migrate). Backfills `type: Session Card` and `title` (first `# ` heading, else `session`,
  else the file name) on every card; renames a non-OKF `status` to `x-conclude-it-outcome` in place (a plain value
  YAML would reject or cut at ` #` is quoted whole); every other line and the body stay byte-identical, except a
  byte-order mark before the opening `---`, which OKF does not allow. A card without frontmatter gets a two-key
  block. The `INDEX.md` table becomes `index.md` (bundle-root frontmatter `okf_version: "0.3"`, one `# YYYY-MM`
  section per month, newest first, one bullet per row, cards with no row listed too, undated ones under
  `# Undated`) and `log.md` (`## YYYY-MM-DD`, newest first). `INDEX.md` -> `index.md` goes through a temp name
  (`git mv` when tracked), and an interrupted rename is completed by the next run. Idempotent; `--dry-run` writes
  nothing (no lock, no temp file). Reports cards whose frontmatter a YAML parser will reject (left as is).
- `plugins/conclude-it/bin/conclude-it.mjs` (and the `bin/conclude-it` shell wrapper): `conclude-it ledger convert --root R [--dry-run]`,
  the entry point do-it migrate calls through `DO_IT_CONCLUDE_CLI` (exit 0 = converted or already converted; any
  other exit = failed, nothing written). `do-it migrate` touches `.agents/` only through its explicit `--ledger` step.
- `scripts/conclude-paths.mjs config|stage|ledger|home`: prints where conclude-it reads and writes in a project.
- `ledger-card upgrade --do-it-run RUN_ID` (or env `DO_IT_RUN_ID`) finds a do-it run's stub card by
  `x-do-it-run`; `--mirror DIR` writes the card and the index/log of the vault mirror tier; `--title`, `--outcome`.

### Changed
- Ledger cards follow the OKF profile: `type: Session Card`, `title`, `description` first, the existing keys
  kept, the outcome in `x-conclude-it-outcome`, `generated: { by: "conclude-it/<version>", at }`, `x-do-it-run`
  in a do-it run. A closed card has no `status` (absent = stable); closing a do-it stub drops its `status: draft`.
  Open cards are found by `x-conclude-it-outcome: open` or the older `status: open`.
- The ledger is `ledgerDir()` of `--repo` (`<main checkout>/.agents/history`; worktrees share it). Its index is
  decided per folder: `index.md` present -> a bullet in its month plus a `log.md` entry; only an old `INDEX.md`
  (exact name, so case-insensitive disks are handled) -> the table row as before plus a notice to convert;
  neither -> a new `index.md` + `log.md`.
- `.taskstate/implementation` is read through the resolver: `.do-it/build/state/implementation`, or the legacy
  `.taskstate/` of a checkout not yet migrated (one notice per run, nothing created).
- The setup file is `.do-it/conclude/config.md` (legacy `.conclude-it/config.md` until `do-it migrate`).
- A CLOSEOUT.md that `archive-package` generates carries the OKF profile (`type: Archive Closeout`); hand-written
  ones are not touched. Debrief notes the bundled session-debrief creates use `type: Debrief`.
- `build-report.py`: an embed path resolves in either layout (old prefix <-> `.do-it/...`), and an embedded
  report's OKF frontmatter is not rendered.
- SKILL.md files, `references/ship-pipeline.md`, README ("Where files go") and `qa/dryrun-scenarios.md` name the
  new paths.

- `resolveStatusWrite` no longer guesses a developer checkout path: `DOIT_STATUS_WRITE`, an installed build-it, or a
  `status-write.mjs` on PATH. Test fixtures use invented aliases and names only.

### Tests
- `tests/ledger/` (anonymised fixture shaped like a real ledger: unsorted rows, an escaped pipe, a short and an
  overflowing row, a row without a card, cards without rows or frontmatter, CRLF + BOM, a stub, a foreign type),
  `tests/paths/` (vectors, sha256 pin, legacy fallback, build-report paths, grep gate for old prefixes).
  `OKF_LINT=<do-it>/scripts/okf-lint.mjs` runs do-it's okf-lint on the generated ledger (skipped otherwise).

## 2.3.1 — 2026-12-17

Patch release. The helper skills are now also hidden from the `/` menu while the do-it conductor is installed.

### Changed
- `menu-visibility.mjs` now toggles every skill of the plugin (session-debrief), not only the lifecycle skill.
  With do-it installed and enabled they get `user-invocable: false`; without it, or when disabled, they
  are restored. They stay callable by the lifecycle skill and by the model (the Skill tool).
  `IT_COMPANION_MENU=show` brings them back. Directories under `skills/` without a `SKILL.md` are ignored.
- Added test MV-12 (multi-skill plugin: all hidden with do-it, all restored without).

## 2.3.0 — 2026-12-17

Minor release: a SessionStart hook that keeps the slash menu tidy when the do-it conductor is installed.

### Added
- `plugins/conclude-it/hooks/menu-visibility.mjs`, registered as a `SessionStart` hook. While the
  do-it conductor plugin is installed and enabled, it sets `user-invocable: false` on the
  `conclude-it` skill so the lifecycle stage is not listed twice in the `/` menu (do-it offers it
  as `/do-it:conclude`). Without do-it it keeps or restores `user-invocable: true`, so a standalone
  install keeps its `/conclude-it` command. It edits only the installed copy under
  `<config>/plugins/cache/`, never a dev checkout, never touches the bundled `session-debrief`
  skill, and never fails the session.
- Override with `IT_COMPANION_MENU=show|hide` (force the command visible or hidden).
- Tests: `plugins/conclude-it/hooks/menu-visibility.test.mjs` (10 cases, MV-*), picked up by `npm test`.

### Notes
- No other behaviour change. The CP-03 archive fixes after 2.2.0 (R4 to R6, ending with the FIFO
  class) were already listed under 2.2.0 and are unchanged.
- **Whole-repo installs.** When a marketplace installs the whole repo (the do-it `devotts` marketplace does), the plugin root is the repo root and the loaded skill is the root `SKILL.md`. A repo-root `hooks/hooks.json` now registers the same script, and the hook also toggles the root `SKILL.md` when its `name` matches. Checked in real sessions: hidden while do-it is enabled, restored after it is disabled.

## 2.2.0 — 2026-11-07

Minor release, from do-it 1.1: guarded archive S4 (A1-02, A1-04), Step 0 doc-it audit (A1-03),
close in place for `0-done/` packages (A1-05), debrief doc-it expiry (K2-01), and the
`[skip] doc-it not installed` rule (K2-03, D14).

### Requires
- build-it >= 4.2.0 for close in place (`status-write close` without `--move`) and the crash-safe
  `close --move`.
- doc-it >= 0.1.0 is optional; without it the doc-it steps print `[skip] doc-it not installed: ...`
  and exit 0.

### Changed
- S4 archive has one way into `0-done/`: `scripts/archive-package.mjs`. A package with `status.json`
  takes the guarded close (`ledger-card close` → `status-write close --move`); unverified tasks
  without an owner note are REJECTED and the tasks are named. A package without `status.json` is
  DENIED until a CLOSEOUT exists; S4 writes it from doc-it's template (`doc-it template closeout`,
  no local copy), one row per piece, and lints it with `doc-it check closeout` before it lands.
  The bare `git mv` instruction is gone.
- `ledger-card close` closes a package already in `0-done/` in place (no `--move`), accepts
  `--dir`, and reports PARTIAL_FAILED when a close dies between the freeze and the move; a re-run
  completes the move.

### Fixed (CP-03 adversarial review, G-2)
- **A1-H1** a hand-set `closed: true` was resumed as PARTIAL_FAILED and moved. `ledger-card close`
  now reports it REJECTED (tampered) when status-write refuses to resume a freeze it did not record
  (needs build-it 4.2.0 with the freeze digest). Step 0 counts every doc-it finding kind, including
  `done_closed_unverified`.
- **A1-H2** regression: an empty board is refused both by `status-write close --move` directly
  (build-it 4.2.0) and by S4 without an owner note.
- **A1-M1** deleting a tracked `status.json` sent the package down the CLOSEOUT path. S4 now checks
  git: a board tracked at HEAD, or present in the package's history, but missing from the working
  tree is DENIED (board deleted; restore it and use the guarded close). Never the CLOSEOUT path.
- **A1-M2** regression: CLOSEOUT rows with `shipped` evidence "yes" or a `dropped` reason "."
  are REJECTED by doc-it `check closeout` (doc-it's stricter evidence lint), nothing written.
- **A1-L1** S4 refuses a symlinked package dir (the link would move, the content would not).
- **R2-A1-M3** (round 2) a deleted board escaped the git check through a rename (`git mv` + `git rm`
  in one commit), an uncommitted `mv` + `rm`, or `--dir …/DEMO` on a case-insensitive filesystem.
  S4 now resolves the package to its real on-disk path and case (`realpath.native`), matches git
  paths case-insensitively when `core.ignorecase` is set, follows every tracked file of the package
  (`git log --follow`) to the folders it lived in and DENIES when any of them held a `status.json`,
  and DENIES an uncommitted deletion of a `status.json` whose folder is gone or shares files with
  the package.
- **R2-L2** (round 2) a board git never saw (never committed, or no git) could be deleted to open the
  CLOSEOUT path. S4 now DENIES it when the package still holds a `STATUS.md` rendered by the board
  writer (its marker line) or a `plan.json`. A hand-written legacy `STATUS.md` does not block.
- **R2-L3** (round 2) regression: a freeze whose owner note is rewritten is REJECTED on the re-run
  (the fix is in build-it: `board_sha256` covers the close entry).
- **R3-A1-M5** (round 3) the rename follow was beaten by 301 new files (the 300-file cap) or by a
  rename made together with a rewrite (below git's 50% rename similarity). S4 no longer follows files.
  It runs one uncapped history query over every `status.json` in the repo, on all refs
  (`git log --all -m --no-renames --diff-filter=D`; with `--no-renames` a rename is a delete), plus
  every `status.json` deleted from HEAD or the index but not committed. A board that vanished this way
  and is not accounted for (a `status.json` back at that path, the path inside `0-done/`,
  `<parent>/0-done/<name>/status.json` on disk, or an owner note recorded in a `0-done/` CLOSEOUT)
  DENIES the CLOSEOUT path for every package, whether or not its folder still exists (a stub folder
  would otherwise hide it). `--owner-note` naming that board's folder lets the archive go on; the
  note is recorded in the CLOSEOUT (`<!-- archive-package owner-note boards: … -->` plus a visible
  line), so later archives count the board as accounted for. Outside `docs/implementation(s)/` a
  `status.json` counts when any committed version of it was a board.
- **R3-L3** (round 3) a board left only on a history unrelated to HEAD (`git checkout --orphan`) is
  treated as lost too, and every history lookup uses `--all`.
- **R3-A1-M6** (round 3) the deleted-board check asked the `--repo` repo, so `--repo` pointing at an
  empty folder or an unrelated repo, or a package inside a submodule, skipped it. S4 now takes the git
  top from the package itself (`git -C <pkg.dir> rev-parse --show-toplevel`, the innermost repo) and
  refuses (usage, exit 2, nothing moved) a package dir outside `--repo`, or one inside a git repo
  whose top differs from `--repo`'s (a submodule or nested repo), naming the repo to pass instead.
- **R4-A1-M7** (round 4) any file named `status.json` at a lost board's old path or in
  `0-done/<name>/` counted as accounting for it: an empty untracked placeholder, or a copy of another
  package's closed board. Now a board back at its old path accounts only when it is a status board whose
  `implementation` is its folder's name and git tracks it or its bytes are a committed version of that
  path. A `0-done/<name>/status.json` accounts only when its `implementation` is `<name>`, it is
  `closed: true` backed by a close entry by conclude-it with a `board_sha256`, and build-it
  `status-write validate` accepts it (run through `DOIT_STATUS_WRITE` or an installed build-it; when
  the writer cannot be found S4 is `DENIED: cannot verify`). A board deleted from a `0-done/` folder
  (an archived package moved back out) is no longer skipped. A repo whose archived boards predate the
  freeze (legacy `closed: false`) is DENIED until the owner closes them in place
  (`archive-package --impl <name> [--owner-note …]`) or names them once in `--owner-note`.
- **R4-A1-M8** (round 4) in a shallow clone the commit that deleted a board is cut off, and every git
  failure read as "no history" (`g()` returned `''`), so `GIT_CEILING_DIRECTORIES` or a broken repo
  skipped every board check. On the no-board path S4 now DENIES a shallow clone ("shallow clone: board
  history unknown; run git fetch --unshallow, or pass --owner-note"; the note is recorded in the
  CLOSEOUT), DENIES (`git error`) any history query that exits with a code it is not expected to, and
  DENIES when git sees `--repo` but not the package from its own folder. Outside git altogether
  (neither `--repo` nor the package is in a repo) the history checks are skipped, as before.
- **R4-L7** (round 4) `--owner-note` matched a board's folder case-insensitively, so on a
  case-sensitive repo `DEMO` accounted for `demo`'s board. It now matches case-insensitively only
  when `core.ignorecase` is set.
- **R6-A1-M9** (round 6) git quotes a path with non-ASCII bytes, a tab, a newline or a `"` unless
  asked for NUL-separated output, so a board lost under `migração/` came back as
  `"…/migra\303\247\303\243o/status.json"`, was skipped, and the boardless package that replaced it
  took the CLOSEOUT path (`CLOSED_MOVED`). Every git query whose output S4 or `debrief-doc-check`
  parses as paths now uses `-z` (`log -z --name-only`, `log -z --raw`, `ls-files -z`,
  `diff --name-only -z`) and runs with `-c core.quotePath=false`; `rev-parse --show-toplevel` drops
  only git's trailing newline. Pathspecs on a case-insensitive repo are `:(icase,literal)`, so a
  folder named `a[1]` no longer also matches `a1`.
- **R6 FIFO class** (round 6) a FIFO or a `/dev/zero` symlink as a package's `status.json`,
  `CLOSEOUT.md`, `STATUS.md`, or as a lost board's `0-done/<name>/status.json`, hung archive-package
  and `ledger-card close` (a blocking read); a dangling symlink `status.json` read as "no board". Board
  files are now read only as regular files of at most 64 MiB, opened `O_NONBLOCK | O_NOFOLLOW` and
  checked with `fstat` on the same descriptor. Anything else is `DENIED: unreadable board` (archive-package)
  or `REJECTED: … unreadable board` (`ledger-card close`), at once, nothing moved. A CLOSEOUT in another
  `0-done/` folder that is not a regular file is not read (its owner-note record does not count).

### Added
- Step 0 archive audit: `scripts/archive-audit.mjs` runs `doc-it check archive` and reports; it
  never fixes or writes. Without doc-it: `[skip] doc-it not installed: check archive`, exit 0.
- `scripts/docit-locate.mjs`: finds doc-it via `DOC_IT_CLI`, else the newest installed plugin copy.
- Step 2 expiry check: `scripts/debrief-doc-check.mjs` runs `doc-it check expiry` on the pages the
  session touched and gives the verdict lines; it never rewrites a page. Fact-kind homes (DS-1) are
  reported as "not yet checked" (doc-it has no lookup yet). Eval `evals/doc-it-expiry.yaml`.
- `package.json` with `npm test` (quoted globs) and tests under `tests/`.

## 2.1.1 — 2026-10-18

Patch release, from the first real run of the do-it harness.

### Changed
- The marketplace is named `conclude-it`, and the install line is `conclude-it@conclude-it`. plan-it,
  review-it, conclude-it and do-it all called theirs `devotts`, so adding two of them clashed;
  `devotts` is now only the do-it hub. Someone who added this repo as `devotts` should remove that
  entry and add `conclude-it`. Nothing else changes.

## 2.1.0 — 2026-10-18

Minor release. conclude-it works with sessions registered by init-it and closes an implementation
through build-it's status writer.

### Added
- `scripts/ledger-card.mjs` (Step 2.5): `upgrade` rewrites a card that `/init-it` opened, in the same
  file and the same INDEX row, to `concluded` or `shipped`, keeps `implementation:` and extends it
  with what the session touched, and sets the session's `ended_at` in `status.json`. With no open
  card it writes the card as before. `close` closes an implementation through `status-write`: it ends
  the open sessions, refuses to move the folder to `0-done` while any task is not `verified` unless
  an owner note is given, and a board with no tasks also needs the owner note. It never edits
  `status.json` by hand.

## 2.0.0 — 2026-10-14

Major release: conclude-it moves to 2.0.0 together with the rest of the *-it
lifecycle family (prompt-it 1.0.0, plan-it 5.0.0, build-it 4.0.0, review-it 2.0.0,
parallel-lifecycle 1.0.0). No behaviour change beyond 1.2.0; the do-it
finish-line gate is carried unchanged. Version bump in `plugin.json`,
`marketplace.json` and `SKILL.md` frontmatter.

## 1.2.0 — 2026-10-14

New: **do-it finish-line gate** (companion change for the do-it program).

When `.do-it/finish-line.json` exists (root from `DO_IT_HOME`, else the main
checkout's `.do-it`), conclude-it refuses to close (G-13) while a row is
unaccounted (OPEN), a worker is live, or a wake-up is pending, and names each
one. DONE, PARKED and BLOCKED rows with evidence or a reason count as accounted.
Sessions without a finish line are unaffected. Under a do-it run the close ends
with an atomic `it-result/1`. Minor bump: additive gate, no behaviour change
outside do-it runs.

## 1.1.0 — 2026-08-26

New: **the first-run setup interview** — per-repo memory, saved inside the repo.

The first close in a repo now resolves five facts before anything depends on
them: **docs home** · **second brain path** (Obsidian or similar) · **second
brain scope** (global / per-project — or "just say the word" and conclude-it
inspects the vault and *proposes* where session knowledge is filed, with the
guess labeled as a guess) · **deploy skill** (recommends creating or pointing to
a `<project>-deploy` skill with the repo's exact deploy instructions, and offers
to scaffold it) · **debrief skill** (same shape: `<project>-debrief`, else the
bundled generic).

- **Detect first, then ask**: candidate docs folders, existing
  `*deploy*`/`*debrief*` skills, and vault signals are pre-scanned so the ONE
  batched interview arrives pre-answered for confirmation. Repos whose existing
  agent instructions already answer the questions are treated as configured —
  no nagging.
- **Stored in the repo**, not globally: a `## conclude-it — project setup`
  block in `CLAUDE.md` / `AGENTS.md` / `.conclude-it/config.md`. A different
  repo without the block interviews again there. Global defaults are written
  only when the user explicitly says "save this globally", and per-repo blocks
  always override them.
- **Wired into the flow**: Step 2 runs the configured `debrief_skill` (the
  bundled `session-debrief`'s Phase 0 reads the block too), Step 2.5 mirrors
  the ledger card per the second-brain scope, ship-pipeline S2 deploys via the
  configured `deploy_skill` — and every `none` degrades inline with the
  create-a-skill recommendation repeated once in the verdict.

## 1.0.1 — 2026-08-26

Positioning + cross-agent portability release. No behavior change on Claude Code.

- **New headline.** The README now leads with the pain, not the family slogan:
  *"Done" is a claim. Concluded is proven.* — stop closing sessions on hope.
- **Full-ecosystem install docs**, matching the build-it convention: per-agent
  sections (Claude Code · Codex · OpenClaw · Cursor · VS Code + Copilot ·
  Copilot CLI · Kiro · others), the two universal installers
  (`npx skills add DevOtts/conclude-it -a <agent>`, `gh skill install
  DevOtts/conclude-it`), and a **Platform compatibility** table covering the
  same 18-row agent matrix (Claude Code native; 70+ agents via the Agent
  Skills standard).
- **Portability contract in the root `SKILL.md`** (the file every non-Claude
  agent installs): an explicit graceful-degradation section — `/iterate` and
  `/full-qa` phases run inline when absent; the HTML report machinery degrades
  to a `CONCLUDE_REPORT.md` with the identical honest structure; a missing
  debrief skill degrades to inline capture *including* the
  promotion/supersession sweep; and whatever ran inline is **named in the
  verdict** rather than silently absorbed. The root SKILL.md is confirmed
  self-contained: the ship pipeline is carried inline, so single-file installs
  run the full ritual.

## 1.0.0 — 2026-08-26

Initial public release — but not a first draft. conclude-it 1.0.0 is the public
merge of two field-hardened private skills that closed real sessions for months:

- **`exit-it`** (the session-close ritual: debrief → ledger card → mid-flight
  verification → subagent reaping → footprint sweep → stop-gate → verdict;
  itself the successor of `exit-session`), and
- the private **`conclude-it`** (the ship ritual: local gate → merge+deploy →
  prod gate → archive → backlog → PM board → CONCLUDE_REPORT.html).

The two-skill split was the bug generator: the controlled-sessions sweep existed
twice and drifted, the "did the debrief already run?" guard crossed a file
boundary on model memory, and users had to decide which command to type. 1.0.0
removes the seam:

- **One front door.** A mechanical Step-0 triage (deploys run? merges pending?
  DoD met without prod verification?) picks the leg; ambiguous cases get exactly
  one question, and nothing deploys on a guess.
- **Progressive disclosure.** The always-loaded core carries the close ritual;
  the ship pipeline lives in `references/ship-pipeline.md` and is read only when
  triage says ship-shaped — plain daily closes never pay for it.
- **One implementation of everything.** Debrief, ledger card, mid-flight +
  controlled-sessions verification, reaping, and the footprint sweep each exist
  exactly once, in the core, for both legs.
- **Durable debrief guard.** "Already debriefed?" is answered from artifacts on
  disk, never from model recall (long/compacted sessions broke the old guard).
- **Supersession sweep** (new, in the bundled `session-debrief`): every
  behaviour change also greps the docs for the OLD behaviour's terms; each hit
  is updated in place or flipped to `status: deprecated` with a forward pointer —
  never two "current" docs describing two versions of one feature.
- **Deterministic reporting.** `CONCLUDE_REPORT.html` is rendered by
  `build-report.py` from a small JSON manifest an agent authors — light/dark
  toggle, gates scoreboard, per-item badge cards with "How to test" blocks,
  embedded markdown reports; RED/UNVERIFIED items are first-class.

Field lessons baked in as hard rules: exact-PID kills only (a grep-kill once took
out another session's gate process), ownership proven before any delete (a glob
nearly removed another session's six-week-old file), secrets-at-rest swept first
and verified absent, and orchestrators never close while a dispatched worker is
still running unowned.
