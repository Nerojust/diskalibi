import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { access, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { main, type Io } from '../src/cli.ts';
import { execute } from '../src/execute.ts';
import { check } from '../src/guard.ts';
import { linux, mac, thisPlatform } from '../src/platform.ts';
import { plan } from '../src/plan.ts';
import { fileId, isFolder, scan } from '../src/scan.ts';
import { drawsBlocks } from '../src/ui.ts';
import { cloudAndPersonal, localData, windows as real } from '../src/windows.ts';
import { MB, NOW, onWindows, put, tempHome } from './helpers.ts';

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

const only = { skip: !onWindows };
const bytesOf = async (home: string, path = home) => (await scan({ home, platform: windows })).folders[path]?.bytes ?? 0;

test('an entry that looks like a link but is a folder counts as a folder', async t => {
  const home = await tempHome(t);
  await put(join(home, 'cloud/a'), 10);
  await symlink(join(home, 'cloud'), join(home, 'link'), 'junction');
  const entry = (folder: boolean, link: boolean) => ({ isDirectory: () => folder, isSymbolicLink: () => link });
  assert.equal(await isFolder(entry(false, true), join(home, 'cloud')), true, 'as OneDrive folders may appear');
  assert.equal(await isFolder(entry(false, true), join(home, 'link')), false);
  assert.equal(await isFolder(entry(true, false), join(home, 'cloud')), true);
  assert.equal(await isFolder(entry(false, false), join(home, 'cloud/a')), false);
});

test('files are told apart even when their numbers are too long for JavaScript', async t => {
  const home = await tempHome(t);
  const [a, b] = [await put(join(home, 'a'), 10), await put(join(home, 'b'), 10)];
  const rounded = { dev: 1, ino: 2 ** 60 };
  assert.notEqual(await fileId(a, rounded), await fileId(b, rounded));
  assert.equal(await fileId(a, rounded), await fileId(a, rounded));
  assert.equal(await fileId(a, { dev: 1, ino: 5 }), '1:5');
});

test('personal folders and OneDrive are left out of the report unless asked', async t => {
  const home = await tempHome(t);
  const personal = ['documents', 'OneDrive', 'OneDrive - Acme Ltd', 'Work Cloud'];
  for (const name of [...personal, 'OneDriveTools', 'code']) await put(join(home, name, 'a'), 2 * MB);
  assert.deepEqual((await cloudAndPersonal(home, { OneDriveCommercial: join(home, 'Work Cloud'), OneDrive: 'relative', OneDriveConsumer: join(home, '..', 'other') })).sort(), [...personal].sort());
  const platform = { ...windows, userFolders: (at: string) => cloudAndPersonal(at, { OneDrive: join(at, 'Work Cloud') }) };
  const skipped = async (all: boolean) => (await scan({ home, platform, all })).skipped.map(skip => skip.path).sort();
  assert.deepEqual(await skipped(false), personal.map(name => join(home, name)).sort());
  assert.deepEqual(await skipped(true), []);
  assert.equal(typeof real.userFolders, 'function');
  assert.match((await say(home, [], { platform })).text, /private folders: add --all/);
});

test('draws blocks only in terminals known to show them', () => {
  assert.equal(drawsBlocks('darwin', {}), true);
  assert.deepEqual([drawsBlocks('linux', { LANG: 'C' }), drawsBlocks('linux', { LANG: 'C.UTF-8' })], [false, true]);
  assert.deepEqual([drawsBlocks('win32', {}), drawsBlocks('win32', { WT_SESSION: 'x' }), drawsBlocks('win32', { TERM_PROGRAM: 'vscode' })], [false, true, true]);
});

test('an interrupted report is not saved', async t => {
  const home = await tempHome(t);
  const { code, text } = await say(home, [], { signal: AbortSignal.abort() });
  assert.equal(code, 130);
  assert.match(text, /incomplete/);
  await assert.rejects(access(join(home, 'own/scans')));
});

test('real Windows: a mostly empty file counts as what it uses', only, async t => {
  const home = await tempHome(t);
  const file = join(home, 'a');
  execFileSync('fsutil', ['file', 'createNew', file, '100000000']);
  assert.ok(await bytesOf(home) >= 100 * MB);
  execFileSync('fsutil', ['sparse', 'setflag', file]);
  execFileSync('fsutil', ['sparse', 'setrange', file, '0', '100000000']);
  assert.ok(await bytesOf(home) < MB);
});

test('real Windows: links between folders are not followed', only, async t => {
  const home = await tempHome(t);
  await put(join(home, 'a/b/file'), 3 * MB);
  await symlink(join(home, 'a'), join(home, 'a/b/loop'), 'junction');
  await symlink(join(home, 'a'), join(home, 'again'), 'junction');
  assert.ok(Math.abs(await bytesOf(home) - 3 * MB) < MB / 10);
});

test('real Windows: very long paths, closed folders and files in use', only, async t => {
  const home = await tempHome(t);
  const deep = join(home, ...Array.from({ length: 12 }, (_, i) => `${i}`.repeat(1) + 'x'.repeat(40)));
  assert.ok(deep.length > 400);
  await put(join(deep, 'file'), 2 * MB);
  const busy = await put(join(home, 'busy/file'), 2 * MB);
  const lock = spawn('powershell', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${busy}','Open','Read','None'); 'ready'; Start-Sleep 60`]);
  await new Promise(done => lock.stdout.once('data', done));
  await put(join(home, 'closed/file'), 2 * MB);
  execFileSync('icacls', [join(home, 'closed'), '/deny', '*S-1-1-0:(RX)']);
  const result = await scan({ home, platform: windows });
  execFileSync('icacls', [join(home, 'closed'), '/remove:d', '*S-1-1-0']);
  lock.kill();
  await new Promise(done => lock.once('exit', done));
  assert.ok(result.folders[deep]!.bytes >= 2 * MB);
  assert.ok(result.folders[join(home, 'busy')]!.bytes >= 2 * MB);
  assert.deepEqual(result.skipped, [{ path: join(home, 'closed'), reason: 'permission' }]);
});

test('real Windows: sizes match what Windows says', only, async t => {
  const home = await tempHome(t);
  for (let i = 0; i < 20; i++) await put(join(home, `d${i % 4}/f${i}`), MB);
  execFileSync('compact', ['/c', join(home, 'd0', 'f0')]);
  const script = `$t=Add-Type -PassThru -Name S -Namespace W -MemberDefinition '[DllImport("kernel32.dll",CharSet=CharSet.Unicode)] public static extern uint GetCompressedFileSizeW(string n, out uint h);'; $s=0; Get-ChildItem -Recurse -File '${home}' | % { $h=0; $s+=$t::GetCompressedFileSizeW($_.FullName,[ref]$h) }; $s`;
  const said = Number(execFileSync('powershell', ['-NoProfile', '-Command', script]).toString().trim());
  assert.ok(said > 15 * MB && said < 20 * MB, String(said));
  assert.ok(Math.abs(await bytesOf(home) - said) < said / 100);
});

test('names the deepest folder that explains the size', async t => {
  const home = await tempHome(t);
  await put(join(home, 'work/app/cache/a'), 20 * MB);
  assert.ok((await say(home, [])).text.includes(`  ${join('~', 'work/app/cache')}\n`));
});

test('names the app behind the size, not all of AppData', async t => {
  const home = await tempHome(t);
  for (const name of ['Local/One', 'Local/Two', 'Roaming/Three']) await put(join(home, 'AppData', name, 'a'), 101 * MB);
  const { text } = await say(home, []);
  for (const name of ['Local/One', 'Local/Two', 'Roaming/Three']) assert.equal(text.split(`${join('~/AppData', name)}\n`).length, 3, `${name}, as grown and as big`);
  assert.doesNotMatch(text, /AppData([\\/](Local|Roaming))?\n/);
});
