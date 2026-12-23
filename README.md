# diskalibi
<sub>by Nerojust</sub>

**Your disk is full. Everyone claims they didn't do it.**

diskalibi questions the files on your Mac, shows you the likely culprits, and deletes only the ones you pick. Then it gives you a receipt, because "trust me, I freed 10 GB" isn't evidence.

![The checklist: things that can be rebuilt, things that need your decision, and a choice between deleting and the Trash](https://raw.githubusercontent.com/Nerojust/diskalibi/main/docs/images/checklist.png)
<sub>Example data. Your own mess may vary.</sub>

## Get it
You need macOS 15 or newer and Node 22.18 or newer.
```
npm install -g diskalibi
```
Just want a quick look? `npx diskalibi` runs it without installing.

**On Linux or Windows?** There's a test version:
```
npm install -g diskalibi@next
```
On Linux it can report and clean. On Windows it only reports: it can't remove anything yet. It hasn't been tried on many real computers, so please [say what you find](https://github.com/Nerojust/diskalibi/issues).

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

**3. `diskalibi receipt`: the proof.** Shows what the last cleanup really freed.

![The final question, then a receipt](https://raw.githubusercontent.com/Nerojust/diskalibi/main/docs/images/receipt.png)

## The usual suspects
- **Can be rebuilt:** `node_modules` (of course), other build folders, and caches from Gradle, npm, Yarn, CocoaPods, Homebrew, Xcode and Chrome.
- **Needs your decision:** old installers, big files you haven't touched in 90 days, unused app caches, Xcode archives and device files, and leftovers from apps you removed. `a` never picks these, so you choose them one by one.

## Will it eat my homework?
It tries very hard not to.

- **Nothing is picked for you**, and nothing goes until you say yes.
- **Deleting is permanent.** Not sure? Press `t` and use the Trash. The space comes back when you empty it.
- **Anything changed in the last 14 days is left alone.** So are caches whose tool is running, and folders that running Docker or Podman containers use. If Docker or Podman is running but doesn't answer, everything is left alone.
- **All or nothing.** If part of a folder is locked, the whole folder is left alone instead of being half deleted.
- **Build folders get searched first.** If git tracks something inside, or doesn't ignore it, the folder is left alone. Gradle, Rust, Next.js and Dart folders are also checked for common kinds of key, database, document and finished app. If one turns up, you're asked to decide.
- **`node_modules` and `Pods` get a lighter check:** only for such files lying outside a package. Xcode build data is checked only for finished apps. The check goes by file name, so it can miss things. Don't store anything precious in a build folder.
- **Photos, Mail, Messages, passwords and the cloud folders it recognises** (Dropbox, OneDrive, Google Drive and others) are off limits.
- **It asks before searching** Desktop, Documents, Downloads, Movies and Music. It never asks for your password.
- **It sends nothing from your computer.** What happens on your disk stays on your disk.

## The small print, in normal-sized print
- **Edits you made inside `node_modules` or `Pods` are lost.** It can't spot them. (We've all done it.)
- **It doesn't recognise every sync app.** An unknown one looks like an ordinary folder.
- **iCloud:** if it syncs your Desktop and Documents, removing something there removes it from your other devices too.
- **Containers in other tools**, such as Lima on its own, aren't seen. Neither are folders attached through a named Docker volume.
- **Projects that share files**, as pnpm can do, affect each other: cleaning one can make another look recently used for 14 days.
- **The first run is a guess.** It has no history yet, so it estimates growth from file dates.
- **Caches you moved somewhere unusual** won't be found.
- **`npx` uses npm's cache**, so that cache is skipped when you run it that way. Install it to clean that one too.

Keep backups. That's good advice even without diskalibi.

## For scripts
```
diskalibi clean --yes --rule gradle --rule xcode-derived
```
`--yes` skips the questions, so you must name what to clean. It never includes items that need your decision. Add `--all` to include Desktop, Documents and the rest, or `--trash` to use the Trash. `diskalibi --help` lists every rule.

Exit codes: `0` finished, `1` something went wrong or couldn't be removed, `2` nothing done, `130` stopped. Items left alone at the last moment, because something changed, still count as `0`. The receipt names them.

## For your own code
```ts
import { plan, execute } from 'diskalibi';
const { items } = await plan({ home: process.env.HOME! });
const chosen = items.filter(item => item.ruleId === 'gradle' && !item.review).map(item => ({ ...item, selected: true }));
const receipt = await execute(chosen, { home: process.env.HOME! });
```
This really deletes things, without asking. Only give `execute` items that came from `plan`.

## Something wrong?
Open an [issue](https://github.com/Nerojust/diskalibi/issues) and include what `diskalibi --version` says. For a security problem, see [SECURITY.md](https://github.com/Nerojust/diskalibi/blob/main/SECURITY.md) instead.

## Licence
Apache-2.0. No warranty: the files have alibis, we have a disclaimer.
