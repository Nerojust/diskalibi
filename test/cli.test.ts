import assert from 'node:assert/strict';
import { access, chmod, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { nodeProblem, show, why, type Io } from '../src/cli.ts';
import { loadScans } from '../src/history.ts';
import { mac } from '../src/platform.ts';
import { scan } from '../src/scan.ts';
import { cleaningTest, main, MB, NOW, put, tempHome } from './helpers.ts';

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

cleaningTest('unknown command or flag exits 2 and names it', async t => {
  const home = await tempHome(t);
  for (const argv of [['wat'], ['--wat']]) {
    const { code, text } = await run(home, argv);
    assert.equal(code, 2);
    assert.match(text, /wat/);
  }
});

const quiet: Io['overrides'] = {
  plan: { now: NOW, viaNpx: false, running: async () => [], hasTool: async () => true, installedIds: async () => [], mounts: async () => [] },
  execute: { settleMs: 0, tools: { running: async () => [], mounts: async () => [], snapshots: async () => 0, trash: path => rm(path, { recursive: true }) } },
};
async function withCaches(t: TestContext) {
  const home = await tempHome(t);
  const gradle = join(home, '.gradle/caches/8.1');
  const chrome = join(home, 'Library/Caches/Google/Chrome/Default');
  await put(join(gradle, 'file'), 3 * MB);
  await put(join(chrome, 'file'), 2 * MB);
  return { home, gradle, chrome };
}
const exists = (path: string) => access(path).then(() => true, () => false);

/** Chooses everything that can be rebuilt, like pressing "a" then Enter. */
const pickAll = (trash = false): Io['pick'] => async items => {
  for (const item of items) item.selected = !item.review;
  return { trash };
};

cleaningTest('answering anything but y removes nothing', async t => {
  const { home, gradle } = await withCaches(t);
  for (const answer of ['', 'n', 'nope', '99', 'a']) {
    const { code, text } = await run(home, ['clean', '--all'], { overrides: quiet, pick: pickAll(), ask: async () => answer });
    assert.equal(code, 0);
    assert.match(text, /Nothing was removed/);
  }
  assert.equal(await exists(gradle), true);
});

cleaningTest('y removes what was chosen, and the receipt can be shown again', async t => {
  const { home, gradle } = await withCaches(t);
  const { code, text } = await run(home, ['clean', '--all'], { overrides: quiet, pick: pickAll(), ask: async () => 'y' });
  assert.equal(code, 0);
  assert.equal(await exists(gradle), false);
  assert.match(text, /Expected .* measured/);
  assert.match((await run(home, ['receipt'])).text, /Expected .* measured/);
});

cleaningTest('without a terminal, prints the plan and exits 2', async t => {
  const { home, gradle } = await withCaches(t);
  const { code, text } = await run(home, ['clean'], { overrides: quiet });
  assert.equal(code, 2);
  assert.match(text, /Gradle cache/);
  assert.equal(await exists(gradle), true);
});

cleaningTest('--yes needs a named rule, and removes only that rule', async t => {
  const { home, gradle, chrome } = await withCaches(t);
  assert.equal((await run(home, ['clean', '--yes'], { overrides: quiet })).code, 2);
  assert.equal(await exists(gradle), true);
  const unknown = await run(home, ['clean', '--yes', '--rule', 'nope'], { overrides: quiet });
  assert.equal(unknown.code, 2);
  assert.match(unknown.text, /nope/);
  const review = await run(home, ['clean', '--yes', '--rule', 'large-files'], { overrides: quiet });
  assert.equal(review.code, 2);
  assert.match(review.text, /large-files/);
  assert.equal((await run(home, ['clean', '--yes', '--rule', 'gradle'], { overrides: quiet })).code, 0);
  assert.equal(await exists(gradle), false);
  assert.equal(await exists(chrome), true);
});

cleaningTest('an interrupted sweep removes nothing', async t => {
  const { home, gradle } = await withCaches(t);
  const { code } = await run(home, ['clean', '--yes', '--rule', 'gradle'], { overrides: quiet, signal: AbortSignal.abort() });
  assert.equal(code, 130);
  assert.equal(await exists(gradle), true);
});

cleaningTest('a failed removal exits 1 and says why', async t => {
  const { home, gradle } = await withCaches(t);
  const trash = async () => { throw new Error('no room'); };
  const overrides = { ...quiet, execute: { ...quiet.execute, tools: { ...quiet.execute.tools, trash } } };
  const { code, text } = await run(home, ['clean', '--trash', '--yes', '--rule', 'gradle'], { overrides });
  assert.equal(await exists(gradle), true);
  assert.equal(code, 1);
  assert.match(text, /Could not remove/);
});

cleaningTest('receipt with no history', async t => {
  assert.match((await run(await tempHome(t), ['receipt'])).text, /No cleanup yet/);
});

test('hides control characters in file names', () => {
  assert.equal(show(join('/h', 'a\x1b[31mb\u202e'), join('/h')), join('~', 'a?[31mb?'));
});

cleaningTest('every command opens with the name and byline', async t => {
  const home = await tempHome(t);
  for (const argv of [[], ['clean'], ['receipt'], ['--help']]) {
    const { text } = await run(home, argv, { overrides: quiet });
    assert.ok(text.startsWith('diskalibi: every file needs an alibi\nby Nerojust\n'), argv.join() || 'why');
  }
});

cleaningTest('the byline is dimmed only when colour is on', async t => {
  const { text } = await run(await tempHome(t), ['receipt'], { color: true });
  assert.match(text, /\x1b\[2mby Nerojust\x1b\[22m/);
});

cleaningTest('says plainly that removal is permanent, and deletes for good', async t => {
  const { home, gradle } = await withCaches(t);
  let question = '';
  const { text } = await run(home, ['clean', '--all'], { overrides: quiet, pick: pickAll(), ask: async asked => { question = asked; return 'y'; } });
  assert.match(question, /Permanently delete .*cannot be undone/s);
  assert.equal(await exists(gradle), false);
  assert.doesNotMatch(text, /Trash/);
});

cleaningTest('choosing the Trash moves everything there, tool caches included', async t => {
  const { home, gradle } = await withCaches(t);
  await put(join(home, '.npm/_cacache/file'), 2 * MB);
  let question = '';
  const { text } = await run(home, ['clean', '--all'], { overrides: quiet, pick: pickAll(true), ask: async asked => { question = asked; return 'y'; } });
  assert.match(question, /Move 3 items .* to the Trash/s);
  assert.match(text, /Expected 0 MB.*when you empty the Trash/s);
  assert.equal(await exists(gradle), false);
});

cleaningTest('--trash starts the checklist on the Trash, and works in scripts', async t => {
  const { home } = await withCaches(t);
  let started: boolean | undefined;
  await run(home, ['clean', '--all', '--trash'], { overrides: quiet, ask: async () => 'n', pick: async (_, trash) => { started = trash; return undefined; } });
  assert.equal(started, true);
  assert.match((await run(home, ['clean', '--trash', '--yes', '--rule', 'gradle'], { overrides: quiet })).text, /when you empty the Trash/);
});

cleaningTest('Ctrl-C at the question removes nothing and exits 130', async t => {
  const { home, gradle } = await withCaches(t);
  const stop = new AbortController();
  const { code } = await run(home, ['clean'], { overrides: quiet, signal: stop.signal, ask: async () => { stop.abort(); return ''; } });
  assert.equal(code, 130);
  assert.equal(await exists(gradle), true);
});

cleaningTest('progress text cannot carry control characters', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/a\x1b[31m/file'), 2 * MB);
  const seen: string[] = [];
  await run(home, ['clean'], { overrides: quiet, progress: text => seen.push(text) });
  assert.ok(seen.some(text => text.includes('a?[31m')));
  assert.ok(!seen.join('').includes('\x1b'));
});

cleaningTest('--all warns that iCloud may delete items on other devices', async t => {
  const { home } = await withCaches(t);
  assert.match((await run(home, ['clean', '--all'], { overrides: quiet })).text, /iCloud/);
});

cleaningTest('asks before searching personal folders, and searches them only on yes', async t => {
  const home = await tempHome(t);
  const modules = join(home, 'Documents/app/node_modules');
  await put(join(modules, 'file'), 2 * MB);
  for (const name of ['package.json', 'yarn.lock']) await put(join(home, 'Documents/app', name), 10);
  const questions: string[] = [];
  const ask = (answers: string[]) => async (question: string) => { questions.push(question); return answers.shift() ?? ''; };
  const no = await run(home, ['clean'], { overrides: quiet, ask: ask(['n']) });
  assert.match(questions[0]!, /Desktop, Documents, Downloads.*macOS may ask/s);
  assert.doesNotMatch(no.text, /node_modules/);
  const yes = await run(home, ['clean'], { overrides: quiet, ask: ask(['y', 'n']) });
  assert.match(yes.text, /node_modules: Documents\/app/);
  assert.equal(await exists(modules), true);
});

cleaningTest('offers to open System Settings when macOS blocks a folder, and only then', async t => {
  const { home } = await withCaches(t);
  let opened = 0;
  const openSettings = async () => { opened++; };
  const questions: string[] = [];
  const ask = async (question: string) => { questions.push(question); return /System Settings/.test(question) ? 'y' : 'n'; };
  await run(home, ['clean', '--all'], { overrides: quiet, ask, openSettings });
  assert.equal(opened, 0);
  await put(join(home, 'Documents/file'), 10);
  await chmod(join(home, 'Documents'), 0);
  const { text } = await run(home, ['clean', '--all'], { overrides: quiet, ask, openSettings }).finally(() => chmod(join(home, 'Documents'), 0o700));
  assert.equal(opened, 1);
  assert.match(text, /~\/Documents/);
  assert.match(text, /Full Disk Access/);
});

cleaningTest('scripts are never asked about access', async t => {
  const { home } = await withCaches(t);
  const ask = async () => assert.fail('asked');
  assert.equal((await run(home, ['clean', '--yes', '--rule', 'gradle'], { overrides: quiet, ask })).code, 0);
});

cleaningTest('with the checklist, removal still needs a final y', async t => {
  const { home, gradle, chrome } = await withCaches(t);
  const pick: Io['pick'] = async items => { items.find(item => item.ruleId === 'gradle')!.selected = true; return { trash: false }; };
  let question = '';
  await run(home, ['clean', '--all'], { overrides: quiet, pick, ask: async asked => { question = asked; return ''; } });
  assert.match(question, /Permanently delete 1 item .*cannot be undone/s);
  assert.equal(await exists(gradle), true);
  await run(home, ['clean', '--all'], { overrides: quiet, pick, ask: async () => 'y' });
  assert.equal(await exists(gradle), false);
  assert.equal(await exists(chrome), true);
});

cleaningTest('leaving the checklist removes nothing and asks nothing', async t => {
  const { home, gradle } = await withCaches(t);
  const { text } = await run(home, ['clean', '--all'], { overrides: quiet, pick: async () => undefined, ask: async () => assert.fail('asked') });
  assert.match(text, /Nothing was removed/);
  assert.equal(await exists(gradle), true);
});

cleaningTest('the last look lists every item that needs a decision, with its warning', async t => {
  const home = await tempHome(t);
  for (let i = 0; i < 15; i++) await put(join(home, `Library/Application Support/com.gone${i}.app/x`), 2 * MB);
  const overrides = { ...quiet, plan: { ...quiet!.plan, installedIds: async () => ['com.other.app'] } };
  const pick: Io['pick'] = async items => { for (const item of items) item.selected = true; return { trash: false }; };
  const { text } = await run(home, ['clean', '--all'], { overrides, pick, ask: async () => 'n' });
  for (let i = 0; i < 15; i++) assert.match(text, new RegExp(`com\\.gone${i}\\.app`));
  assert.equal(text.match(/cannot be recovered/g)?.length, 15);
});

cleaningTest('refuses to run as the administrator', async t => {
  const { code, text } = await run(await tempHome(t), ['clean'], { uid: 0 });
  assert.equal(code, 2);
  assert.match(text, /sudo/);
});

cleaningTest('the last look names every item, however many there are', async t => {
  const home = await tempHome(t);
  for (let index = 0; index < 15; index++) await put(join(home, `.gradle/caches/v${index}/file`), 2 * MB);
  const { text } = await run(home, ['clean', '--all'], { overrides: quiet, pick: pickAll(), ask: async () => 'n' });
  for (let index = 0; index < 15; index++) assert.match(text, new RegExp(`caches/v${index}\\n`));
});

test('--version prints only the version', async t => {
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const { code, text } = await run(await tempHome(t), ['--version']);
  assert.equal(code, 0);
  assert.equal(text.trim(), version);
});

test('without creation dates, it says so instead of guessing', async t => {
  const home = await tempHome(t);
  await put(join(home, 'a/file'), 2 * MB);
  const lines: string[] = [];
  await why(false, { home, out: line => lines.push(line) }, async options => ({ ...await scan(options), undated: true }));
  assert.match(lines.join('\n'), /does not record when files were created/);
  assert.doesNotMatch(lines.join('\n'), /estimate/);
});

cleaningTest('cleaning stops when the home folder is on the network', async t => {
  const { home } = await withCaches(t);
  const { code, text } = await run(home, ['clean'], { platform: { ...mac, homeProblem: async () => 'your home folder is on a network disk' } });
  assert.equal(code, 2);
  assert.match(text, /network disk/);
});

test('says which Node is needed', () => {
  assert.match(nodeProblem('18.20.0')!, /22\.18/);
  assert.match(nodeProblem('22.17.1')!, /22\.18/);
  for (const version of ['22.18.0', '24.0.0']) assert.equal(nodeProblem(version), undefined);
});
