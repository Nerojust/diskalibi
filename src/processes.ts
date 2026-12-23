import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Command lines of everything running, except this program and whatever started it, such as npx. */
export function parseProcesses(text: string, self: number): string[] {
  const all = new Map(text.split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(match => match !== null)
    .map(match => [Number(match[1]), { parent: Number(match[2]), command: match[3]! }]));
  for (let id = self, own = true; own; ) {
    const entry = all.get(id);
    all.delete(id);
    id = entry?.parent ?? 0;
    own = all.get(id)?.command.includes('diskalibi') ?? false;
  }
  return [...all.values()].map(entry => entry.command);
}

export async function systemProcesses(): Promise<string[]> {
  const { stdout } = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,ppid=,command='], { maxBuffer: 64_000_000 });
  return parseProcesses(stdout, process.pid);
}

/**
 * The first of `names` that is running, in readable form. Matches a whole
 * program, argument or app name, so "npm" does not match "/.npm/".
 */
export function findRunning(names: string[], commands: string[]): string | undefined {
  const name = names.find(candidate => {
    const pattern = new RegExp(`(^|[/ ])${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[/ ]|\\.app/)`, 'i');
    return commands.some(command => pattern.test(command));
  });
  return name?.replace(/^org\..*\.|\.(sh|rb)$/g, '');
}
