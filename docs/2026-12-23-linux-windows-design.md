# diskalibi on Linux, then Windows: design

Status: draft, awaiting approval. Updated after a gap analysis (see the end). Items marked **(my call)** are open to change.

## Why
diskalibi 0.1.1 works only on Macs. The owner wants it on Linux first, then Windows, without weakening the promise that nothing important is deleted by mistake.

## Approaches considered
1. **Linux first, then Windows in two steps (picked).** Slowest to full Windows support, least likely to delete the wrong thing.
2. Windows first: probably reaches more people, but starts with the riskiest part.
3. Report only on both at once: quick and harmless, but people still need another tool to clean up.

## Releases
| Release | What people get |
|---|---|
| 0.1.2 | Mac: fixes for gaps G1 to G4 below |
| 0.2 | Linux: report, cleaning and receipt. Offered first as a test version (`diskalibi@next`) |
| 0.3 | Windows: report only. `clean` says it is not ready and removes nothing |
| 0.4 | Windows: cleaning, after its own design and review |

One package for all systems. npm refuses to install it on a system until that system's release.

## Must stay true
- Everything under "Must never happen" in the first design applies on every system.
- The Mac version behaves as it does today. Its existing tests pass unchanged, apart from saying which system they are for.
- The refusal lives in `check()` and `execute()`, not only in the command, so the library cannot delete on an unsupported system either.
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
| Personal folders have translated names, such as `~/Documentos` | Read the real names from `user-dirs.dirs` in the user's config folder, and protect the English names too (Desktop, Documents, Downloads, Music, Pictures, Videos, Public, Templates). An entry pointing at the home folder itself means "not used" and is ignored. If the file exists but cannot be read, offer only tool caches |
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
1. Fix G1 to G4 and release 0.1.2 for Mac.
2. Move Mac details into `platform.ts` with no change in behaviour.
3. Add Linux scanning and the report.
4. Add Linux safety checks, then rules, then the Trash.
5. Review, publish as `next`, try on real computers, then release 0.2.
6. Windows report, release 0.3.
7. Write the Windows cleaning design.

## Before starting
- Get the Mac tests passing on GitHub. So far it has had no Mac free to run them.
- Find a real Linux desktop, and later a Windows computer, to test on. Without one, that system's cleaning is not released.

## Gap analysis, 23 Dec 2026
"Tested" means reproduced on throwaway files with 0.1.1. "Read" means found in the code. "Known" means general knowledge of the system, to be confirmed by a test while building.

### In the Mac version today
| | Gap | Evidence | Decision |
|---|---|---|---|
| G1 | A folder with a locked or read-only part is deleted halfway, then reported as failed | Tested: 2 of 3 packages were gone | Before removing, confirm every folder inside belongs to the user and can be changed. If not, leave the item alone |
| G2 | A project in use inside a Docker or Podman container is not seen as running | Tested with a container's folder path | Ask Docker or Podman which folders running containers use. If it is running but cannot answer, leave projects alone |
| G3 | Files shared through hard links, as pnpm uses, are counted as space to free, though the other copy stays | Tested: 3 MB promised, nothing would be freed | Count a shared file only when every copy is inside the item |
| G4 | No `--version`, so people cannot say which version a bug is in | Tested | Add it, with a bug report form and a private way to report security problems |

### Linux
| | Gap | Evidence | Decision |
|---|---|---|---|
| L1 | A file whose name is not valid text is treated as already gone, so its age and contents are not checked | Read | On Linux, read names as raw bytes. An item holding a name that cannot be read is left alone |
| L2 | Chrome and Android Studio have different program names, so they would not be seen as running | Tested | Every Linux rule lists its own program names, each with a test |
| L3 | Programs of other users, or started by the system, may hide their folder | Known | Files must belong to the user (G1). Containers are covered by G2. The README states the remaining limit |
| L4 | Cache folders can be moved with `XDG_CACHE_HOME` and similar settings | Known | Follow it only if it is inside the home folder; otherwise skip those rules |
| L5 | `~/.cache` holds real data for some tools | Known | Leave out at least JetBrains, Poetry, Hugging Face and Torch. Everything else there needs a decision |
| L6 | Other sync tools, such as Insync and rclone | Known | Add their folder names. Mounted ones are already refused as another disk |
| L7 | An `.AppImage` is an installed app, not an installer | Known | Never offer it |
| L8 | Deleted files that a program still has open keep their space | Known | Name this as a possible reason on the receipt |
| L9 | Terminals without UTF-8 show broken symbols | Known | Use plain letters and lines there |
| L10 | Many servers and containers use the administrator account | Read: refused today | Keep refusing, and explain it in the README |
| L11 | Many Linux systems ship an older Node | Known | Show how to get Node 22.18 or newer in the README, and stop with a clear message on older ones |
| L12 | Fedora Silverblue and others reach the home folder through a link | Known | Already handled by using real paths; add a test |

### Windows report
| | Gap | Decision |
|---|---|---|
| W1 | Paths use `\`, but the code splits on `/` in several places | Fix every place, and run all shared tests on Windows |
| W2 | File identity numbers can be too large to compare exactly | Read them at full size, or shared files are counted wrongly |
| W3 | Very long paths and folders without permission | Count as "not examined", never crash |
| W4 | The administrator check does not exist there | Not needed for a report. Must be answered before cleaning |

### Releasing
| | Gap | Decision |
|---|---|---|
| R1 | No way to pull back a bad release quickly | Keep each release as `next` until tried. If a bad one gets out, point `latest` back at the last good version and deprecate the bad one |
| R2 | Tests have never run on a computer other than the owner's | No change to shared code is released until they pass on GitHub. If its Macs stay unavailable, use a different Mac type |
| R3 | The README, npm description and messages say "Mac" throughout | Review all wording for each release |

### Accepted limits
- A project that is open in an editor but not running, and unchanged for 14 days, can still be offered.
- A computer whose clock is wrong can misjudge what is recent.
- Private files are recognised by name, so some will be missed.
- Linux desktops, file systems and tools vary too much to test them all. 0.2 names the ones that were tested.
