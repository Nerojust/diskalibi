import assert from 'node:assert/strict';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { sweep } from '../src/sweep.ts';
import { MB, NOW, put, tempHome } from './helpers.ts';

test('finds every kind of build folder, and only beside its project file', async t => {
  const home = await tempHome(t);
  const projects: Record<string, string[]> = {
    'js/node_modules': ['package.json', 'bun.lock'], 'rs/target': ['Cargo.toml', 'Cargo.lock', 'target/CACHEDIR.TAG'], 'ios/Pods': ['Podfile', 'Podfile.lock'],
    'and/build': ['build.gradle.kts'], 'web/.next': ['package.json'], 'dart/.dart_tool': ['pubspec.yaml', 'pubspec.lock'],
  };
  for (const [folder, files] of Object.entries(projects)) {
    await put(join(home, folder, 'file'), 10);
    await put(join(home, 'bare', folder.split('/')[1]!, 'file'), 10);
    for (const file of files) await put(join(home, folder, '..', file), 10);
  }
  const { projects: found } = await sweep({ now: NOW, home });
  assert.deepEqual(found.map(item => relative(home, item.path)).sort(), Object.keys(projects).sort());
});

test('finds projects anywhere, and in personal folders only with all', async t => {
  const home = await tempHome(t);
  for (const place of ['deep/er/place', 'Documents/app', 'Pictures/app']) {
    await put(join(home, place, 'node_modules/file'), 10);
    await put(join(home, place, 'package.json'), 10);
    await put(join(home, place, 'yarn.lock'), 10);
  }
  const paths = async (all: boolean) => (await sweep({ now: NOW, home, all })).projects.map(item => relative(home, item.path)).sort();
  assert.deepEqual(await paths(false), ['deep/er/place/node_modules']);
  assert.deepEqual(await paths(true), ['Documents/app/node_modules', 'deep/er/place/node_modules']);
});

test('does not search hidden folders, apps or libraries', async t => {
  const home = await tempHome(t);
  for (const place of ['.vscode/ext', 'Applications/A.app/Contents', 'Library/x']) {
    await put(join(home, place, 'node_modules/file'), 10);
    await put(join(home, place, 'package.json'), 10);
    await put(join(home, place, 'yarn.lock'), 10);
    await put(join(home, place, 'big.bin'), 2 * MB);
  }
  assert.deepEqual(await sweep({ now: NOW, home, limits: { large: MB, installer: MB } }), { projects: [], files: [], blocked: [] });
});

test('does not search cloud folders or virtual machines', async t => {
  const home = await tempHome(t);
  for (const place of ['Dropbox (Personal)', 'OneDrive - Contoso', 'vm/Windows.pvm']) await put(join(home, place, 'big.bin'), 2 * MB);
  assert.deepEqual((await sweep({ now: NOW, home, limits: { large: MB } })).files, []);
});

test('cloud folders are recognised anywhere, by name or by their marker file', async t => {
  const home = await tempHome(t);
  for (const place of ['work/Dropbox/app', 'My Drive/app', 'shared/app', 'mine/app']) {
    await put(join(home, place, 'node_modules/x'), 10);
    for (const file of ['package.json', 'yarn.lock']) await put(join(home, place, file), 10);
  }
  await put(join(home, 'shared/.stfolder/x'), 10);
  await put(join(home, '.dropbox/info.json'), 10); // The Dropbox app's own settings, not a synced folder.
  const { projects } = await sweep({ home, now: NOW });
  assert.deepEqual(projects.map(item => relative(home, item.path)), ['mine/app/node_modules']);
});

test('the home folder itself is never treated as a project', async t => {
  const home = await tempHome(t);
  await put(join(home, 'node_modules/x'), 10);
  for (const file of ['package.json', 'yarn.lock']) await put(join(home, file), 10);
  assert.deepEqual((await sweep({ home, now: NOW })).projects, []);
});

test('virtual disks and pieces of media libraries are never offered', async t => {
  const home = await tempHome(t);
  for (const file of ['vm/Win.vdi', 'vm/a.sparseimage', 'Music/iTunes/film.m4v', 'w/Book.scriv/big', 'w/Old.aplibrary/big']) await put(join(home, file), 2 * MB);
  assert.deepEqual((await sweep({ home, now: NOW, all: true, limits: { large: MB } })).files, []);
});
