import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';

type Kind = { id: string; name: string; folder: string; /** One of each group must sit beside the folder. */ beside: string[][]; /** One of these must be inside, proving the tool made it. */ inside?: string[]; cost: string; source: string };

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'];

/** Folders a project can rebuild, recognised by the files next to them. */
export const KINDS: Kind[] = [
  { id: 'node-modules', name: 'node_modules', folder: 'node_modules', beside: [['package.json'], LOCKFILES],
    cost: 'Run your package manager\'s install to get it back', source: 'https://docs.npmjs.com/cli/v11/configuring-npm/folders' },
  { id: 'rust-target', name: 'Rust build', folder: 'target', beside: [['Cargo.toml'], ['Cargo.lock']], inside: ['CACHEDIR.TAG', '.rustc_info.json'],
    cost: 'The next cargo build starts from scratch', source: 'https://doc.rust-lang.org/cargo/reference/build-cache.html' },
  { id: 'pods', name: 'CocoaPods', folder: 'Pods', beside: [['Podfile'], ['Podfile.lock']],
    cost: 'Run pod install to get it back', source: 'https://guides.cocoapods.org/using/using-cocoapods.html' },
  { id: 'gradle-build', name: 'Gradle build', folder: 'build', beside: [['build.gradle', 'build.gradle.kts']],
    cost: 'The next Gradle build starts from scratch; any debug APK there goes too', source: 'https://docs.gradle.org/current/userguide/directory_layout.html' },
  { id: 'next-build', name: 'Next.js build', folder: '.next', beside: [['package.json']],
    cost: 'Run next build to get it back', source: 'https://nextjs.org/docs/app/api-reference/config/next-config-js/distDir' },
  { id: 'dart-tool', name: 'Dart build', folder: '.dart_tool', beside: [['pubspec.yaml'], ['pubspec.lock']],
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
  if (kind.inside && !(await Promise.all(kind.inside.map(name => exists(join(path, name))))).includes(true)) return undefined;
  return kind;
}

const GRADLE_MAKES = new Set(['intermediates', 'outputs', 'classes', 'tmp', 'generated', 'kotlin', 'reports', 'test-results', 'libs', 'distributions',
  'resources', 'publications', 'cache', 'caches', 'compose', 'kspCaches', 'jacoco', 'docs', 'install', 'scripts', 'spotless', 'native', 'konan', 'cinterop',
  'processedResources', 'kotlinToolingMetadata', 'android-profile', 'dependencyUpdates', 'packages', 'js', 'wasm', 'bin', '.transforms', '.cxx', 'gmpAppId', 'gmpAppId.txt', '.DS_Store', '.last_build_id']);
const FINISHED = /\.(apk|aab|aar|ipa|dmg|pkg|app|xcarchive|msi|deb|rpm|appimage)$/i;

/** Judged by folder names, as an app's own name may contain "debug". */
function isDebug(path: string): boolean {
  const words = dirname(path).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  return (words.includes('debug') && !words.includes('release')) || /-debug\.(aar|apk)$/.test(path);
}

/** Watches the contents of an item for things nobody could rebuild. */
export function inspector(root: string, kindId?: string) {
  let keep: string | undefined;
  let decide: string | undefined;
  const visit = (path: string): void => {
    const inside = relative(root, path);
    const name = basename(path);
    if (name === 'LocalHistory') keep ??= 'it holds a code editor\'s history of your edits';
    if (!kindId) return;
    if (name === '.git') keep ??= 'a git project is inside it';
    if (name === 'sqflite_common_ffi') keep ??= 'it holds a database';
    if (kindId !== 'gradle-build' && kindId !== 'rust-target') return;
    const parts = inside.split('/');
    if (kindId === 'gradle-build' && parts.length === 1 && !GRADLE_MAKES.has(name)) decide ??= `${name}, which Gradle may not have made`;
    if (isDebug(inside)) return;
    if (FINISHED.test(name) || name === 'mapping.txt' || (parts.length > 1 && (parts[0] === 'libs' || parts[0] === 'distributions'))) decide = decide?.includes('may not') ? decide : decide ?? `finished files (${name})`;
  };
  return { visit, result: () => ({ keep, decide }) };
}

/** Asks git about a build folder. Returns why it must stay, if it must. */
export async function gitProblem(path: string): Promise<string | undefined> {
  let root = dirname(path);
  while (!(await exists(join(root, '.git')))) {
    if (root === dirname(root)) return undefined;
    root = dirname(root);
  }
  // Settings such as GIT_DIR would point git at a different project.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const ask = async (...flags: string[]) => (await promisify(execFile)('git', [
    // fsmonitor is off because a repository's own settings could make it run a program.
    '-c', 'core.fsmonitor=false', '-C', dirname(path), 'ls-files', '-z', ...flags, '--', `:(icase)${basename(path)}`,
  ], { env, maxBuffer: 64_000_000 })).stdout;
  try {
    if (await ask('--cached')) return 'it contains files tracked by git';
    if (await ask('--others', '--exclude-standard', '--directory')) return 'it contains files git is not ignoring';
    return undefined;
  } catch {
    return 'git could not confirm it is safe';
  }
}
