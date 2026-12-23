import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { check } from '../src/guard.ts';
import { linux, mac, thisPlatform } from '../src/platform.ts';
import { put, tempHome } from './helpers.ts';

test('knows Mac and Linux, and refuses anything else', () => {
  assert.equal(thisPlatform('darwin'), mac);
  assert.equal(thisPlatform('linux'), linux);
  assert.throws(() => thisPlatform('win32'), /does not support win32 yet/);
});

test('nothing can be removed on a system that is not supported', async t => {
  const home = await tempHome(t);
  await put(join(home, 'cache/x/file'), 10);
  const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
  const verdict = await check(join(home, 'cache/x'), { home, within: join(home, 'cache'), mounts: async () => [] })
    .finally(() => Object.defineProperty(process, 'platform', real));
  assert.equal(verdict.ok, false);
  assert.match((verdict as { reason: string }).reason, /does not support/);
});

test('folders of one system never appear in the other', () => {
  const places = (system: typeof mac) => [...system.private, ...system.personal, ...system.never, ...system.rules.map(rule => rule.path), system.caches('/h'), system.dataDir('/h')].join('\n');
  assert.doesNotMatch(places(linux), /Library|Movies|iTunes/);
  assert.doesNotMatch(places(mac), /\.config|\.cache|\.local|snap/);
});

test('the Mac protects and cleans exactly what 0.1.2 did', () => {
  assert.deepEqual(mac.rules.map(rule => rule.id), ['gradle', 'npm', 'yarn', 'cocoapods', 'homebrew', 'xcode-derived', 'xcode-devices', 'xcode-archives', 'chrome']);
  assert.deepEqual(mac.personal, ['Desktop', 'Documents', 'Downloads', 'Movies', 'Music']);
  assert.deepEqual([...mac.never].sort(), [
    '.aws', '.gnupg', '.kube', '.ssh', 'Library/Application Support/AddressBook', 'Library/Application Support/MobileSync', 'Library/Calendars', 'Library/CloudStorage',
    'Library/Containers', 'Library/Group Containers', 'Library/Keychains', 'Library/Mail', 'Library/Messages', 'Library/Mobile Documents', 'Library/Photos', 'Library/Reminders',
    'Movies/TV', 'Music/Music', 'Music/iTunes', 'Pictures',
  ]);
  assert.deepEqual([mac.caches('/h'), mac.dataDir('/h')], ['/h/Library/Caches', '/h/Library/Application Support/diskalibi']);
  assert.deepEqual([...mac.installers], ['.dmg', '.pkg', '.iso', '.xip', '.ipsw']);
  assert.deepEqual([...mac.realData], ['JetBrains', 'pypoetry']);
});
