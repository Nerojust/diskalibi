import assert from 'node:assert/strict';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { findLeftovers, readIds, spotlightWorks } from '../src/leftovers.ts';
import { put, tempHome } from './helpers.ts';

async function found(home: string, installedIds: () => Promise<string[]>) {
  return (await findLeftovers({ home, installedIds })).map(path => basename(path)).sort();
}

test('finds only exact IDs whose maker has no installed app', async t => {
  const home = await tempHome(t);
  for (const name of ['com.gone.app', 'com.acme.film', 'com.acme.film.helper', 'com.acme.old', 'com.apple.thing', 'Film', 'two.parts', '1.2.3']) {
    await put(join(home, 'Library/Application Support', name, 'file'), 10);
  }
  await put(join(home, 'Library/Caches/org.gone.other/file'), 10);
  assert.deepEqual(await found(home, async () => ['COM.Acme.Film']), ['com.gone.app', 'org.gone.other']);
});

test('finds nothing when installed apps cannot be listed', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Application Support/com.gone.app/file'), 10);
  assert.deepEqual(await found(home, async () => []), []);
  assert.deepEqual(await found(home, async () => { throw new Error('Spotlight is off'); }), []);
});

test('does not trust Spotlight when it misses most of the Applications folder', () => {
  const apps = ['/Applications/A.app', '/Applications/B.app', '/Applications/C.app'];
  assert.equal(spotlightWorks(new Set(apps), apps), true);
  assert.equal(spotlightWorks(new Set(['/Applications/A.app']), apps), false);
  assert.equal(spotlightWorks(new Set(), []), false);
});

test('one unreadable app is enough to offer no leftovers', async () => {
  const read = async (app: string) => (app.includes('Odd') ? '' : 'com.a.b');
  assert.deepEqual(await readIds(['/Applications/A.app'], ['/Applications/A.app'], read), ['com.a.b']);
  assert.deepEqual(await readIds(['/Applications/A.app', '/Applications/Odd.app'], ['/Applications/Odd.app'], read), []);
  assert.deepEqual(await readIds(['/Applications/A.app', '/deep/Odd.app'], ['/Applications/A.app'], read), ['com.a.b']);
});
