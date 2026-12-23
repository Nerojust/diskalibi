import { execFile } from 'node:child_process';
import { access, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

/** Stands for not knowing where programs are running. */
export const UNKNOWN = 'cwd:?';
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

/** Apps started outside a terminal may not know where these are installed. */
const PLACES = ':/usr/local/bin:/opt/homebrew/bin';

/** Runs a system program by full path, or a container tool by name, which gets less time to answer. */
export const runTool = async (tool: string, args: string[]): Promise<string> => (await promisify(execFile)(tool, args, {
  maxBuffer: 64_000_000, timeout: tool.startsWith('/') ? 10_000 : 3000, killSignal: 'SIGKILL',
  // Without a UTF-8 language, accented names come out garbled.
  env: { ...process.env, LC_ALL: 'en_US.UTF-8', PATH: `${process.env.PATH ?? ''}${PLACES}` },
})).stdout;

export async function systemProcesses(run = runTool): Promise<string[]> {
  const [programs, folders] = await Promise.all([
    run('/bin/ps', ['-axo', 'pid=,ppid=,command=']),
    // lsof reports an error when it cannot see some programs, but still lists the rest.
    run('/usr/sbin/lsof', ['-a', '-w', '-d', 'cwd', '-Fpn']).catch(error => (error.killed ? '' : String(error.stdout ?? ''))),
  ]);
  const commands = parseProcesses(programs, process.pid, folders);
  return [...commands, ...await containerFolders(commands, run)];
}

/** Stands for containers running in folders we could not find out about. */
export const NO_ANSWER = 'box:?';
/** Stands for containers this user may not ask about. */
const NOT_ALLOWED = 'box:!';
/** Stands for a computer that does not show other people's programs. */
export const HIDDEN = 'box:hidden';
/** The background programs that show each tool should have an answer. */
const ENGINES = {
  docker: /^(\S*\/)?(com\.docker\.(backend|virtualization)|dockerd|colima)( |$)|^(\S*\/)?limactl .*colima|^\S*\/OrbStack\.app\/|^\/Applications\/Rancher Desktop\.app\//,
  podman: /^(\S*\/)?(gvproxy|vfkit|krunkit) .*podman|^\S*\/podman\/\S*(gvproxy|vfkit|krunkit)( |$)/,
};

/**
 * Folders that running containers use, as "box:/path/". A program inside one cannot be seen from outside.
 * On Linux, `running` holds the IDs of all containers, so an idle Docker is no obstacle, and one that
 * no tool tells us about is.
 */
export async function containerFolders(commands: string[], run = runTool, running?: Set<string>): Promise<string[]> {
  const folders = new Set<string>();
  const known = new Set<string>();
  const killed = (error: unknown) => (error as { killed?: boolean }).killed;
  for (const tool of ['docker', 'podman'] as const) {
    let answered = false;
    try {
      let contexts: string[][] = [[]];
      if (tool === 'docker') {
        // Other computers cannot use this disk, so only ask engines on this one.
        const list = (await run(tool, ['context', 'ls', '--format', '{{.Name}}\t{{.DockerEndpoint}}'])).split('\n').map(line => line.split('\t'));
        contexts = list.filter(([, place]) => place?.startsWith('unix:')).map(([name]) => ['--context', name!]);
      }
      for (const context of contexts) {
        let ids: string[];
        try {
          ids = (await run(tool, [...context, 'ps', '-q', '--no-trunc'])).split('\n').filter(Boolean);
          answered = true;
        } catch (error) {
          if (killed(error)) return [NO_ANSWER];
          continue; // Not started.
        }
        for (const id of ids) known.add(id.trim());
        if (!ids.length) continue;
        const text = await run(tool, [...context, 'inspect', '--format', '{{range .Mounts}}{{println .Source}}{{end}}', ...ids]).catch(() => undefined);
        if (text === undefined) return [NO_ANSWER];
        // Monitoring tools mount the whole disk (/) without using any project, so that alone means nothing.
        for (const line of text.split('\n').filter(line => line && line !== '/')) {
          const folder = line.replace(/^\/host_mnt(?=\/)/, '');
          for (const place of [folder, await realpath(folder).catch(() => folder)]) folders.add(`box:${place}/`);
        }
      }
    } catch (error) {
      if (killed(error)) return [NO_ANSWER]; // Otherwise it is not installed.
    }
    if (!answered && commands.some(command => ENGINES[tool].test(command) && !(running && /^(\S*\/)?dockerd( |$)/.test(command)))) return [NO_ANSWER];
  }
  if (running && [...running].some(id => !known.has(id))) return [NOT_ALLOWED];
  return [...folders];
}

const plain = (text: string): string => text.normalize('NFC').toLowerCase();

/** Whether a running container uses this folder, something in it, or a folder around it. */
export function containerProblem(path: string, commands: string[]): string | undefined {
  if (commands.includes(NO_ANSWER)) return 'Docker or Podman is running but did not answer; quit it and try again';
  if (commands.includes(NOT_ALLOWED)) return 'a container is running that you are not allowed to ask about; stop it and try again';
  if (commands.includes(HIDDEN)) return 'this computer hides other people\'s programs, so a container may be using it';
  const own = plain(`${path}/`);
  const used = commands.some(command => command.startsWith('box:') && (own.startsWith(plain(command.slice(4))) || plain(command.slice(4)).startsWith(own)));
  return used ? 'a running container uses it' : undefined;
}

/**
 * Why a project's files must stay: something runs in it, or at the top of the
 * workspace or git project around it. The Mac's disk usually ignores case and
 * how accents are stored, so this does too.
 */
export async function projectProblem(project: string, home: string, commands: string[], given = home): Promise<string | undefined> {
  if (commands.includes(UNKNOWN)) return 'could not check whether its project is running';
  const box = containerProblem(project, commands);
  if (box) return box;
  const lines = commands.map(plain);
  // The home folder can have two names, such as /home/ann and /var/home/ann, and programs may use either.
  const names = [project, project.startsWith(`${home}/`) ? given + project.slice(home.length) : project];
  if (lines.some(line => names.some(name => line.includes(`${plain(name)}/`)))) return 'its project is running';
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
  if (name === 'com.intellij.idea.Main') return 'Android Studio or IntelliJ';
  return name?.replace(/^org\..*\.|\.(sh|rb)$/g, '');
}
