# diskalibi on Linux (0.2): build plan

**Goal:** the report, cleaning and receipt work on Linux as safely as on a Mac, with no change for Mac users.

**Approach:** `src/platform.ts` holds everything that differs between systems. The rest of the code asks it. Each task starts with failing tests and ends with every test passing on both systems, then a commit.

**Design:** `docs/2026-12-23-linux-windows-design.md` (approved). Codes such as L1 point to its gap analysis.

## Rules for every task
- TypeScript, no runtime dependencies, Node 22.18 or newer.
- Existing Mac tests keep their assertions. They may only gain `platform: mac`.
- A check that cannot run means the item is left alone.
- Every cleaning rule has an official source link and a test for its running program.
- `package.json` keeps `"os": ["darwin"]` until task 9.
- No Claude credit in commits. Pushing and publishing need the owner's approval.

## Most likely to go wrong
Each has a test in the task shown.
1. A translated Documents folder is not recognised as personal (task 4).
2. Every project is left alone because the user may not ask Docker (task 5).
3. A folder mounted inside a project is deleted along with it (task 4).
4. A Mac folder name slips into Linux, or the other way round (task 1).
5. `--trash` deletes for good because the desktop has no Trash (task 7).

---

### Task 1: One place for what differs
**Files:** create `src/platform.ts`, `test/platform.test.ts`; change `scan.ts`, `guard.ts`, `history.ts`, `plan.ts`, `sweep.ts`, `execute.ts`, `processes.ts`, `rules.ts`, `cli.ts`

**Produces:**
```ts
export type Platform = {
  id: 'mac' | 'linux';
  /** Below: paths relative to home. */
  private: string[]; personal: string[]; never: string[];
  /** Folder whose direct children are never removable, such as Library. */
  systemArea?: string;
  installers: Set<string>;
  rules: Rule[];
  /** Folders in the app cache folder that hold real data. */
  realData: Set<string>;
  hasLeftovers: boolean;
  caches: (home: string) => string;
  dataDir: (home: string) => string;
  mounts: () => Promise<string[]>;
  running: () => Promise<string[]>;
  lockProblem: (path: string) => Promise<string | undefined>;
  trash?: (path: string) => Promise<void>;
};
export const mac: Platform;
export const linux: Platform;
/** Throws "diskalibi does not support <system> yet" anywhere else. */
export function thisPlatform(system?: string): Platform;
```
`scan`, `plan`, `sweep`, `check` and `execute` gain an optional `platform`, defaulting to `thisPlatform()`.

- [ ] Test: `thisPlatform('win32')` throws, and so does `check()` on it, by returning a refusal
- [ ] Test: no path in `linux` contains `Library`, and none in `mac` contains `.config`
- [ ] Test: `mac` has the same rule ids and `never` list as 0.1.2 (written out in the test)
- [ ] Move the Mac values. `linux` starts with empty rules
- [ ] All existing tests pass, and a list-only sweep of the owner's Mac matches 0.1.2

### Task 2: Test on Linux
**Files:** `.github/workflows/test.yml`, `test/helpers.ts`, tests that use Mac tools

- [ ] Run on `ubuntu-24.04` and `macos-15`, each with Node 22 and 24, with `fail-fast: false` so one missing computer does not cancel the rest
- [ ] Tests that need `chflags`, Mac permissions or Spotlight get `{ skip: process.platform !== 'darwin' }`. Everything else must pass on Linux with `platform: mac`
- [ ] After the owner approves a push, confirm the Linux runs pass. If GitHub still has no Mac, change the Mac type (R2)

### Task 3: Scanning and the report
**Files:** `scan.ts`, `history.ts`, `platform.ts`, `cli.ts`

- [ ] Test (L1): a name that is not valid text makes its folder incomplete, so `plan` skips it with "part of it could not be read". Check for `\uFFFD` in the name. A real name with that character is also skipped, which is fine
- [ ] Test: data goes to `$XDG_DATA_HOME/diskalibi` when that is an absolute path inside home, otherwise `~/.local/share/diskalibi`
- [ ] Test: when files have no creation date (0), the report says "This disk does not record when files were created" and gives no estimate
- [ ] Test (L12): a home folder reached through a link works
- [ ] Run the report on Linux and compare its total with `du -sx`; they must agree within 1%

### Task 4: Safety checks
**Files:** `guard.ts`, `platform.ts`, `sweep.ts`

**Produces:** `parseUserDirs(text: string, home: string): string[] | undefined`, `parseMountInfo(text: string): { path: string; type: string }[]`

