# diskalibi
<sub>by Nerojust</sub>

Every file needs an alibi. diskalibi explains what filled your Mac's disk, helps you remove what you don't need, then proves what was freed.

Needs macOS 15 or newer and Node 22.18 or newer.

## Install
Not on npm yet, so install it from here:
```
git clone https://github.com/Nerojust/diskalibi.git
cd diskalibi
npm ci && npm run build && npm link
```

## Use
```
diskalibi            # what grew, and what is biggest
diskalibi clean      # sweep, choose, then remove
diskalibi receipt    # what the last cleanup really freed
```

## What it looks like
Shown with example data.

**See what grew**

![diskalibi listing the folders that grew since the last scan and the biggest folders](docs/images/overview.png)

**Choose what goes, and whether to delete it or move it to the Trash**

![The clean checklist: items that can be rebuilt, items that need a decision, and a switch between deleting permanently and the Trash](docs/images/checklist.png)

**Confirm, then see what was freed**

![A final question listing the chosen items, followed by a receipt of the space freed](docs/images/receipt.png)

## What it looks for
- **Developer caches:** Gradle, npm, Yarn, CocoaPods, Homebrew, Xcode, Chrome
- **Build folders in any project:** `node_modules`, Rust `target`, `Pods`, Gradle `build`, `.next`, `.dart_tool`
- **For you to decide:** old installers, large files unchanged for 90 days, unused app caches, leftovers from removed apps, Xcode archives

`clean` asks before searching Desktop, Documents, Downloads, Movies and Music, and macOS may then ask you to allow it. `--all` says yes in advance. If macOS blocks a folder, diskalibi names it and offers to open the Full Disk Access settings. It never asks for your password.

## What it promises
- Nothing starts selected, and nothing is removed until you choose it and confirm.
- You choose what happens: delete permanently, which gives the space back straight away, or press `t` to move items to the Trash, which you can undo.
- `a` selects everything that can be rebuilt. Items that need your decision are only ever selected one at a time.
- A build folder is left alone if git tracks or does not ignore anything in it, or if another git project is inside. It is listed under "needs your decision" if it holds finished apps, keys, databases, documents or files the build may not have made.
- `node_modules` and `Pods` are the exception: packages ship files like that, so they are not checked for them. Any edits you made inside those two are lost.
- Anything changed, copied or unpacked in the last 14 days is left alone, as is a known cache whose tool is running. Both are checked again just before removal.
- It never follows links, never touches another disk or a connected iPhone, and never asks for your password.
- Photos, Mail, Messages, keys and cloud folders it recognises, such as Dropbox, OneDrive, Google Drive and Syncthing, are never touched. Other synced folders look like ordinary ones. If iCloud syncs your Desktop and Documents, removing items there with `--all` removes them from your other devices too.
- diskalibi sends nothing from your computer.

## Scripts
```
diskalibi clean --yes --rule gradle --rule xcode-derived
```
`--yes` always needs a named rule and never includes items that need a decision.

Exit codes: 0 finished, 1 something could not be removed, 2 nothing done (wrong options, or nobody to ask), 130 stopped.

## Known limits
- The first run has no history, so growth is estimated from file creation dates.
- With the Trash, space comes back only when you empty the Trash.
- Custom cache locations are not detected.

## As a library
```ts
import { plan, execute } from 'diskalibi';
const { items } = await plan({ home: process.env.HOME! });
const chosen = items.filter(item => item.ruleId === 'gradle' && !item.review).map(item => ({ ...item, selected: true }));
const receipt = await execute(chosen, { home: process.env.HOME! });
```

`execute` skips items that are not `selected`. Otherwise it trusts what it is given, so only pass it items from `plan`.

Apache-2.0. Provided without warranty; keep backups.
