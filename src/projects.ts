import { execFile } from 'node:child_process';
import { access, lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { inside } from './history.ts';

type Kind = { id: string; name: string; folder: string; /** One of each group must sit beside the folder. */ beside: string[][]; /** One of these must be inside, proving the tool made it. */ inside?: string[]; cost: string; source: string };

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'];

/** Folders a project can rebuild, recognised by the files next to them. */
export const KINDS: Kind[] = [
  { id: 'node-modules', name: 'node_modules', folder: 'node_modules', beside: [['package.json'], LOCKFILES],
    cost: 'Run your package manager\'s install to get it back, if its packages are still available; any edits you made inside are lost', source: 'https://docs.npmjs.com/cli/v11/configuring-npm/folders' },
  { id: 'rust-target', name: 'Rust build', folder: 'target', beside: [['Cargo.toml'], ['Cargo.lock']], inside: ['CACHEDIR.TAG', '.rustc_info.json'],
    cost: 'The next cargo build starts from scratch', source: 'https://doc.rust-lang.org/cargo/reference/build-cache.html' },
  { id: 'pods', name: 'CocoaPods', folder: 'Pods', beside: [['Podfile'], ['Podfile.lock']],
    cost: 'Run pod install to get it back, if its pods are still available; any edits you made inside are lost', source: 'https://guides.cocoapods.org/using/using-cocoapods.html' },
  { id: 'gradle-build', name: 'Gradle build', folder: 'build', beside: [['build.gradle', 'build.gradle.kts']],
    cost: 'The next Gradle build starts from scratch; any debug APK there goes too', source: 'https://docs.gradle.org/current/userguide/directory_layout.html' },
  { id: 'next-build', name: 'Next.js build', folder: '.next', beside: [['package.json']], inside: ['BUILD_ID', 'build-manifest.json', 'cache', 'server', 'static', 'trace', 'dev'],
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
const RUST_MAKES = new Set(['debug', 'release', 'doc', 'package', 'tmp', 'build', 'criterion', 'nextest', 'rust-analyzer', 'CACHEDIR.TAG',
  '.rustc_info.json', '.rustdoc_fingerprint.json', '.future-incompat-report.json', '.fingerprint', '.DS_Store']);
/** Folders named after a platform, such as aarch64-apple-darwin or wasm32-wasip1. */
const PLATFORM = /^((aarch64|arm|thumb|x86_64|i[3-6]86|riscv|powerpc|mips|s390x|sparc|loongarch|wasm(32|64)|nvptx|bpf|avr)[\w.]*(-[\w.]+){1,3}|flycheck\d*)$/;
const VERSION_CONTROL = new Set(['.git', '.hg', '.svn', '.jj']);
const PRIVATE_FILE = /(-keypair\.json|\.(jks|keystore|p8|p12|pfx|pem|key|mobileprovision|db|db3|sqlite|sqlite3|realm|docx?|xlsx?|pptx?|odt|rtf|pdf|psd|ai|sketch|fig|pages|numbers|kdbx|gpg|ppk))$|^\.env(\..+)?$|^id_(rsa|dsa|ecdsa|ed25519)$/i;
/** Often someone's backup, but builds copy or make them in the folders named here. */
const EXPORT = /\.(sql|dump|zip|7z|rar)$/i;
const BUILT = new Set(['intermediates', 'resources', 'processedResources', 'classes', 'generated', 'tmp', 'caches', 'out', 'build']);
/** Dot-folders in node_modules that package managers and tools fill. */
const MANAGED = new Set(['.pnpm', '.store', '.bin', '.cache', '.vite']);
const FINISHED = /\.(apk|aab|aar|ipa|dmg|pkg|app|xcarchive|msi|deb|rpm|appimage)$/i;

/** Judged by folder names, as an app's own name may contain "debug". */
function isDebug(path: string): boolean {
  const words = dirname(path).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  return (words.includes('debug') && !words.includes('release')) || /-debug\.(aar|apk)$/.test(path);
}

/** Watches the contents of an item for things nobody could rebuild. */
export function inspector(root: string, kindId?: string) {
  let keep: string | undefined;
  let secret: string | undefined;
  let strange: string | undefined;
  let decide: string | undefined;
  const visit = (path: string, isFolder: boolean): void => {
    const inside = relative(root, path);
    const name = basename(path);
    if (name === 'LocalHistory') keep ??= 'it holds a code editor\'s history of your edits';
    if (!kindId) return;
    const parts = inside.split(sep);
    if (kindId === 'xcode-derived') {
      if (name.endsWith('.xcresult')) decide ??= `past test results (${name})`;
      if (parts.includes('Products') && FINISHED.test(name) && !isDebug(inside)) decide ??= `a finished app (${name})`;
      return;
    }
    if (VERSION_CONTROL.has(name)) keep ??= 'a git project or similar is inside it';
    if (name === 'sqflite_common_ffi') keep ??= 'it holds a database';
    if (kindId === 'node-modules' || kindId === 'pods') {
      // Packages ship example keys and settings, so only look outside them.
      const loose = parts.length === 1 || (kindId === 'node-modules' && parts[0]!.startsWith('.') && !MANAGED.has(parts[0]!));
      if (kindId === 'node-modules' && parts.length === 1 && !isFolder && !name.startsWith('.')) strange ??= `${name}, which no package put there`;
      if (loose && (PRIVATE_FILE.test(name) || EXPORT.test(name) || FINISHED.test(name))) secret ??= `a file that no package put there (${name})`;
      return;
    }
    const native = kindId === 'gradle-build' || kindId === 'rust-target';
    const exported = native && EXPORT.test(name) && !parts.some(part => BUILT.has(part));
    if ((PRIVATE_FILE.test(name) || exported) && name !== 'debug.keystore') secret ??= `keys or data (${name})`;
    const known = kindId === 'gradle-build' ? GRADLE_MAKES.has(name)  : kindId !== 'rust-target' ? isFolder || !/\.(txt|md)$/i.test(name) : RUST_MAKES.has(name) || PLATFORM.test(name);
    if (parts.length === 1 && !known) strange ??= `${name}, which the build may not have made`;
    if (isDebug(inside)) return;
    const program = kindId === 'rust-target' && !isFolder && /(^|\/)release\/(examples\/)?[^/]+$/.test(inside) && /^[^.]+(\.(dylib|so|wasm))?$/.test(name);
    if (FINISHED.test(name) || program || name === 'mapping.txt' || (native && parts.length > 1 && (parts[0] === 'libs' || parts[0] === 'distributions'))) decide ??= `finished files (${name})`;
  };
  return { visit, result: () => ({ keep, decide: secret ?? strange ?? decide }) };
}

/** Packages in node_modules that no lockfile beside it mentions: perhaps someone's own work. */
export async function unknownPackage(path: string): Promise<string | undefined> {
  const known = new Set<string>();
  let binary = '';
  for (const lock of LOCKFILES) {
    const text = await readFile(join(dirname(path), lock), 'latin1').catch(() => '');
    // ponytail: Bun's old binary format runs names together, so any mention counts there.
    if (lock === 'bun.lockb') binary = text;
    else for (const word of text.split(/["'\s,]+/)) for (const part of word.replace(/^\//, '').split('node_modules/')) {
      const name = /^(@[^/@]+\/)?[^/@:]+/.exec(part)?.[0];
      if (name) known.add(name);
    }
  }
  const folders = async (dir: string) => (await readdir(dir, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name);
  for (const name of await folders(path)) {
    const packages = name.startsWith('@') ? (await folders(join(path, name))).map(inner => `${name}/${inner}`) : [name];
    const unknown = packages.find(one => !known.has(one) && !binary.includes(one));
    if (unknown) return unknown;
  }
  return undefined;
}

/** Like `exists`, but anything other than a clear no counts as yes. */
const maybeExists = (path: string): Promise<boolean> => lstat(path).then(() => true, error => error.code !== 'ENOENT' && error.code !== 'ENOTDIR');

/** The kind of version control a folder is in, from the nearest folder that has any. */
export async function versionControl(path: string): Promise<string | undefined> {
  for (let root = dirname(path); ; root = dirname(root)) {
    // Git first: jj often sits beside it.
    for (const name of VERSION_CONTROL) if (await maybeExists(join(root, name))) return name;
    if (root === dirname(root)) return undefined;
  }
}

/** What git lists beside a build folder. Its project may be a stranger's, so none of its settings may run a program. */
async function askGit(path: string, limit: number, ...args: string[]): Promise<string> {
  // Settings such as GIT_DIR would point git at a different project.
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
    // Never download missing pieces: a project's own settings choose the program that does it. The second is for older git.
    GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
  };
  return (await promisify(execFile)('git', ['-c', 'core.fsmonitor=false', '-C', dirname(path), ...args],
    { env, maxBuffer: 64_000_000, timeout: limit, killSignal: 'SIGKILL' })).stdout;
}

/** Asks git about a build folder. Returns why it must stay, if it must. */
export async function gitProblem(path: string, limit = 10_000): Promise<string | undefined> {
  const kind = await versionControl(path);
  if (!kind) return undefined;
  if (kind !== '.git') return `its project uses version control that diskalibi cannot ask (${kind})`;
  const name = `:(icase)${basename(path)}`;
  try {
    // A project's settings can point git at another folder, about which it would answer instead.
    const top = await realpath((await askGit(path, limit, 'rev-parse', '--show-toplevel')).replace(/\r?\n$/, ''));
    if (!inside(await realpath(dirname(path)), top)) return 'git could not confirm it is safe';
    if (await askGit(path, limit, 'ls-files', '-z', '--cached', '--', name)) return 'it contains files tracked by git';
    if (await askGit(path, limit, 'ls-files', '-z', '--others', '--exclude-standard', '--directory', '--', name)) return 'it contains files git is not ignoring';
    return undefined;
  } catch {
    return 'git could not confirm it is safe';
  }
}

/** Whether git tracks the project itself. A home folder kept in git says nothing about projects it ignores. */
export const isTracked = async (path: string): Promise<boolean> =>
  await versionControl(path) === '.git' && Boolean(await askGit(path, 10_000, 'ls-files', '-z', '--cached', '--', ':(glob)*').catch(() => ''));
