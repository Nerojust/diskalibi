import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { check } from '../src/guard.ts';
import { networkHome, parseMountInfo, parseUserDirs, procProcesses, userFolders, xdg } from '../src/linux.ts';
import { linux, type Platform } from '../src/platform.ts';
import { containerProblem, projectProblem } from '../src/processes.ts';
import { scan } from '../src/scan.ts';
import { sweep } from '../src/sweep.ts';
import { MB, NOW, onLinux, put, tempHome } from './helpers.ts';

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
  assert.throws(() => parseMountInfo('nonsense'));
  const home = await tempHome(t);
  await put(join(home, 'x/disk/a'), 10);
  assert.equal(await allowed(home, 'x', { ...LINUX, mounts: async () => [join(home, 'x/disk')] }), false);
  assert.equal(await allowed(home, 'x', { ...LINUX, homeProblem: async () => 'on the network' }), false);
});

test('settings for where files go count only inside the home folder', () => {
  assert.equal(xdg('XDG_DATA_HOME', '/h', '.local/share', {}), '/h/.local/share');
  assert.equal(xdg('XDG_DATA_HOME', '/h', '.local/share', { XDG_DATA_HOME: '/h/data' }), '/h/data');
  for (const value of ['data', '/other/data', '', '/h', '/h/../x']) assert.equal(xdg('XDG_DATA_HOME', '/h', '.local/share', { XDG_DATA_HOME: value }), '/h/.local/share', value);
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
  assert.ok((await procProcesses('/proc', none)).includes(`cwd:${project}/`));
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
