import { access } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

type Kind = { id: string; name: string; folder: string; /** One of each group must sit beside the folder. */ beside: string[][]; cost: string; source: string };

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'];

/** Folders a project can rebuild, recognised by the files next to them. */
export const KINDS: Kind[] = [
  { id: 'node-modules', name: 'node_modules', folder: 'node_modules', beside: [['package.json'], LOCKFILES],
    cost: 'Run your package manager\'s install to get it back', source: 'https://docs.npmjs.com/cli/v11/configuring-npm/folders' },
  { id: 'rust-target', name: 'Rust build', folder: 'target', beside: [['Cargo.toml'], ['Cargo.lock']],
    cost: 'The next cargo build starts from scratch', source: 'https://doc.rust-lang.org/cargo/reference/build-cache.html' },
  { id: 'pods', name: 'CocoaPods', folder: 'Pods', beside: [['Podfile.lock']],
    cost: 'Run pod install to get it back', source: 'https://guides.cocoapods.org/using/using-cocoapods.html' },
  { id: 'gradle-build', name: 'Gradle build', folder: 'build', beside: [['build.gradle', 'build.gradle.kts']],
    cost: 'The next Gradle build starts from scratch; any APK or AAB built there goes too', source: 'https://docs.gradle.org/current/userguide/directory_layout.html' },
  { id: 'next-build', name: 'Next.js build', folder: '.next', beside: [['package.json']],
    cost: 'Run next build to get it back', source: 'https://nextjs.org/docs/app/api-reference/config/next-config-js/distDir' },
  { id: 'dart-tool', name: 'Dart build', folder: '.dart_tool', beside: [['pubspec.lock']],
    cost: 'Run pub get to get it back', source: 'https://dart.dev/tools/pub/private-files' },
];

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

export async function buildFolderKind(path: string): Promise<Kind | undefined> {
  const kind = KINDS.find(candidate => candidate.folder === basename(path));
  if (!kind) return undefined;
  for (const names of kind.beside) {
    const found = await Promise.all(names.map(name => exists(join(dirname(path), name))));
    if (!found.includes(true)) return undefined;
  }
  return kind;
}
