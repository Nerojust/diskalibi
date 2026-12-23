import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

/** Stands for not knowing where programs are running. */
const UNKNOWN = 'cwd:?';
/** Files that mark the top of a workspace or git project. */
const TOPS = ['.git', 'pnpm-workspace.yaml', 'package.json', 'Cargo.toml', 'settings.gradle', 'settings.gradle.kts'];
const SHELL = /^-?(\S*\/)?(zsh|bash|sh|fish|login|tmux|screen)( |$)/;

/**
 * Command lines of everything running, except this program and whatever started
 * it, such as npx. `folders` is lsof output: it adds "cwd:/path/" for the folder
 * each program runs in, leaving out shells, which may just be waiting there.
 */
export function parseProcesses(text: string, self: number, folders?: string): string[] {
  const all = new Map(text.split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(match => match !== null)
    .map(match => [Number(match[1]), { parent: Number(match[2]), command: match[3]! }]));
  for (let id = self, own = true; own; ) {
    const entry = all.get(id);
    all.delete(id);
    id = entry?.parent ?? 0;
    own = all.get(id)?.command.includes('diskalibi') ?? false;
  }
  const places = new Set<string>();
  if (folders !== undefined && !/^n/m.test(folders)) places.add(UNKNOWN);
  let command: string | undefined;
  for (const line of (folders ?? '').split('\n')) {
    if (line.startsWith('p')) command = all.get(Number(line.slice(1)))?.command;
    else if (line.startsWith('n') && command && !SHELL.test(command)) places.add(`cwd:${line.slice(1)}/`);
  }
  return [...[...all.values()].map(entry => entry.command), ...places];
}

export async function systemProcesses(): Promise<string[]> {
  const run = promisify(execFile);
  // Without a UTF-8 language, accented names come out garbled.
  const options = { maxBuffer: 64_000_000, timeout: 10_000, killSignal: 'SIGKILL' as const, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } };
  const [{ stdout }, folders] = await Promise.all([
    run('/bin/ps', ['-axo', 'pid=,ppid=,command='], options),
    // lsof reports an error when it cannot see some programs, but still lists the rest.
    run('/usr/sbin/lsof', ['-a', '-w', '-d', 'cwd', '-Fpn'], options).then(result => result.stdout, error => (error.killed ? '' : String(error.stdout ?? ''))),
  ]);
  const commands = parseProcesses(stdout, process.pid, folders);
  return [...commands, ...await containerFolders(commands)];
}

/** Programs that run containers in the background. */
const ENGINE = /^(\S*\/)?(com\.docker\.(backend|virtualization)|dockerd|colima|limactl|gvproxy|vfkit)( |$)|^\S*\/OrbStack\.app\//;
/** Apps started outside a terminal may not know where these are installed. */
const PLACES = ':/usr/local/bin:/opt/homebrew/bin';

const runTool = async (tool: string, args: string[]): Promise<string> =>
  (await promisify(execFile)(tool, args, { maxBuffer: 64_000_000, timeout: 10_000, killSignal: 'SIGKILL', env: { ...process.env, PATH: `${process.env.PATH ?? ''}${PLACES}` } })).stdout;

/** Folders that running containers use, as "box:/path/". A program inside one cannot be seen from outside. */
export async function containerFolders(commands: string[], run = runTool): Promise<string[]> {
  const folders = new Set<string>();
  let answered = false;
  for (const tool of ['docker', 'podman']) {
    let ids: string[];
    try {
      ids = (await run(tool, ['ps', '-q', '--no-trunc'])).split('\n').filter(Boolean);
      answered = true;
    } catch (error) {
      if ((error as { killed?: boolean }).killed) return [UNKNOWN];
      continue; // Not installed, or not started.
    }
    if (!ids.length) continue;
    try {
      const text = await run(tool, ['inspect', '--format', '{{range .Mounts}}{{println .Source}}{{end}}', ...ids]);
      for (const line of text.split('\n')) if (line) folders.add(`box:${line.replace(/^\/host_mnt(?=\/)/, '')}/`);
    } catch {
      return [UNKNOWN];
    }
  }
  return !answered && commands.some(command => ENGINE.test(command)) ? [UNKNOWN] : [...folders];
}

const plain = (text: string): string => text.normalize('NFC').toLowerCase();

/** Whether a running container uses this folder, something in it, or a folder around it. */
export function containerProblem(path: string, commands: string[]): string | undefined {
  const own = plain(`${path}/`);
  const used = commands.some(command => command.startsWith('box:') && (own.startsWith(plain(command.slice(4))) || plain(command.slice(4)).startsWith(own)));
  return used ? 'a running container uses it' : undefined;
}

/**
 * Why a project's files must stay: something runs in it, or at the top of the
 * workspace or git project around it. The Mac's disk usually ignores case and
 * how accents are stored, so this does too.
 */
export async function projectProblem(project: string, home: string, commands: string[]): Promise<string | undefined> {
  if (commands.includes(UNKNOWN)) return 'could not check whether its project is running';
  const box = containerProblem(project, commands);
  if (box) return box;
  const lines = commands.map(plain);
  if (lines.some(line => line.includes(`${plain(project)}/`))) return 'its project is running';
  let above: string[] = [];
  const parents: string[] = [];
  for (let folder = dirname(project); folder !== home && folder !== dirname(folder); folder = dirname(folder)) {
    parents.push(folder);
    const found = await Promise.all(TOPS.map(name => access(join(folder, name)).then(() => true, () => false)));
    if (found.includes(true)) above = [...parents];
  }
  return above.some(folder => lines.includes(plain(`cwd:${folder}/`))) ? 'its project is running' : undefined;
}

/**
 * The first of `names` that is running, in readable form. Matches a whole
 * program, argument or app name, so "npm" does not match "/.npm/".
 */
export function findRunning(names: string[], commands: string[]): string | undefined {
  const name = names.find(candidate => {
    const pattern = new RegExp(`(^|[/ ])${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[/ ]|\\.app/)`, 'i');
    return commands.some(command => !/^(cwd|box):/.test(command) && pattern.test(command));
  });
  return name?.replace(/^org\..*\.|\.(sh|rb)$/g, '');
}
