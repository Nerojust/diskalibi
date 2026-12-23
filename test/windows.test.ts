import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { main, type Io } from '../src/cli.ts';
import { execute } from '../src/execute.ts';
import { check } from '../src/guard.ts';
import { linux, mac, thisPlatform } from '../src/platform.ts';
import { plan } from '../src/plan.ts';
import { localData, windows as real } from '../src/windows.ts';
import { MB, NOW, put, tempHome } from './helpers.ts';

/** Keeps its files in the throwaway home. */
const windows = { ...real, dataDir: (home: string) => join(home, 'own') };

async function say(home: string, argv: string[], io: Partial<Io> = {}) {
  const lines: string[] = [];
  const code = await main(argv, { home, platform: windows, out: line => lines.push(line), ...io });
  return { code, text: lines.join('\n') };
}

test('Windows is known, and other systems are still refused', () => {
  assert.equal(thisPlatform('win32'), real);
  assert.throws(() => thisPlatform('freebsd'), /does not support freebsd yet/);
  assert.deepEqual([mac.cleans, linux.cleans, windows.cleans], [true, true, false]);
});

test('nothing can be removed on Windows, not even an item made by hand', async t => {
  const home = await tempHome(t);
  const path = join(home, 'app/node_modules');
  await put(join(path, 'x/a'), 2 * MB);
  await put(join(home, 'app/package.json'), 10);
  await put(join(home, 'app/yarn.lock'), 10);
  const verdict = await check(path, { home, within: home, platform: windows, mounts: async () => [] });
  assert.match((verdict as { reason: string }).reason, /not ready on Windows/);
  const found = await plan({ home, platform: windows, now: NOW, running: async () => [], mounts: async () => [] });
  assert.deepEqual(found.items, []);
  for (const type of ['delete', 'trash'] as const) {
    const receipt = await execute([{
      ruleId: 'x', name: 'x', path, within: home, bytes: 1, why: '', cost: '', action: { type }, identity: (await import('node:fs')).lstatSync(path),
      newest: Infinity, processes: [], selected: true, review: false,
    }], { home, platform: windows, settleMs: 0, tools: { running: async () => [], mounts: async () => [], free: async () => 0, trash: async () => { throw new Error('must not be called'); } } });
    assert.equal(receipt.outcomes[0]!.result, 'skipped');
  }
  await access(join(path, 'x/a'));
});

test('clean says it is not ready, before searching', async t => {
  const home = await tempHome(t);
  const never = async () => { throw new Error('must not search'); };
  for (const argv of [['clean'], ['clean', '--all'], ['clean', '--yes', '--rule', 'npm'], ['clean', '--trash']]) {
    const { code, text } = await say(home, argv, { overrides: { plan: { running: never } } });
    assert.equal(code, 2);
    assert.match(text, /Cleaning is not ready on Windows yet\. Nothing was removed\./);
  }
});

test('the report does not suggest cleaning, or mention other systems', async t => {
  const home = await tempHome(t);
  await put(join(home, 'big/a'), 2 * MB);
  const texts = [await say(home, []), await say(home, ['--help']), await say(home, ['receipt'])].map(result => result.text).join('\n');
  assert.doesNotMatch(texts, /See what you can remove|Start with: diskalibi clean|\bMac\b|macOS|iCloud|System Settings|sudo|Rules:|--yes|--trash/);
  assert.match(texts, /not ready on Windows/);
});

test('keeps its own files in the local app data folder', () => {
  assert.equal(localData('C:\\Users\\ann', { LOCALAPPDATA: 'D:\\Local' }), 'D:\\Local\\diskalibi');
  for (const value of [undefined, '', 'Local', '\\Local']) assert.equal(localData('C:\\Users\\ann', { LOCALAPPDATA: value }), 'C:\\Users\\ann\\AppData\\Local\\diskalibi', value);
});
