# diskalibi Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A macOS command and library that explains what filled the disk, removes what is safe, and proves what was freed.

**Architecture:** `scan` measures folders, `compare` finds growth, `plan` turns rules into proposed removals, `execute` carries them out behind one guard. The CLI only calls these. Every removal passes through `guard.ts`.

**Tech Stack:** TypeScript 7, Node's built-in test runner, no runtime dependencies.

**Spec:** `docs/2026-12-23-design.md`

## Global Constraints
- macOS 15.0 or newer; Node 22.18 or newer.
- No network calls, telemetry, sudo or runtime dependencies.
- Never follow links or leave the volume that holds the home folder.
- Rebuildable caches are deleted after confirmation; everything else goes to `/usr/bin/trash`. If that fails, keep the item.
- Default age limit: 14 days, using modification dates only.
- Every rule needs a source link. Copy nothing from GPL tools, CleanerML or Winapp2.
- Tests use `mkdtemp` folders and pass `home` explicitly. No test may touch the real home folder.
- Sizes are allocated blocks (`blocks * 512`), printed in decimal GB.

## Review Focus
1. A phone or external disk is mounted inside a scanned folder: skip it, and refuse to delete any item containing it. (Tasks 1, 3)
2. Run through `npx`, which itself uses `~/.npm`: never offer `_npx`, and explain why the npm cache was skipped. (Task 4)
3. A saved scan is corrupt or half-written: ignore it and continue. (Task 2)
4. macOS frees space late: wait for the reading to settle before the receipt. (Task 5)
5. Spotlight is off, so installed apps can't be listed: offer no leftovers. (Task 7)

## Files
| File | Job |
|---|---|
| `src/types.ts` | Shared types |
| `src/scan.ts` | Measure folders |
| `src/history.ts` | Save scans, find growth |
| `src/guard.ts` | Decide whether a path may be removed |
| `src/rules.ts` | Cleaning rules as data |
| `src/plan.ts` | Turn rules into proposed items |
| `src/leftovers.ts` | Find data from removed apps |
| `src/execute.ts` | Remove items, write log and receipt |
| `src/cli.ts`, `src/index.ts` | Commands; library exports |

Each has a matching `test/<name>.test.ts`.

---

### Task 1: Project and scanner

**Files:** Create `package.json`, `tsconfig.json`, `.gitignore`, `LICENSE` (Apache-2.0), `src/types.ts`, `src/scan.ts`, `test/scan.test.ts`

**Produces:**
```ts
type Folder = { bytes: number; recentBytes: number; complete: boolean }
type Skip = { path: string; reason: 'permission' | 'private' | 'other-volume' | 'error' }
type Scan = { version: 1; takenAt: number; root: string; free: number; total: number;
  folders: Record<string, Folder>; skipped: Skip[]; complete: boolean }
type ScanOptions = { home: string; all?: boolean; signal?: AbortSignal;
  onProgress?: (files: number) => void; deviceOf?: (path: string) => Promise<number> }
function scan(options: ScanOptions): Promise<Scan>
```

- [ ] **Step 1:** Run `git init`. Set `"type": "module"`, bin `diskalibi` to `dist/cli.js`, exports to `dist/index.js`, `files: ["dist"]`, and scripts `build` (`tsc`), `typecheck` (`tsc --noEmit`), `test` (`node --test "test/*.test.ts"`). Dev dependencies: `typescript`, `@types/node`. Enable `strict`, `erasableSyntaxOnly` and `rewriteRelativeImportExtensions`.
- [ ] **Step 2:** Write failing tests:
  - `counts a hard-linked file once`: two links to a 1 MB file; root bytes equal that file's `blocks * 512`.
  - `does not follow links`: a link to a sibling folder adds none of its size.
  - `skips another volume`: `deviceOf` returns a different number for `mounted/`; its files are absent, and `skipped` has reason `other-volume`.
  - `skips private folders unless all is set`: `Documents/a` is counted only with `all: true`.
  - `unreadable folder marks its parents incomplete`: `chmod 000` on a child gives `complete === false` up to the root.
  - `abort returns partial results`: an aborted signal resolves with `complete === false`; it does not throw.
