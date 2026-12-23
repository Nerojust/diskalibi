# diskalibi
<sub>by Nerojust</sub>

Every file needs an alibi. diskalibi explains what filled your Mac's disk, helps you remove what you don't need, then proves what was freed.

Needs macOS 15 or newer and Node 22.18 or newer.

```
npx diskalibi            # what grew, and what is biggest
npx diskalibi clean      # sweep, review, then remove
npx diskalibi receipt    # what the last cleanup really freed
```

## What it looks for
- **Developer caches:** Gradle, npm, Yarn, pnpm, CocoaPods, Homebrew, Xcode, Chrome
- **Build folders in any project:** `node_modules`, Rust `target`, `Pods`, Gradle `build`, `.next`, `.dart_tool`
- **For you to decide:** old installers, large files unchanged for 90 days, unused app caches, leftovers from removed apps, Xcode archives

Desktop, Documents, Downloads and other private folders are searched only with `--all`, because macOS asks for permission.

## What it promises
- Nothing is removed until you confirm. Items that need your decision start unticked.
- Only rebuildable caches are deleted for good. Everything else goes to the Trash.
- Anything changed in the last 14 days is left alone, as is a known cache whose tool is running.
- It never follows links, never touches another disk or a connected iPhone, and never asks for your password.
- Photos, Mail, Messages, keys and cloud-synced folders are never touched.
- Nothing leaves your computer.

## Scripts
```
npx diskalibi clean --yes --rule gradle --rule xcode-derived
```
`--yes` always needs a named rule and never includes items that need a decision.

Exit codes: 0 finished, 1 something could not be removed, 2 nothing done (wrong options, or nobody to ask), 130 stopped.

## Known limits
- The first run has no history, so growth is estimated from file creation dates.
- Items in the Trash still use space until you empty it.
- Running through `npx` updates npm's cache, so that cache will usually be reported as recently used.
- Custom cache locations are not detected.

## As a library
```ts
import { plan, execute } from 'diskalibi';
const { items } = await plan({ home: process.env.HOME! });
const receipt = await execute(items.filter(item => item.ruleId === 'gradle'), { home: process.env.HOME! });
```

Apache-2.0. Provided without warranty; keep backups.
