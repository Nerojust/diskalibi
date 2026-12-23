# Contributing

## Adding a rule
Add an entry to `src/rules.ts`, or `src/projects.ts` for a build folder. Each needs:
- An exact location. No name matching or wildcards.
- What it is and what removing it costs, in plain words.
- A link to the tool's official documentation. No source, no rule.
- The tool's own cleanup command where it has one.
- `review: true` if losing it could matter to anyone.

Write rules from official documentation only. Do not copy from other cleaners or their rule lists; their licences may not allow it.

## Tests
`npm test` and `npm run typecheck`. Tests use temporary folders and must never touch the real home folder. The one exception, the Linux Trash, runs only in automatic tests. Any change to `src/guard.ts` needs a test showing the unsafe case is refused.