- [ ] **Step 3:** Run `npm test`. Expected: FAIL, `scan` not found.
- [ ] **Step 4:** Implement `scan`. Process at most 32 folders at once. Add each file's size to all its parents. `recentBytes` counts files created within 7 days. Keep folders of 1 MB or more. Private: Desktop, Documents, Downloads, Pictures, Movies, Music, Library/Mobile Documents, Library/CloudStorage, Library/Mail, Library/Messages, Library/Containers, Library/Group Containers. A private skip marks parents incomplete; an other-volume skip does not. Use `statfs` for `free` and `total`.
- [ ] **Step 5:** Run `npm test && npm run typecheck`. Expected: PASS. Commit `feat: folder scanner`.

### Task 2: Growth and the `why` command

**Files:** Create `src/history.ts`, `src/cli.ts`, `test/history.test.ts`, `test/cli.test.ts`

**Consumes:** `Scan`, `scan`

**Produces:**
```ts
type Growth = { path: string; bytes: number; estimated: boolean }
function saveScan(dir: string, scan: Scan): Promise<void>
function loadScans(dir: string): Promise<Scan[]>
function pickBaseline(scans: Scan[], now: number): Scan | undefined
function compare(before: Scan, after: Scan): Growth[]
function estimateGrowth(scan: Scan): Growth[]
function main(argv: string[], io: { home: string; out: (s: string) => void;
  ask?: (q: string) => Promise<string> }): Promise<number>
```

- [ ] **Step 1:** Write failing tests:
  - `picks the scan closest to 7 days old`: ages 1, 6 and 20 days give the 6-day scan.
  - `ignores folders incomplete in either scan`: they do not appear in the result.
  - `new folder counts from zero` when its nearest recorded parent was complete before.
  - `reports the deepest cause`: `a` grew 1 GB and `a/b` grew 0.9 GB, so only `a/b` is listed.
  - `hides growth under 100 MB`.
  - `ignores a corrupt saved scan`: a file containing `{` is skipped and valid scans still load.
  - `first run says estimate`: `main([])` output contains `estimate`; a later run contains `Grew since`.
  - `shows unexamined space`: output contains `Not examined:`.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. Store scans in `Library/Application Support/diskalibi/scans/`, folder mode 0700 and file mode 0600, written to a temporary name and renamed. Keep the newest 30. For the deepest cause, replace a folder with its child while one child explains at least 80% of the growth. Unexamined is `total - free - root bytes`, never below zero.
- [ ] **Step 4:** Ctrl-C aborts the scan, prints results marked `incomplete`, saves nothing and exits 130.
- [ ] **Step 5:** Run `npm test && npm run typecheck`. Expected: PASS. Commit `feat: explain disk growth`.

### Task 3: Safety guard

**Files:** Create `src/guard.ts`, `test/guard.test.ts`

**Produces:**
```ts
type Identity = { dev: number; ino: number }
type Verdict = { ok: true; identity: Identity } | { ok: false; reason: string }
function check(path: string, options: { home: string; within: string;
  expect?: Identity; action?: Action['type']; deviceOf?: (path: string) => Promise<number> }): Promise<Verdict>
```

- [ ] **Step 1:** Write one failing test for each refusal, asserting `ok === false`: `/`; home itself; a parent of home; `.ssh`; `Library/Keychains`; every private folder from Task 1; a path outside `within`; a path that escapes through a linked parent; an item that is itself a link; a changed `ino`; an item containing another volume; a missing path. Add one test that an ordinary folder inside `within` is allowed. Add `allows only project node_modules in Documents, Desktop and Downloads`: allowed with `action: 'trash'`, `package.json` and a lockfile; refused with `delete`, without a lockfile, or for any other folder name.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement `check`. Resolve real paths before comparing whole path segments, never string prefixes. Unknown errors refuse.
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Commit `feat: removal guard`.

### Task 4: Rules and plan

**Files:** Create `src/rules.ts`, `src/plan.ts`, `test/plan.test.ts`

**Consumes:** `check`, `Identity`

