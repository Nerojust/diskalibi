import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const SHELL = /^-?(\S*\/)?(zsh|bash|sh|fish|login|tmux|screen)( |$)/;

/**
 * Command lines of everything running, except this program and whatever started
 * it, such as npx. `folders` is lsof output: it adds "cwd:/path/" for the folder
 * each program runs in, leaving out shells, which may just be waiting there.
 */
export function parseProcesses(text: string, self: number, folders = ''): string[] {
  const all = new Map(text.split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(match => match !== null)
    .map(match => [Number(match[1]), { parent: Number(match[2]), command: match[3]! }]));
  for (let id = self, own = true; own; ) {
    const entry = all.get(id);
    all.delete(id);
    id = entry?.parent ?? 0;
    own = all.get(id)?.command.includes('diskalibi') ?? false;
  }
  const places = new Set<string>();
  let command: string | undefined;
  for (const line of folders.split('\n')) {
    if (line.startsWith('p')) command = all.get(Number(line.slice(1)))?.command;
    else if (line.startsWith('n') && command && !SHELL.test(command)) places.add(`cwd:${line.slice(1)}/`);
  }
  return [...[...all.values()].map(entry => entry.command), ...places];
}

export async function systemProcesses(): Promise<string[]> {
  const run = promisify(execFile);
  const options = { maxBuffer: 64_000_000 };
  const [{ stdout }, folders] = await Promise.all([
    run('/bin/ps', ['-axo', 'pid=,ppid=,command='], options),
    // lsof reports an error when it cannot see some programs, but still lists the rest.
    run('/usr/sbin/lsof', ['-a', '-w', '-d', 'cwd', '-Fpn'], options).then(result => result.stdout, error => String(error.stdout ?? '')),
  ]);
  return parseProcesses(stdout, process.pid, folders);
}

/** The Mac's disk usually ignores case, so this does too. */
export const isProjectRunning = (project: string, commands: string[]): boolean =>
  commands.some(line => line.toLowerCase().includes(`${project.toLowerCase()}/`));

/**
 * The first of `names` that is running, in readable form. Matches a whole
 * program, argument or app name, so "npm" does not match "/.npm/".
 */
export function findRunning(names: string[], commands: string[]): string | undefined {
  const name = names.find(candidate => {
    const pattern = new RegExp(`(^|[/ ])${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[/ ]|\\.app/)`, 'i');
    return commands.some(command => !command.startsWith('cwd:') && pattern.test(command));
  });
  return name?.replace(/^org\..*\.|\.(sh|rb)$/g, '');
}
