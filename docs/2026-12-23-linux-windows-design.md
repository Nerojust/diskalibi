# diskalibi on Linux, then Windows: design

Status: draft, awaiting approval. Items marked **(my call)** are open to change.

## Why
diskalibi 0.1.1 works only on Macs. The owner wants it on Linux first, then Windows, without weakening the promise that nothing important is deleted by mistake.

## Approaches considered
1. **Linux first, then Windows in two steps (picked).** Slowest to full Windows support, least likely to delete the wrong thing.
2. Windows first: probably reaches more people, but starts with the riskiest part.
3. Report only on both at once: quick and harmless, but people still need another tool to clean up.

## Releases
| Release | What people get |
|---|---|
| 0.2 | Linux: report, cleaning and receipt |
| 0.3 | Windows: report only. `clean` says it is not ready and removes nothing |
| 0.4 | Windows: cleaning, after its own design and review |

One package for all systems. npm refuses to install it on a system until that system's release.

## Must stay true
- Everything under "Must never happen" in the first design applies on every system.
- The Mac version behaves as it does today. Its existing tests pass unchanged, apart from saying which system they are for.
- If a safety check cannot run on a system, the item is left alone. It is never offered with a weaker check.

## How it is built
One new file, `src/platform.ts`, holds what differs: folder lists, rules, where diskalibi keeps its data, how to list mounts and running programs, and how to use the Trash. It has one entry per system. Scanning, comparing, the checklist, the final question and receipts stay shared. Tests can ask for either system by name, so most Linux rules can also be tested on a Mac.

## Part 1: Linux

### What it looks for
- **Tool caches:** Gradle (`~/.gradle/caches`), npm (`~/.npm/_cacache`), Yarn, Homebrew downloads and Chrome (all in `~/.cache`). Each rule needs the tool's own documentation as its source, as now.
- **Build folders:** the same kinds and the same content checks as on a Mac.
- **Needs your decision:** other large folders in `~/.cache`, old `.deb`, `.rpm` and `.iso` files, and large old files.
- **Not included:** leftovers from removed apps, because Linux has no single list of installed apps. Also system package caches and logs, because they need administrator access.

### Risks a simple port would miss
| Risk | What we do |
|---|---|
| Personal folders have translated names, such as `~/Documentos` | Read the real names from `~/.config/user-dirs.dirs`, and protect the English names too. If the file exists but cannot be read, offer only tool caches |
| `/home/Ann` and `/home/ann` are different folders, but today's check ignores case | Compare exactly when deciding that an item is inside its expected place. Keep ignoring case when deciding that something is protected |
| Another disk or folder can be mounted inside a project and look like the same disk | Read `/proc/self/mountinfo` and refuse anything with a mount inside |
| Flatpak, Snap and many apps keep real data in hidden folders | Never touch `~/.var/app`, `~/snap`, `~/.config`, `~/.local/share`, `~/.mozilla`, `~/.thunderbird`, or key and password folders |
| `~/.cache` can hold things that are slow or impossible to download again, such as AI models | Everything there without its own rule needs a decision, and known valuable folders are left out |
| The home folder may be on a network drive | Report only. `clean` explains why and stops |
| Some disks do not record when a file was created | Leave out the first-run growth estimate and say why, instead of guessing |

### Running projects
Read `/proc` directly for each program's command and working folder. No extra tools are needed. If `/proc` cannot be read, projects are left alone.

### Trash
Use `gio trash`, which most desktops include. If it is missing, as on many servers, the checklist shows only permanent deletion, and `--trash` stops with an explanation. It never switches to deleting instead. We do not write our own Trash code **(my call)**.

### Receipts
Btrfs and ZFS snapshots can keep deleted files, so the receipt names them as a possible reason when less space comes back than expected.

### Linux inside Windows (WSL)
It will run there, but it cleans only the Linux side. Windows does not get that space back automatically, so the receipt says so. Windows drives under `/mnt` are never touched, because they are separate disks.

## Part 2: Windows

### 0.3, report only
- Shows what grew and what is biggest, and saves history in `%LOCALAPPDATA%\diskalibi`.
- Counts OneDrive files that exist only online as using no space, and never opens files, so nothing gets downloaded.
- Never follows links or junctions, and stays on the drive that holds the user's folder.

### 0.4, cleaning
This gets its own design. These questions must be answered first:
1. How do we tell which projects are running? Windows has no simple way to see a program's working folder.
2. How do we recognise recently copied files? The change date we rely on elsewhere can be altered on Windows.
3. How do we confirm an item is still the same one just before removing it?
4. How do we find synced folders, when OneDrive often takes over Desktop and Documents?
5. What happens when a file is in use and only half of a folder can be deleted?

If a question has no safe answer, that kind of item is not offered on Windows.

## Testing
- Every change runs on Mac, Linux and Windows computers at GitHub.
- Linux tests also cover a translated Documents folder, two folders differing only in case, a mount inside a project, no `gio`, and a program running in a project.
- Before each release that deletes: an independent safety review, a list-only run on a real computer, and one real cleanup of something replaceable by a person.

## Done when
- **0.2:** all tests pass on Mac and Linux, the review finds nothing serious, and someone has done a real cleanup on a Linux desktop.
- **0.3:** the report's folder sizes roughly match Windows' own on a real computer, and no code path there can delete a user's files.

## Order of work
1. Move Mac details into `platform.ts` with no change in behaviour.
2. Add Linux scanning and the report.
3. Add Linux safety checks, then rules, then the Trash.
4. Review, try on a real computer, release 0.2.
5. Windows report, release 0.3.
6. Write the Windows cleaning design.

## Before starting
- Get the Mac tests passing on GitHub. So far it has had no Mac free to run them.
- Find a real Linux desktop, and later a Windows computer, to test on. Without one, that system's cleaning is not released.