**Produces:**
```ts
type Action = { type: 'delete' } | { type: 'trash' } | { type: 'command'; argv: string[] }
type Rule = { id: string; name: string; path: string; items: 'whole' | 'children';
  why: string; cost: string; processes: string[]; action: Action; source: string }
type Item = { ruleId: string; name: string; path: string; within: string; bytes: number;
  why: string; cost: string; action: Action; identity: Identity; selected: boolean }
type Plan = { items: Item[]; skipped: { name: string; reason: string }[] }
function plan(options: { home: string; rules?: Rule[]; all?: boolean; now?: number;
  running?: () => Promise<string[]> }): Promise<Plan>
```

Starter rules (find and record each tool's official documentation as `source`):

| ID | Path under home | Items | Action |
|---|---|---|---|
| `gradle` | `.gradle/caches` | children | delete |
| `npm` | `.npm/_cacache` | whole | `npm cache clean --force --cache <home>/.npm` |
| `yarn` | `Library/Caches/Yarn` | whole | `yarn cache clean` |
| `pnpm` | `Library/pnpm/store` | whole | `pnpm store prune` |
| `cocoapods` | `Library/Caches/CocoaPods` | whole | `pod cache clean --all` |
| `homebrew` | `Library/Caches/Homebrew` | whole | `brew cleanup --prune=14` |
| `xcode-derived` | `Library/Developer/Xcode/DerivedData` | children | delete |
| `chrome` | `Library/Caches/Google/Chrome` | children | delete |
| `node-modules` | found by search | each folder | trash |

- [ ] **Step 1:** Write failing tests:
  - `skips items changed within 14 days`: one new file deep inside an old folder is enough; the reason contains `used recently`.
  - `skips a cache while its tool runs`: the reason names the process.
  - `skips a command rule when the tool is not installed`.
  - `never offers _npx`.
  - `node_modules needs package.json and a lockfile beside it`; its age comes from the project's other files.
  - `finds projects anywhere under home`: `work/x/app` is found by default; `Documents/app` only with `all: true`, and its action is `trash`.
  - `every rule has a source, reason and cost`: loop over the rules; `source` starts with `https://`.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. Homebrew applies its own 14-day limit, so skip the age check for it and show its size as `up to`. Get processes from `ps -axo comm=`. Run commands from the home folder without a shell. Every item must pass `check`.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: PASS. Commit `feat: cleaning rules and plan`.

### Task 4b: General sweep

**Files:** Create `src/sweep.ts`, `test/sweep.test.ts`; modify `src/plan.ts`, `src/guard.ts`

**Produces:** `sweep(options: { home: string; all?: boolean; now?: number }): Promise<{ projects: Found[]; files: Found[] }>` where `Found = { ruleId: string; name: string; path: string }`. `Item` gains `review: boolean` (interactive confirmation only).

Build folders: `node_modules` (package.json and lockfile), `target` (Cargo.toml and Cargo.lock), `Pods` (Podfile.lock), `build` (build.gradle or build.gradle.kts), `.next` (package.json), `.dart_tool` (pubspec.lock).

- [ ] **Step 1:** Write failing tests: finds each build folder with its marker and ignores it without one; finds a large old file and an old installer; ignores a large recent file; review items start unticked with action `trash`; guard allows a single file in Documents with `trash` and refuses a folder there; hidden folders and `.app` bundles are not searched; an unclaimed app cache is offered, `com.apple.*` is not.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement, then run `npm test && npm run typecheck`. Expected: PASS. Commit `feat: general sweep`.

### Task 5: Removal and receipt

**Files:** Create `src/execute.ts`, `test/execute.test.ts`

**Consumes:** `Item`, `check`

**Produces:**
```ts
type Outcome = { path: string; ruleId: string; bytes: number;
  result: 'removed' | 'trashed' | 'skipped' | 'failed'; reason?: string }
type Receipt = { at: number; expected: number; freed: number; inTrash: number;
  outcomes: Outcome[]; notes: string[] }
type Tools = { trash: (path: string) => Promise<void>; run: (argv: string[]) => Promise<void>;
  free: () => Promise<number>; snapshots: () => Promise<number> }
function execute(items: Item[], options: { home: string; tools?: Partial<Tools>;
  signal?: AbortSignal }): Promise<Receipt>
function lastReceipt(home: string): Promise<Receipt | undefined>
```

- [ ] **Step 1:** Write failing tests:
  - `rechecks identity`: replace the folder after planning; result is `skipped` and the new folder still exists.
  - `keeps the item when Trash fails`: result is `failed` and the folder exists.
  - `trashed space is not counted as freed`: it appears only in `inTrash`.
  - `one failure does not stop the rest`.
  - `waits for free space to settle`: readings 100, 100, 150, 150, 150 report 50 freed.
  - `explains a gap as possible`: notes contain `Possible` when freed differs from expected by over 5%, and mention snapshots only when there are some.
  - `abort finishes the current item, then stops`: the rest are `skipped` and a receipt is still written.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. Call `check` with `expect` just before each removal. The free-space reading has settled after three equal readings one second apart, or after 10 seconds; the interval must be injectable for tests. Append outcomes to `log.jsonl` as they happen and write `receipt.json` at the end, both mode 0600.
- [ ] **Step 4:** Run `npm test`. Expected: PASS. Commit `feat: safe removal and receipts`.

### Task 6: `clean` and `receipt` commands

**Files:** Modify `src/cli.ts`, `test/cli.test.ts`; create `src/index.ts` exporting `scan`, `compare`, `plan`, `execute` and all types

- [ ] **Step 1:** Write failing tests:
  - `answering anything but y removes nothing`.
  - `without a terminal or --yes, prints the plan and exits 2`.
  - `--yes without --rule exits 2 and removes nothing`.
  - `--yes --rule gradle removes only gradle items`.
  - `an unknown rule or flag exits 2` and names it.
  - `typing a number toggles that item`.
  - `receipt with no history` prints `No cleanup yet`.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement with `node:util` `parseArgs` and `node:readline/promises`, matching the wording in the spec's examples. List skipped caches with their reasons. Replace control characters in printed paths with `?`.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: PASS. Commit `feat: clean and receipt commands`.

### Task 7: Leftovers from removed apps

**Files:** Create `src/leftovers.ts`, `test/leftovers.test.ts`; modify `src/plan.ts`

**Produces:** `function leftovers(options: { home: string; now?: number; installedIds?: () => Promise<string[]> }): Promise<Item[]>`

- [ ] **Step 1:** Write failing tests:
  - `offers an exact ID with no installed app`, unticked, with action `trash`.
  - `ignores similar names`: with `com.acme.film` installed, `com.acme.film.helper` is not offered; a folder named `Film` is never offered.
  - `ignores com.apple IDs`.
  - `offers nothing when the installed list is empty or fails`.
  - `ignores folders changed within 14 days`.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement for `Library/Caches` and `Library/Application Support`. An ID has at least three dot-separated parts. List apps with `mdfind` plus `/Applications` and `~/Applications`, and read IDs with `plutil`. Compare without regard to case. Rule ID: `app-leftovers`.
- [ ] **Step 4:** Run `npm test && npm run typecheck`. Expected: PASS. Commit `feat: app leftovers`.

### Task 8: Release check

**Files:** Create `README.md`, `CONTRIBUTING.md` (how to add a rule, source required), `.github/workflows/test.yml` (macOS runner)

- [ ] **Step 1:** Write the README: what it does, the three commands, what it will never do, known limits.
- [ ] **Step 2:** Run `npm run build && npm pack`, install the package in a temporary folder and run `diskalibi`. Expected: it runs, and the package holds only `dist`, README, LICENSE and `package.json`.
- [ ] **Step 3:** On the real Mac, run `diskalibi`, then `diskalibi clean` and answer `n`. Expected: `DeviceFS` is not entered and nothing is removed.
- [ ] **Step 4:** Commit `docs: readme and release checks`. Stop here: a real cleanup, pushing to GitHub and publishing to npm each need the owner's approval, and publishing also needs a trademark search.
