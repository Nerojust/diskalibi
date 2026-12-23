import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Command lines of everything running, except this program. */
export async function systemProcesses(): Promise<string[]> {
  const { stdout } = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,command='], { maxBuffer: 64_000_000 });
  return stdout.split('\n').map(line => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter(match => match && Number(match[1]) !== process.pid).map(match => match![2]!);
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
