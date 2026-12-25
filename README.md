# diskalibi
<sub>by Nerojust</sub>

**Your disk is full. Everyone claims they didn't do it.**

diskalibi questions the files on your Mac or Linux computer, shows you the likely culprits, and deletes only the ones you pick. (On Windows, it only points fingers for now.) Then it gives you a receipt, because "trust me, I freed 10 GB" isn't evidence.

![The checklist: things that can be rebuilt, things that need your decision, and a choice between deleting and the Trash](https://raw.githubusercontent.com/Nerojust/diskalibi/main/docs/images/checklist.png)
<sub>Example data. Your own mess may vary.</sub>

## Get it
You need macOS 15 or newer, Linux or Windows, and Node 22.18 or newer (on Windows with Node 23 or 24, 24.2 or newer). Many Linux systems come with an older Node: check with `node --version`, and get a newer one from [nodejs.org](https://nodejs.org) or a tool such as nvm.
```
npm install -g diskalibi
```
**On Linux and Windows** it's still a test version, so add `@next`: `npm install -g diskalibi@next`. Please [say what you find](https://github.com/Nerojust/diskalibi/issues).

Just want a quick look? `npx diskalibi` runs it without installing (`npx diskalibi@next` on Linux and Windows).

**On Windows**, only the report works so far: `diskalibi` shows what grew and what's biggest. `diskalibi clean` isn't ready there and removes nothing. If PowerShell refuses to start it, use Command Prompt or type `diskalibi.cmd`.

On a Mac or Linux, don't use `sudo` to run it. It refuses, because as administrator it could reach files that aren't yours.

## Use it
**1. `diskalibi`: who ate my disk?** Shows what grew and what's biggest. It deletes nothing.

![What grew since the last scan, and the biggest folders](https://raw.githubusercontent.com/Nerojust/diskalibi/main/docs/images/overview.png)

**2. `diskalibi clean`: the line-up.** Pick the guilty ones, then confirm.

| Key | What it does |
|---|---|
| `↑` `↓` | Move |
| `space` | Pick one |
| `a` | Pick everything that can be rebuilt |
| `t` | Switch between deleting permanently and the Trash |
| `enter` | Continue to the final question |
| `q` | Leave. Nothing happens, no hard feelings |

**3. `diskalibi receipt`: the proof.** Shows how much free space the last cleanup gained. It measures the whole disk, so other programs can nudge the number.

![The final question, then a receipt](https://raw.githubusercontent.com/Nerojust/diskalibi/main/docs/images/receipt.png)

## The usual suspects
- **Can be rebuilt:** `node_modules` (of course), other build folders in git projects, and caches from Gradle, npm, Yarn, CocoaPods, Homebrew, Xcode and Chrome.
- **Needs your decision:** build folders of projects that aren't in git, old installers and disk images, big files you haven't touched in 90 days, unused app caches, Xcode archives and device files, and leftovers from apps you removed. `a` never picks these, so you choose them one by one.

## What works where
| | Mac | Linux | Windows |
|---|---|---|---|
| See what grew and what's biggest | Yes | Yes | Yes |
| Clean: choose, confirm, delete | Yes | Yes | Not yet |
| Move to the Trash instead | Yes | If the computer has `gio` | Not yet |
| Receipt of the space really freed | Yes | Yes | Not yet |
| Clean from a script | Yes | Yes | Not yet |

| Cleaning can offer | Mac | Linux |
|---|---|---|
| Build folders: `node_modules`, Pods, Rust, Gradle, Next.js, Dart | Yes | Yes |
| Gradle, npm, Yarn, Homebrew and Chrome caches | Yes | Yes |
| CocoaPods cache and Xcode build data | Yes | No |
| Xcode device files and archives | You decide | No |
| Other app caches, old installers, big old files | You decide | You decide |
| Leftovers from removed apps | You decide | No |

## Will it eat my homework?
It tries very hard not to.

- **Nothing is picked for you**, and nothing goes until you say yes.
- **Deleting is permanent.** Not sure? Press `t` and use the Trash. The space comes back when you empty it.
- **Anything changed in the last 14 days is left alone.** So are caches whose tool is running, and folders that running Docker or Podman containers use. If it can see that Docker or Podman is running but gets no answer, everything is left alone.
- **It looks twice.** Just before deleting, it moves the item aside, checks that it's the same one and that nothing inside changed, and puts it back if anything did. (npm and Yarn empty their own caches, so those get the check but not the move.)
- **No half jobs, as far as it can tell.** If part of a folder is locked, the whole folder is left alone. A disk error, a power cut or a forced quit can still stop it halfway. Then look beside the original for a hidden item whose name starts with `.diskalibi-`.
- **Build folders get searched first.** If git tracks something inside, or doesn't ignore it, the folder is left alone. So are projects that use Mercurial, Subversion or Jujutsu without git. If git doesn't track the project at all, nothing proves a folder can be rebuilt, so you decide. Gradle, Rust, Next.js and Dart folders are also checked for common kinds of key, database, document and finished app. If one turns up, you're asked to decide.
- **`node_modules` and `Pods` get a lighter check:** only for such files lying outside a package, and for packages your lockfile doesn't mention. Xcode build data is checked only for finished apps and test results. The check goes by file name, so it can miss things. Don't store anything precious in a build folder.
- **Photos, Mail, Messages, passwords and the cloud folders it recognises** (Dropbox, OneDrive, Google Drive and others) are off limits.
- **It asks before searching** your personal folders, such as Documents and Downloads, whatever language they're in. It never asks for your password.
- **It sends nothing from your computer.** What happens on your disk stays on your disk.

## What it remembers
It keeps notes on your own computer, in a folder only your account can read: folder names and sizes from up to 30 daily scans, the last receipt, and a list of what it removed. Delete the folder whenever you like.

| | Folder |
|---|---|
| Mac | `~/Library/Application Support/diskalibi` |
| Linux | `~/.local/share/diskalibi` |
| Windows | `%LOCALAPPDATA%\diskalibi` |

## The small print, in normal-sized print
- **Edits you made inside `node_modules` or `Pods` are lost.** It can't spot them. (We've all done it.)
- **Private or withdrawn packages** may not download again. If you're not sure, use the Trash.
- **Leftovers can be wrong.** Your Mac can't see apps on a disk that isn't connected, so check that the app is really gone.
- **Files open in an app aren't noticed**, apart from the tools and projects it knows. Close what you're cleaning up after.
- **Screen readers:** the checklist redraws the whole screen on every key, so it may read badly. Scripts, below, work without it.
- **It doesn't recognise every sync app.** An unknown one looks like an ordinary folder.
- **iCloud:** if it syncs your Desktop and Documents, removing something there removes it from your other devices too.
- **Containers in other tools**, such as Lima on its own, aren't seen. Neither are folders attached through a named Docker volume.
- **Projects that share files**, as pnpm can do, affect each other: cleaning one can make another look recently used for 14 days.
- **On Linux:**
  - Leftovers from removed apps aren't searched for, and data from Flatpak and Snap apps is off limits.
  - The Trash needs the `gio` command, which most desktops have. Without it, only permanent deletion is offered.
  - If your home folder is on a network disk, you get the report but no cleaning.
  - It can't always see which folder another account's programs run in, such as a service or something started with `sudo`. If one looks like it could be running a project, projects are left alone, but it can miss some.
  - An open Toolbox or Distrobox container uses your whole home folder, so close it first. A container that has the whole disk (`/`) is ignored.
  - Files an administrator locked with `chattr +i` aren't noticed. Removing a folder that holds one could stop halfway, and the receipt would say so.
  - On Windows (WSL), Linux gets the space back, but Windows doesn't get it automatically.
- **On Windows:** Desktop, Documents, OneDrive and other personal folders are left out until you add `--all`. A shared company folder is recognised only if you also have that company's OneDrive. diskalibi never opens your files, so files that exist only online should stay there and count as taking no space. That hasn't been tried on a real PC with OneDrive yet, only on test computers without it. Other drives aren't searched.
- **The first run is a guess.** It has no history yet, so it estimates growth from file dates.
- **Caches you moved somewhere unusual** won't be found.
- **`npx` uses npm's cache**, so that cache is skipped when you run it that way. Install it to clean that one too.

Keep backups. That's good advice even without diskalibi.

## For scripts
```
diskalibi clean --yes --rule gradle --rule xcode-derived
```
`--yes` skips the questions, so you must name what to clean. It never includes items that need your decision. Add `--all` to include Desktop, Documents and the rest, or `--trash` to use the Trash. `diskalibi --help` lists every rule.

Exit codes: `0` finished (also when there was nothing to do, or you said no), `1` something went wrong or couldn't be removed, `2` it couldn't do what you asked, `130` stopped. Mistakes in the command go to the error output. Items left alone at the last moment, because something changed, still count as `0`. The receipt names them.

## For your own code
```ts
import { homedir } from 'node:os';
import { plan, execute } from 'diskalibi';
const { items } = await plan({ home: homedir() });
const chosen = items.filter(item => item.ruleId === 'gradle' && !item.review).map(item => ({ ...item, selected: true }));
const receipt = await execute(chosen, { home: homedir() });
```
This really deletes things, without asking. Only give `execute` items that came from `plan`; it skips any that are incomplete or have a changed command. On Windows, `plan` finds nothing and `execute` skips everything. `scan`, `saveScan`, `loadScans` and `compare` work on all three systems.

## Something wrong?
Open an [issue](https://github.com/Nerojust/diskalibi/issues) and include what `diskalibi --version` says. For a security problem, see [SECURITY.md](https://github.com/Nerojust/diskalibi/blob/main/SECURITY.md) instead.

## Licence
Apache-2.0. No warranty: the files have alibis, we have a disclaimer.
