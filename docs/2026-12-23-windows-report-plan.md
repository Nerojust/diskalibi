# diskalibi on Windows (0.3): build plan for the report

**Goal:** `diskalibi` shows what grew and what is biggest on Windows. It cannot delete any of the user's files.

**Approach:** add a third system to `src/platform.ts` that can report but not clean. Fix the places that assume `/` in paths. Test on GitHub's Windows computers, then on a real PC.

**Design:** `docs/2026-12-23-linux-windows-design.md` (approved). Codes such as W1 point to its gap analysis.

## Rules for every task
- TypeScript, no runtime dependencies, Node 22.18 or newer. Failing test first, then the code, then a commit.
- Mac and Linux behaviour does not change. Their tests keep passing, and a list-only sweep of the owner's Mac matches the version before.
- The report only reads names, sizes and dates. It never opens a file, because opening an online-only OneDrive file downloads it.
- The only files it writes or removes are its own, in `%LOCALAPPDATA%\diskalibi`.
- No Claude credit in commits. Publishing needs the owner's approval each time.

## Most likely to go wrong
1. Online-only OneDrive files are counted at full size, or get downloaded (task 3).
2. OneDrive folders look like links to Node, so everything inside is missed (task 3).
3. A junction such as `Application Data` is followed, so files are counted twice or forever (task 3).
4. `clean`, or code using the library, deletes something anyway (task 1).
5. Files that share storage are counted twice, because their numbers were rounded (task 3).

---

### Task 1: Windows is known, and cannot clean
**Files:** `platform.ts`, `guard.ts`, `plan.ts`, `cli.ts`, new `src/windows.ts` and `test/windows.test.ts`

**Produces:** `export const windows: Platform` with `id: 'windows'`, and a new `Platform` field `cleans: boolean` (true for Mac and Linux)

- [ ] Test: `thisPlatform('win32')` returns `windows`. Another system, such as `freebsd`, is still refused. This replaces the earlier test that expected Windows to be refused
- [ ] Test: with `cleans: false`, `check()` refuses every path, `plan()` offers nothing, and `execute()` leaves a throwaway file in place, even when given an item made by hand
- [ ] Test: `diskalibi clean`, with or without `--yes`, `--trash` or `--rule`, says "Cleaning is not ready on Windows yet. Nothing was removed." and exits 2 before searching
- [ ] Test: on Windows, the report does not suggest `diskalibi clean`, and `--help` says cleaning is not available there yet
- [ ] Test: `dataDir` is `%LOCALAPPDATA%\diskalibi` when that is a full path, otherwise `AppData\Local\diskalibi` in the home folder

### Task 2: Paths and tests on Windows (W1)
**Files:** `cli.ts`, `guard.ts`, `projects.ts`, `ui.ts`, `test/helpers.ts`, `.github/workflows/test.yml`

- [ ] Add `windows-2025` to GitHub's tests, with Node 22 and 24
- [ ] Replace each `/` that splits or joins a disk path with Node's `sep`: `cli.ts` (`biggest`), `guard.ts` (`isSynced` and the package check), `projects.ts` and `ui.ts`. Leave `/` alone in web addresses and in command lines read from Mac and Linux
- [ ] Test on Windows: `biggest` names the deepest folder that explains the size, and `show` prints `~\Documents\x`
- [ ] Tests for scanning, history, sizes and the report run on Windows. Tests for cleaning are skipped there, each with the reason "cleaning is not available on Windows"
- [ ] `git grep` for `'/'` in `src/`, and explain in the commit why each remaining one is correct

### Task 3: Reading the disk correctly
**Files:** `scan.ts`, `windows.ts`

Node reports the space a file really takes on disk in `stat.blocks`, not its full length ([libuv source](https://github.com/libuv/libuv/blob/v1.x/src/win/fs.c)). Online-only, compressed and mostly empty files should therefore count correctly without extra code. The tests must prove it.

- [ ] Test on Windows: a 100 MB sparse file made with `fsutil` counts as almost nothing
- [ ] Test on Windows: a junction and a folder link are not followed, and a junction pointing at its own parent does not loop
- [ ] Test: an entry that Node calls a link, but that `lstat` calls a folder, is searched. Some OneDrive folders may appear this way
- [ ] Test (W2): two different files whose identity numbers differ only beyond 2^53 are counted separately. Read these with `lstat(path, { bigint: true })`, only for files that have more than one copy, so the scan stays fast
- [ ] Test (W3): a file more than 260 characters deep is counted. A folder without permission is listed as "Not examined", and the scan continues
- [ ] Test: a file in use by another program is still counted
- [ ] Compare a scan of a GitHub computer's user folder with the space Windows reports for the same files. They must agree within 1%

### Task 4: What the report leaves out, and how it looks
**Files:** `windows.ts`, `cli.ts`, `bin.ts`

- [ ] Without `--all`, leave out Desktop, Documents, Downloads, Music, Pictures, Videos and folders named `OneDrive` or `OneDrive - <company>`, because OneDrive often takes over the first few. The report lists them as "private folders: add --all to include them"
- [ ] Test: OneDrive's places are also read from `%OneDrive%`, `%OneDriveConsumer%` and `%OneDriveCommercial%`, when inside the home folder
- [ ] Test: no message mentions Mac, macOS, iCloud, System Settings or `sudo`
- [ ] Test: blocks and arrows are drawn in Windows Terminal (`WT_SESSION` is set) and VS Code. Older windows get plain characters
- [ ] Test: Ctrl-C stops the scan, says the results are incomplete, saves nothing and exits 130
- [ ] README: how to install on Windows, that only the report works there, and that network drives and other disks are not searched

### Task 5: Release
- [ ] All tests pass on Windows, Linux and Mac
- [ ] An independent reviewer looks for two things: any way it could change or download a user's file on Windows, and any change for Mac or Linux
- [ ] Add `win32` to `os` in `package.json`. With approval, publish `0.3.0-next.1` as `next`
- [ ] On a real Windows PC with OneDrive, a person runs `diskalibi --all` and checks that:
  - the biggest folders roughly match "Size on disk" in the folder's Properties
  - online-only files still show the cloud icon afterwards, so nothing was downloaded
- [ ] Fix what turns up, then publish 0.3.0 with approval

**Without a real Windows PC, stop after `next`.**

## Order with Linux
Build this on a branch made from `linux`. Fixes for Linux go to `linux` first, then here. 0.3.0 is not released before 0.2.0. While both are being tried, `next` holds the newest one, and it contains the Linux work too.

## Not in this plan
Cleaning on Windows (0.4). It needs its own design first, starting from the five open questions in the approved design.
