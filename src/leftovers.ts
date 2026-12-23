import { execFile } from 'node:child_process';
import { access, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const APP_ID = /^[a-z]{2,}(\.[a-z0-9_-]+){2,}$/i;

/** The first two parts of an app ID name its maker: com.acme.film -> com.acme */
const maker = (id: string): string => id.toLowerCase().split('.').slice(0, 2).join('.');

async function systemApps(): Promise<string[]> {
  const { stdout } = await run('/usr/bin/mdfind', ["kMDItemContentType == 'com.apple.application-bundle'"], { maxBuffer: 64_000_000 });
  const apps = new Set(stdout.split('\n').filter(Boolean));
  if (!apps.size) return []; // Spotlight is off, so the list cannot be trusted.
  for (const dir of ['/Applications', join(homedir(), 'Applications')]) {
    for (const name of await readdir(dir).catch(() => [])) if (name.endsWith('.app')) apps.add(join(dir, name));
  }
  const ids: string[] = [];
  const queue = [...apps];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let app = queue.pop(); app; app = queue.pop()) {
      const info = join(app, 'Contents/Info.plist');
      if (!(await access(info).then(() => true, () => false))) continue;
      const id = await run('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', info]).then(result => result.stdout.trim(), () => '');
      if (id) ids.push(id);
    }
  }));
  return ids;
}

/**
 * Folders named after an app that is no longer here. One installed app from the
 * same maker is enough to leave all of that maker's folders alone.
 */
export async function findLeftovers(options: { home: string; installedIds?: () => Promise<string[]> }): Promise<string[]> {
  const installed = await (options.installedIds ?? systemApps)().catch(() => []);
  if (!installed.length) return [];
  const makers = new Set([...installed.map(maker), 'com.apple']);
  const found: string[] = [];
  for (const place of ['Library/Caches', 'Library/Application Support']) {
    const dir = join(options.home, place);
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory() && APP_ID.test(entry.name) && !makers.has(maker(entry.name))) found.push(join(dir, entry.name));
    }
  }
  return found;
}
