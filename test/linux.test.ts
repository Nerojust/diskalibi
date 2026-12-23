import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { access, chmod, mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { main, type Io } from '../src/cli.ts';
import { execute } from '../src/execute.ts';
import { check } from '../src/guard.ts';
import { cacheFolder, movedFolders, networkHome, outsideUnseen, parseMountInfo, parseUserDirs, procProcesses, receiptNotes, userFolders, xdg } from '../src/linux.ts';
import { linux, type Platform } from '../src/platform.ts';
import { plan } from '../src/plan.ts';
import { containerProblem, findRunning, projectProblem } from '../src/processes.ts';
import { scan } from '../src/scan.ts';
import { sweep } from '../src/sweep.ts';
import { painter, press, renderPicker, type Picker } from '../src/ui.ts';
import { cleaningTest as test, MB, NOW, onLinux, put, tempHome } from './helpers.ts';

/** Linux rules without the checks that need a real Linux. */
const LINUX: Platform = { ...linux, homeProblem: undefined, mounts: async () => [] };
const allowed = async (home: string, path: string, platform = LINUX) => (await check(join(home, path), { home, within: home, platform })).ok;

test('reads the names of personal folders in any language', () => {
  const text = '# made by xdg-user-dirs\n\nXDG_DESKTOP_DIR="$HOME/Escritorio"\nXDG_DOCUMENTS_DIR="$HOME/Mis \\"Documentos\\""\nXDG_MUSIC_DIR="/data/music"\nXDG_VIDEOS_DIR="$HOME/"\n';
  assert.deepEqual(parseUserDirs(text, '/home/ann'), ['/home/ann/Escritorio', '/home/ann/Mis "Documentos"', '/data/music', '/home/ann/']);
  assert.equal(parseUserDirs('XDG_DOCUMENTS_DIR=$(somewhere)\n', '/home/ann'), undefined);
  assert.equal(parseUserDirs('XDG_DOCUMENTS_DIR="Documentos"\n', '/home/ann'), undefined);
});

test('personal folders are protected under their translated names, and where links lead', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Documentos/letters/a'), 10);
  await put(join(home, 'stuff/films/old/a'), 10);
  await put(join(home, 'Documents/x/a'), 10);
  await put(join(home, 'work/x/a'), 10);
  await symlink(join(home, 'stuff/films'), join(home, 'Videos'));
  await mkdir(join(home, '.config'));
  await writeFile(join(home, '.config/user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documentos"\nXDG_MUSIC_DIR="$HOME/"\n');
  assert.deepEqual((await userFolders(home, linux.personal, {}))?.sort(), ['Documentos', 'Documents', 'stuff/films']);
  for (const path of ['Documentos', 'Documentos/letters', 'Documents/x', 'stuff', 'stuff/films/old']) assert.equal(await allowed(home, path), false, path);
  assert.equal(await allowed(home, 'work/x'), true);
  await put(join(home, 'Documentos/app/package.json'), 10);
  await put(join(home, 'Documentos/app/yarn.lock'), 10);
  await put(join(home, 'Documentos/app/node_modules/x/a'), 10);
  const found = async (all: boolean) => (await sweep({ home, now: NOW, all, platform: LINUX })).projects.length;
  assert.deepEqual([await found(false), await found(true)], [0, 1]);
});

test('when personal folders cannot be identified, only hidden folders may be touched', async t => {
  const home = await tempHome(t);
  await put(join(home, 'work/x/a'), 10);
  await put(join(home, '.gradle/caches/x/a'), 10);
  await mkdir(join(home, '.config'));
  await writeFile(join(home, '.config/user-dirs.dirs'), 'what is this');
  assert.equal(await allowed(home, 'work/x'), false);
  assert.equal(await allowed(home, '.gradle/caches/x'), true);
});

test('never offers places where Linux apps keep real data', async t => {
  const home = await tempHome(t);
  for (const name of ['.var/app/org.x', 'snap/x', '.config/x', '.local/share/x', '.mozilla/x', '.thunderbird/x', '.ssh/x', '.SSH2/../.gnupg/x', '.password-store/x', '.aws/x', '.kube/x', '.wine/x', '.steam/x', 'Insync/x']) {
    await mkdir(join(home, '.SSH2'), { recursive: true });
    await put(join(home, name, 'a'), 10);
    assert.equal(await allowed(home, name), false, name);
  }
});

test('capital letters make a different folder on Linux', onLinux, async t => {
  const top = await tempHome(t);
  await put(join(top, 'Ann/x/a'), 10);
  await put(join(top, 'ann/x/a'), 10);
  await put(join(top, 'Ann/.SSH/keys/a'), 10);
  const ask = async (path: string) => (await check(join(top, path), { home: join(top, 'Ann'), within: top, platform: LINUX })).ok;
  assert.deepEqual([await ask('Ann/x'), await ask('ann/x'), await ask('Ann/.SSH/keys')], [true, false, false]);
});

test('reads mounts, and stops for a home folder on the network', async t => {
  const text = '25 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw\n40 25 0:44 / /home/ann/my\\040disk rw - ext4 /dev/sdb1 rw\n41 25 0:45 / /net/homes rw master:2 - nfs4 server:/homes rw\n';
  const mounts = parseMountInfo(text);
  assert.deepEqual(mounts, [{ path: '/', type: 'ext4' }, { path: '/home/ann/my disk', type: 'ext4' }, { path: '/net/homes', type: 'nfs4' }]);
  assert.equal(networkHome('/home/ann', mounts), undefined);
  assert.match(networkHome('/net/homes/ann', mounts)!, /network/);
  assert.match(networkHome('/home/ann', [...mounts, { path: '/home', type: 'fuse.sshfs' }])!, /network/);
  assert.equal(networkHome('/nethomes/ann', [{ path: '/', type: 'btrfs' }, { path: '/net', type: 'cifs' }]), undefined);
  assert.match(networkHome('/h', [{ path: '/', type: 'gpfs' }])!, /network/, 'unfamiliar disks count as shared');
  assert.match(networkHome('/h', [{ path: '/', type: 'ext4' }, { path: '/', type: 'nfs' }])!, /network/, 'the later mount is the visible one');
  assert.match((await linux.homeProblem!('/'))!, /whole disk/);
  assert.throws(() => parseMountInfo('nonsense'));
  const home = await tempHome(t);
  await put(join(home, 'x/disk/a'), 10);
  assert.equal(await allowed(home, 'x', { ...LINUX, mounts: async () => [join(home, 'x/disk')] }), false);
  assert.equal(await allowed(home, 'x', { ...LINUX, homeProblem: async () => 'on the network' }), false);
});

test('settings for where files go count only inside the home folder', () => {
  assert.equal(xdg('XDG_DATA_HOME', '/h', '.local/share', {}), '/h/.local/share');
  assert.equal(xdg('XDG_DATA_HOME', '/h', '.local/share', { XDG_DATA_HOME: '/h/data' }), '/h/data');
  for (const value of ['data', '/other/data', '', '/h', '/h/', '/h//', '/h/./', '/h/x/../', '/h/../x']) assert.equal(xdg('XDG_DATA_HOME', '/h', '.local/share', { XDG_DATA_HOME: value }), '/h/.local/share', value);
});

test('a name that is not valid text makes its folder incomplete', async t => {
  const home = await tempHome(t);
  await put(join(home, 'x/bad\uFFFDname'), 10);
  const result = await scan({ home, platform: LINUX });
  assert.equal(result.folders[home]!.complete, false);
});

const ID = 'a'.repeat(64);
/** A made-up /proc folder: one entry per program. */
async function proc(root: string, programs: Record<number, { parent?: number; command: string[]; cwd?: string; cgroup?: string }>) {
  for (const [id, { parent = 1, command, cwd, cgroup = '0::/user.slice/docker.service\n' }] of Object.entries({ 1: { parent: 0, command: ['/sbin/init'], cwd: undefined, cgroup: undefined }, ...programs })) {
    await mkdir(join(root, id));
    await writeFile(join(root, id, 'stat'), `${id} (odd ) name) S ${parent} 1 1`);
    await writeFile(join(root, id, 'cmdline'), command.map(part => `${part}\0`).join(''));
    await writeFile(join(root, id, 'cgroup'), cgroup);
    if (cwd) await symlink(cwd, join(root, id, 'cwd'));
  }
}
const none = async (): Promise<string> => { throw Object.assign(new Error('no'), { code: 'ENOENT' }); };

test('reads what is running from /proc', async t => {
  const root = await tempHome(t);
  await proc(root, {
    10: { command: ['bash'], cwd: '/home/ann/shell' },
    20: { parent: 10, command: ['npm', 'exec', 'diskalibi'], cwd: '/home/ann/own' },
    30: { parent: 20, command: ['node', 'diskalibi'], cwd: '/home/ann/own' },
    40: { command: ['node', 'my server.js'], cwd: '/home/ann/app (deleted)' },
    50: { command: ['postgres'] },
    60: { command: [] },
  });
  assert.deepEqual((await procProcesses(root, none, 30)).sort(), ['/sbin/init', 'bash', 'cwd:/home/ann/app/', 'node my server.js', 'postgres'].sort());
});

test('when no folder can be read, projects are left alone', async t => {
  const root = await tempHome(t);
  await proc(root, { 50: { command: ['postgres'] } });
  assert.match((await projectProblem('/home/ann/app', '/home/ann', await procProcesses(root, none, 30)))!, /could not check/);
});

test('containers nobody will tell us about stop the cleaning, but an idle Docker does not', async t => {
  const problem = async (programs: Parameters<typeof proc>[1], run = none) => {
    const root = await tempHome(t);
    await proc(root, programs);
    return containerProblem('/home/ann/app', await procProcesses(root, run, 30));
  };
  const engine = { command: ['/usr/bin/dockerd', '-H', 'fd://'], cwd: '/' };
  const inside = { command: ['nginx'], cwd: '/', cgroup: `0::/system.slice/docker-${ID}.scope\n` };
  assert.equal(await problem({ 5: engine }), undefined);
  assert.match((await problem({ 5: engine, 6: inside }))!, /not allowed to ask/);
  const docker = async (tool: string, args: string[]) => {
    if (tool !== 'docker') return none();
    if (args[0] === 'context') return 'default\tunix:///var/run/docker.sock';
    return args.includes('ps') ? ID : '/home/ann/other\n';
  };
  assert.equal(await problem({ 5: engine, 6: inside }, docker), undefined);
  assert.match((await problem({ 6: inside }, async (tool, args) => (args.includes('ps') ? '' : docker(tool, args))))!, /not allowed to ask/, 'started by an administrator');
  assert.match((await problem({ 7: { command: ['/opt/docker-desktop/bin/com.docker.backend'], cwd: '/' } }))!, /did not answer/);
});

test('real Linux: sees a program running in a project', onLinux, async t => {
  const project = join(await tempHome(t), 'app');
  await mkdir(project);
  const child = spawn('sleep', ['20'], { cwd: project });
  t.after(() => child.kill());
  await new Promise(done => child.once('spawn', done));
  assert.ok((await linux.running()).includes(`cwd:${project}/`));
});

test('real Linux: reads mounts, and spots what would stop a removal halfway', onLinux, async t => {
  const home = await tempHome(t);
  assert.ok((await linux.mounts()).includes('/'));
  const path = join(home, 'a/x');
  await mkdir(join(path, 'inner'), { recursive: true });
  assert.equal(await linux.lockProblem(path), undefined);
  await chmod(join(path, 'inner'), 0o555);
  assert.match((await linux.lockProblem(path))!, /locked/);
  await chmod(join(path, 'inner'), 0o755);
  await put(join(path, 'inner/theirs'), 10);
  if (process.env.CI) {
    execFileSync('sudo', ['chown', 'root', join(path, 'inner/theirs')]);
    assert.match((await linux.lockProblem(path))!, /someone else/);
  }
});

test('real Linux: the total matches du', onLinux, async t => {
  const home = await tempHome(t);
  for (let i = 0; i < 30; i++) await put(join(home, `d${i % 5}/f${i}`), MB / 4);
  const du = Number(execFileSync('du', ['-s', '--block-size=1', home]).toString().split('\t')[0]);
  assert.ok(Math.abs((await scan({ home, platform: LINUX })).folders[home]!.bytes - du) < du / 100);
});

const rule = (id: string) => linux.rules.find(candidate => candidate.id === id)!;

test('each cache is left alone while its program runs, as Linux names it', () => {
  const lines: Record<string, string[]> = {
    gradle: ['/usr/lib/jvm/java-21/bin/java -cp /home/a/.gradle/lib/x.jar org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.9', '/opt/android-studio/bin/studio', '/opt/android-studio/jbr/bin/java -Xmx2g com.intellij.idea.Main', '/bin/sh ./gradle build'],
    npm: ['npm install', 'node /usr/bin/npx x'], yarn: ['node /usr/share/yarn/bin/yarn.js install', 'node /usr/bin/yarn add x'],
    homebrew: ['/bin/bash -p /home/linuxbrew/.linuxbrew/bin/brew install x'], chrome: ['/opt/google/chrome/chrome --type=renderer', '/usr/bin/google-chrome about:blank'],
  };
  assert.deepEqual(linux.rules.map(({ id }) => id).sort(), Object.keys(lines).sort());
  for (const [id, commands] of Object.entries(lines)) for (const command of commands) assert.ok(findRunning(rule(id).processes, [command]), command);
  assert.equal(findRunning(rule('yarn').processes, ['cat /home/a/.cache/yarnish']), undefined);
});

const quiet = { now: NOW, running: async () => [], hasTool: async () => true, viaNpx: false, mounts: async () => [] };
const free = { ...LINUX, lockProblem: async () => undefined };

test('finds Linux caches, and leaves real data among them alone', async t => {
  const home = await tempHome(t);
  for (const path of ['.cache/yarn/v6/a', '.cache/google-chrome/Default/a', '.cache/Homebrew/downloads/a', '.gradle/caches/8/a', '.npm/_cacache/a']) await put(join(home, path), 2 * MB);
  for (const name of ['some-app', 'JetBrains', 'Google', 'huggingface', 'torch', 'pypoetry', 'rclone', 'lm-studio', 'gpt4all', 'whisper', 'kagglehub', 'modelscope', 'llama.cpp', 'onedriver', 'gdfuse']) await put(join(home, '.cache', name, 'a'), 2 * MB);
  const { items } = await plan({ home, platform: free, limits: { cache: MB }, ...quiet });
  assert.deepEqual(items.filter(item => !item.review).map(item => item.ruleId).sort(), ['chrome', 'gradle', 'homebrew', 'npm', 'yarn']);
  assert.deepEqual(items.filter(item => item.review).map(item => item.path), [join(home, '.cache/some-app')]);
  assert.deepEqual(items.find(item => item.ruleId === 'yarn')!.action, { type: 'command', argv: ['yarn', 'cache', 'clean', '--cache-folder', join(home, '.cache/yarn')] });
});

test('follows a moved cache folder only inside home', async t => {
  assert.equal(cacheFolder('/h', {}), '/h/.cache');
  assert.equal(cacheFolder('/h', { XDG_CACHE_HOME: '/h/c' }), '/h/c');
  for (const value of ['c', '/other', '/h', '/h/', '/h/./', '/h/x/../']) assert.equal(cacheFolder('/h', { XDG_CACHE_HOME: value }), undefined, value);
  const home = await tempHome(t);
  await put(join(home, '.cache/yarn/a'), 2 * MB);
  assert.deepEqual((await plan({ home, platform: { ...free, caches: () => undefined }, ...quiet })).items, []);
});

test('old packages need a decision, and AppImage programs are never offered', async t => {
  const home = await tempHome(t);
  for (const name of ['a.deb', 'b.rpm', 'c.iso', 'd.AppImage']) await put(join(home, 'stuff', name), 2 * MB);
  const { items } = await plan({ home, platform: free, limits: { installer: MB, large: MB }, ...quiet });
  assert.deepEqual(items.map(item => [basename(item.path), item.ruleId, item.review]).sort(), [['a.deb', 'installers', true], ['b.rpm', 'installers', true], ['c.iso', 'installers', true]]);
});

async function say(home: string, argv: string[], io: Partial<Io> = {}, platform: Platform = free) {
  const lines: string[] = [];
  const code = await main(argv, { home, platform, out: line => lines.push(line), overrides: { plan: quiet, execute: { settleMs: 0, tools: { running: async () => [], mounts: async () => [], free: async () => 0 } } }, ...io });
  return { code, text: lines.join('\n') };
}

test('says nothing about Macs on Linux', async t => {
  const home = await tempHome(t);
  await put(join(home, 'app/node_modules/x/a'), 2 * MB);
  await put(join(home, 'app/package.json'), 10);
  await put(join(home, 'app/yarn.lock'), 10);
  await put(join(home, 'closed/a'), 10);
  await chmod(join(home, 'closed'), 0);
  const questions: string[] = [];
  const ask = async (question: string) => { questions.push(question); return 'y'; };
  const pick: Io['pick'] = async items => { for (const item of items) item.selected = true; return { trash: false }; };
  const texts = [await say(home, []), await say(home, ['--help']), await say(home, ['clean', '--all']), await say(home, ['clean'], { ask, pick }), await say(home, ['receipt'])].map(result => result.text);
  await chmod(join(home, 'closed'), 0o755);
  assert.match(texts[2]!, /closed/);
  assert.match(questions[0]!, /Pictures, Videos, Public and Templates/);
  assert.doesNotMatch([...texts, ...questions].join('\n'), /\bMac\b|macOS|iCloud|System Settings|Full Disk|Movies|xcode|app-leftovers/);
  const wrong = await say(home, ['clean', '--rule', 'xcode-derived']);
  assert.equal(wrong.code, 2);
  assert.match(wrong.text, /xcode-derived is not for this system/);
});

test('without a Trash, only deleting is offered, and --trash stops', async t => {
  const home = await tempHome(t);
  const path = await put(join(home, '.cache/yarn/a'), 2 * MB);
  const none: Platform = { ...free, hasTrash: async () => false };
  const { code, text } = await say(home, ['clean', '--trash', '--yes', '--rule', 'yarn'], {}, none);
  assert.equal(code, 2);
  assert.match(text, /no Trash/);
  await access(path);
  const state: Picker = { items: [], cursor: 0, top: 0, trash: false, noTrash: true };
  press(state, 't');
  assert.equal(state.trash, false);
  assert.doesNotMatch(renderPicker(state, { home, rows: 24, columns: 80, paint: painter(false) }).join('\n'), /Trash|to switch/);
});

test('explains why less space came back, and that Windows keeps it', async () => {
  const mounts = [{ path: '/', type: 'btrfs' }];
  assert.deepEqual(receiptNotes('/home/a', [{ path: '/', type: 'ext4' }], 'Linux version 6.8'), { gap: ['a program still has a removed file open'], always: [] });
  assert.match(receiptNotes('/home/a', mounts, '').gap.join(), /Btrfs snapshots/);
  assert.match(receiptNotes('/home/a', mounts, 'Linux version 6.6-microsoft-standard-WSL2').always.join(), /Windows/);
});

test('real Linux: the Trash takes a folder and can give it back', onLinux, async t => {
  // This one uses the real Trash, so only on a computer made for testing.
  if (!process.env.CI || !await linux.hasTrash!()) return t.skip('only in automatic tests, with gio');
  const path = join(homedir(), `diskalibi-test-${process.pid} -odd name`);
  await put(join(path, 'a'), 10);
  await linux.trash!(path);
  await assert.rejects(access(path));
  // Listing and restoring with gio needs a desktop running, so look in the Trash itself.
  await rename(join(xdg('XDG_DATA_HOME', homedir(), '.local/share'), 'Trash/files', basename(path)), path);
  await rm(join(xdg('XDG_DATA_HOME', homedir(), '.local/share'), 'Trash/info', `${basename(path)}.trashinfo`));
  await access(join(path, 'a'));
  await rm(path, { recursive: true });
});

test('finds the list of personal folders where the settings say, and hides them in the report', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Papiere/a'), 2 * MB);
  await mkdir(join(home, 'settings'));
  await writeFile(join(home, 'settings/user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Papiere"\n');
  assert.deepEqual(await userFolders(home, [], { XDG_CONFIG_HOME: join(home, 'settings') }), ['Papiere']);
  await mkdir(join(home, '.config'));
  await writeFile(join(home, '.config/user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Papiere"\n');
  assert.deepEqual((await scan({ home, platform: LINUX })).skipped.filter(skip => skip.path.endsWith('Papiere')).map(skip => skip.reason), ['private']);
  await rm(join(home, '.config/user-dirs.dirs'));
  await mkdir(join(home, '.config/user-dirs.dirs'));
  assert.equal(await userFolders(home, [], {}), undefined, 'present but unreadable');
});

test('data and settings folders stay protected after being moved', async t => {
  const home = await tempHome(t);
  await put(join(home, 'data/Steam/x/a'), 10);
  await mkdir(join(home, 'conf'));
  await symlink(home, `${home}-link`);
  t.after(() => rm(`${home}-link`));
  const names = await movedFolders(home, { XDG_DATA_HOME: `${home}-link/data`, XDG_CONFIG_HOME: join(home, 'conf/'), XDG_STATE_HOME: `${home}/` });
  assert.deepEqual(names.sort(), ['conf', 'data']);
  const platform = { ...LINUX, movedFolders: async () => names };
  assert.equal(await allowed(home, 'data/Steam/x', platform), false);
  await put(join(home, 'data/app/package.json'), 10);
  await put(join(home, 'data/app/yarn.lock'), 10);
  await put(join(home, 'data/app/node_modules/x/a'), 10);
  assert.equal((await sweep({ home, now: NOW, all: true, platform })).projects.length, 0);
  assert.equal(typeof linux.movedFolders, 'function');
});

test('a failure while reading what runs is never taken for nothing running', async t => {
  const root = await tempHome(t);
  await proc(root, { 50: { command: ['node', 'x.js'], cwd: '/a' } });
  await rm(join(root, '50/cmdline'));
  await mkdir(join(root, '50/cmdline')); // Reading a folder fails with neither "gone" nor "not allowed".
  await assert.rejects(procProcesses(root, none, 30));
});

test('a program in an unknown folder protects projects, unless its command or container says where it is', async t => {
  const problem = async (program: Parameters<typeof proc>[1][number], run = none) => {
    const root = await tempHome(t);
    await proc(root, { 5: { command: ['editor'], cwd: '/elsewhere' }, 6: program });
    return projectProblem('/home/ann/app', '/home/ann', await procProcesses(root, run, 30));
  };
  assert.match((await problem({ command: ['node', 'server.js'] }))!, /could not check/);
  assert.match((await problem({ command: ['next-server (v15)'] }))!, /could not check/);
  assert.equal(await problem({ command: ['node', '/srv/other/server.js'] }), undefined);
  assert.equal(await problem({ command: ['postgres'] }), undefined);
  const docker = async (tool: string, args: string[]) => (tool !== 'docker' ? none() : args[0] === 'context' ? 'default\tunix:///x' : args.includes('ps') ? ID : '/home/ann/other\n');
  assert.equal(await problem({ command: ['node', 'server.js'], cgroup: `0::/system.slice/docker-${ID}.scope` }, docker), undefined);
});

test('containers without an ID, and hidden programs, stop the cleaning too', async t => {
  for (const [cgroup, words] of [['0::/lxc.payload.dev/init.scope', /not allowed to ask/], ['0::/machine.slice/systemd-nspawn@x.service/payload', /not allowed to ask/]] as const) {
    const root = await tempHome(t);
    await proc(root, { 6: { command: ['nginx'], cwd: '/', cgroup } });
    assert.match(containerProblem('/home/ann/app', await procProcesses(root, none, 30))!, words);
  }
  const root = await tempHome(t);
  await proc(root, { 6: { command: ['nginx'], cwd: '/' } });
  await rm(join(root, '1'), { recursive: true });
  assert.match(containerProblem('/home/ann/app', await procProcesses(root, none, 30))!, /hides/);
});

test('inside a container, projects are left alone, because programs outside cannot be seen', async t => {
  const root = await tempHome(t);
  assert.deepEqual(await outsideUnseen([join(root, 'none')]), []);
  assert.match((await projectProblem('/h/app', '/h', await outsideUnseen([await put(join(root, '.dockerenv'), 0)])))!, /could not check/);
});

test('sees a project running under the home folder\'s other name', async t => {
  const top = await tempHome(t);
  const home = join(top, 'var/ann');
  for (const [name, bytes] of [['node_modules/x/a', 2 * MB], ['package.json', 10], ['yarn.lock', 10]] as const) await put(join(home, 'app', name), bytes);
  await symlink(join(top, 'var'), join(top, 'home'));
  const given = join(top, 'home/ann');
  const running = async () => [`node ${given}/app/server.js`];
  assert.equal((await plan({ home: given, platform: free, ...quiet, running })).items.length, 0);
  const { items } = await plan({ home: given, platform: free, ...quiet });
  assert.equal(items.length, 1);
  const receipt = await execute(items.map(item => ({ ...item, selected: true })), { home: given, platform: free, settleMs: 0, tools: { running, mounts: async () => [], free: async () => 0 } });
  assert.match(receipt.outcomes[0]!.reason!, /its project is running/);
});