- [ ] Test: `XDG_DOCUMENTS_DIR="$HOME/Documentos"` protects `~/Documentos`. English names stay protected too: Desktop, Documents, Downloads, Music, Pictures, Videos, Public, Templates
- [ ] Test: an entry equal to `$HOME/` is ignored. A file that exists but cannot be understood returns `undefined`, and then only tool caches are offered
- [ ] Test: an item in `/x/ann` is refused for home `/x/Ann`, on a disk that tells them apart. A folder named `.SSH` is still protected
- [ ] Test: mount paths with `\040` (space) are read correctly, and an item with a mount inside is refused even when it is on the same disk
- [ ] Test: home on `nfs`, `nfs4`, `cifs`, `smb3`, `9p`, `ceph`, `fuse.*` or similar gives the report, but `clean` stops and explains
- [ ] Test: never offered: `.var/app`, `snap`, `.config`, `.local/share`, `.mozilla`, `.thunderbird`, `.ssh`, `.gnupg`, `.password-store`, `.aws`, `.kube`, `.wine`, `.steam`
- [ ] Test (L6): `Insync` counts as a cloud folder
- [ ] Test (G1): a read-only folder, or a file or folder owned by someone else, is refused. Uses `find` without the Mac-only options. If `find` lacks `-quit`, everything is left alone

**Accepted limit (my call):** files an administrator has made unchangeable (`chattr +i`) are not detected. A removal could stop halfway, and the receipt would say so.

### Task 5: What is running
**Files:** `processes.ts`, `platform.ts`

**Produces:** `procProcesses(root?: string): Promise<string[]>`, the same format as `systemProcesses`

- [ ] Test with a made-up `/proc` folder: reads commands separated by zero bytes and working folders, leaves out itself, whatever started it, and waiting shells, and removes a trailing ` (deleted)`
- [ ] Test: a working folder that cannot be read (another user's program) is skipped. If none can be read, projects are left alone
- [ ] Test on real Linux: `sleep` started in a project protects that project
- [ ] Test: Docker is installed but refuses the question. If no program's `cgroup` file names `docker`, `containerd`, `libpod` or `kubepods`, no container is running and cleaning goes on. Otherwise everything is left alone, with "you are not allowed to ask Docker which folders it uses"

### Task 6: What to look for
**Files:** `rules.ts`, `plan.ts`, `sweep.ts`, `platform.ts`

| Rule | Place | Running programs |
|---|---|---|
| gradle | `~/.gradle/caches` | `gradle`, `GradleDaemon`, Android Studio (`com.intellij.idea.Main`, `studio`) |
| npm | `~/.npm/_cacache` | `npm`, `npx` |
| yarn | `<caches>/yarn` | `yarn` |
| homebrew | `<caches>/Homebrew/downloads` | `brew` |
| chrome | `<caches>/google-chrome` | `chrome`, `google-chrome` |

- [ ] Before writing the Yarn and Chrome rules, confirm both places on a real Linux system. Yarn's page does not state its Linux folder, and no official source for Chrome's was found yet. No proof, no rule
- [ ] Test (L4): `<caches>` follows `XDG_CACHE_HOME` only when it is an absolute path inside home. Otherwise these rules are skipped
- [ ] Test (L2): each rule is skipped while its program runs, using a real Linux command line
- [ ] Test (L5): `JetBrains`, `pypoetry`, `huggingface` and `torch` are never offered. Any other folder in `<caches>` of 50 MB or more needs a decision
- [ ] Test (L7): old `.deb`, `.rpm` and `.iso` files need a decision. `.AppImage` is never offered, not even as a large file
- [ ] Test: no leftovers rule on Linux, and `--rule xcode-derived` says it is not for this system

### Task 7: Trash and receipts
**Files:** `platform.ts`, `execute.ts`, `cli.ts`, `ui.ts`

- [ ] Test: uses `gio trash -- <path>`. A name starting with `-` works
- [ ] Test: without `gio`, the checklist shows only "Delete permanently", `t` does nothing, and `--trash` exits 2 having removed nothing
- [ ] Test (L8): when less space comes back than expected, the receipt mentions files still open in a program, and Btrfs or ZFS snapshots on those disks
- [ ] Test: in WSL (`/proc/version` contains `microsoft`), the receipt says Windows does not get the space back automatically
- [ ] On real Linux: trash one throwaway folder, confirm it arrived, and put it back

### Task 8: Words and screens
**Files:** `cli.ts`, `ui.ts`, `bin.ts`, `README.md`, `package.json` description

- [ ] Test: no message shown on Linux contains "Mac", "macOS", "iCloud" or "System Settings"
- [ ] Test (L9): when `LC_ALL`, `LC_CTYPE` or `LANG` (the first one set) is not UTF-8, only plain characters are drawn
- [ ] Test (L11): on Node older than 22.18, it prints which version is needed and exits 2
- [ ] README: Linux install, getting a newer Node, why `sudo` is refused (L10), and the limits

### Task 9: Release
- [ ] Independent safety review of all Linux changes; fix the findings, with tests
- [ ] Mac: all tests, the real-terminal test, and a list-only sweep that matches the version before
- [ ] Set `"os": ["darwin", "linux"]` and version `0.2.0-next.1`. With approval, publish with `--tag next`, then confirm `latest` still points to 0.1.x
- [ ] A person runs `diskalibi`, `clean` without confirming, and then one real cleanup of something replaceable on a Linux desktop
- [ ] Fix what turns up, name the tested systems in the README, and publish 0.2.0 with approval

**Without a real Linux desktop, stop after `next`.** Do not publish 0.2.0 to everyone.
