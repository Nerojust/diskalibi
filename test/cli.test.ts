import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { main, type Io } from '../src/cli.ts';
import { loadScans } from '../src/history.ts';
import { MB, put, tempHome } from './helpers.ts';

async function run(home: string, argv: string[], io: Partial<Io> = {}) {
  const lines: string[] = [];
  const code = await main(argv, { home, out: line => lines.push(line), ...io });
  return { code, text: lines.join('\n') };
}

test('first run says estimate, later runs compare', async (t: TestContext) => {
  const home = await tempHome(t);
  await put(join(home, 'a/file'), 2 * MB);
  const first = await run(home, []);
  assert.equal(first.code, 0);
  assert.match(first.text, /estimate/);
  assert.doesNotMatch(first.text, /Grew since/);
  assert.match((await run(home, [])).text, /Grew since/);
});

test('shows unexamined space', async t => {
  assert.match((await run(await tempHome(t), [])).text, /Not examined:/);
});

test('an interrupted scan is marked, not saved, and exits 130', async t => {
  const home = await tempHome(t);
  const { code, text } = await run(home, [], { signal: AbortSignal.abort() });
  assert.equal(code, 130);
  assert.match(text, /incomplete/);
  assert.deepEqual(await loadScans(join(home, 'Library/Application Support/diskalibi/scans')), []);
});

test('unknown command or flag exits 2 and names it', async t => {
  const home = await tempHome(t);
  for (const argv of [['wat'], ['--wat']]) {
    const { code, text } = await run(home, argv);
    assert.equal(code, 2);
    assert.match(text, /wat/);
  }
});
