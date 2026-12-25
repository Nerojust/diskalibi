# Audit guide

For anyone, human or AI, reviewing diskalibi for safety. It deletes files for good, so please assume it is wrong until the code convinces you.

## The question that matters
How could someone lose a file they did not knowingly choose to lose? After that: how could someone else's files make diskalibi run a program, leak something, or show something untrue?

## How a removal happens
| Step | Where | What it does |
|---|---|---|
| 1. Find | `src/plan.ts`, `src/sweep.ts`, `src/rules.ts`, `src/projects.ts`, `src/leftovers.ts` | Lists candidates. Nothing starts selected |
| 2. Judge | `inspector`, `gitProblem`, `isTracked`, `unknownPackage` in `src/projects.ts` | Drops it, or marks it `review` ("Needs your decision") |
| 3. Gate | `check` in `src/guard.ts` | The only gate. Refuses links, protected places, cloud folders, other disks, and anything it cannot check |
| 4. Choose | `src/picker.ts`, `src/cli.ts` | A person picks and says yes, or a script names a rule. `a` and `--yes` never include `review` items |
| 5. Check again | `remove` in `src/execute.ts` | Validates the item, then repeats the size, age, running-program, git, lock and gate checks |
| 6. Remove | `destroy` in `src/execute.ts` | Moves it aside under a random name, confirms its identity and that nothing inside changed, then deletes, or puts it back |
| 7. Report | `execute`, `printReceipt` | Measures free space before and after |

What differs between systems is in `src/platform.ts`, `src/linux.ts` and `src/windows.ts`. Windows has `cleans: false`: `plan` returns nothing and `check` always refuses.

## Rules the code must never break
1. Nothing is removed unless `selected` was set by a person or by a rule named with `--yes`.
2. When a check fails or cannot run, the item stays. Exceptions are listed below.
3. A `review` item is never picked in bulk.
4. The path shown is the path removed.
5. Commands come from `src/rules.ts`, never from an item, a project or a setting.
6. Names from disk are never printed raw.
7. It makes no network requests, and stops git from making any.

## Easy to misread
- `isTracked` returning false is the careful answer, also when git fails: the item then needs a decision. Returning true would call it rebuildable.
- `destroy` does not compare a moved file's ctime, because the move itself changes it. It compares the ctime from just before the move with the reviewed date.
- Reasons in outcomes hold raw names. They are cleaned where they are printed, in `src/cli.ts`.
- The user's own git settings are read on purpose: they hold `safe.directory` and their ignore file. Only a project's settings are distrusted.

## Known limits
Please don't report these as new, but do say if one is worse than described.
- Node cannot delete through an open folder. If another program swaps an inner folder for a link, or mounts a disk there, during the deletion itself, the deletion may follow it.
- Moving to the Trash, and the npm and Yarn commands, use the original path, so the time between the last check and the action is small but not zero.
- An item that was put back looks recently used for 14 days, because moving it changes its date.
- A forced quit during step 6 leaves the item, or part of it, under a hidden name starting with `.diskalibi-`.
- Bun's binary lockfile (`bun.lockb`) is searched for any mention of a package's name, not the whole name.
- npm and Yarn follow their own settings. A `yarn-path` setting runs that program, as it does in normal use.
- Sensitive files are recognised by name, not by content.
- "Leftovers" depend on Spotlight. An app on a disconnected disk, or one outside the Applications folders whose ID cannot be read, looks missing. So does a program that is not an app, such as a background service. These items always need a decision.
- Files open in other programs are not detected in general. A mounted disk image can be offered.
- Linux: programs of other accounts can be hidden, and `chattr +i` is not detected.
- Containers are known only through Docker and Podman. If either is broken in a way that looks like "not installed", and its engine is not seen running, it counts as not installed.
- `RULES` in the library is the Mac list. Options such as `running`, `mounts` and `tools` exist for tests.

## What has not been tested
A real Linux desktop, a real Windows PC with OneDrive, screen readers, a really full disk, and power loss. Linux and Windows have only run on GitHub's computers.

## How to test without risking anything
Needs Node 22.18 or newer, and git.
```
npm ci
npm run typecheck
npm test
```
Tests use temporary folders. To try the program itself, give it a made-up home folder:
```
mkdir -p /tmp/fake-home
HOME=/tmp/fake-home node src/bin.ts clean
```
Things must be unchanged for 14 days to be offered, and dates cannot be faked. The tests pass a later `now` to `plan` instead; see `test/helpers.ts`. Never pass a real home folder to `execute`.

## What makes a useful finding
The file and line, the exact situation, what is lost or exposed, whether you ran it or only read it, and the smallest fix. "Consider adding more validation" is not a finding.
