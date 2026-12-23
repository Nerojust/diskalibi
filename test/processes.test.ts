import assert from 'node:assert/strict';
import { macOnly, tempHome } from './helpers.ts';
import { spawn } from 'node:child_process';
import { mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { containerFolders, containerProblem, findRunning, parseProcesses, projectProblem, runTool, systemProcesses } from '../src/processes.ts';

test('leaves out itself and whatever started it', () => {
  const text = ' 1 0 /sbin/launchd\n 50 1 -zsh\n 60 50 npm exec diskalibi clean --rule gradle\n 70 60 node diskalibi clean --rule gradle\n 80 1 gradle build\n';
  assert.deepEqual(parseProcesses(text, 70), ['/sbin/launchd', '-zsh', 'gradle build']);
});

test('adds the folders programs run in, but not where a shell is waiting', () => {
  const text = ' 50 1 -zsh\n 70 50 node diskalibi\n 80 1 node server.js\n 90 1 /bin/bash\n';
  const folders = 'p50\nfcwd\nn/Users/a/x\np70\nfcwd\nn/Users/a/x\np80\nfcwd\nn/Users/a/npm\np90\nfcwd\nn/Users/a/y\n';
  const list = parseProcesses(text, 70, folders);
  assert.deepEqual(list.filter(line => line.startsWith('cwd:')), ['cwd:/Users/a/npm/']);
  assert.equal(findRunning(['npm'], list), undefined);
});

test('finds a project with an accented name, whatever the language settings', macOnly, async t => {
  const home = await tempHome(t);
  const project = join(home, 'café');
  await mkdir(project);
  const saved = { LANG: process.env.LANG, LC_ALL: process.env.LC_ALL };
  Object.assign(process.env, { LANG: 'C', LC_ALL: 'C' });
  const child = spawn('/bin/sleep', ['20'], { cwd: project });
  t.after(() => {
    child.kill();
    for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  });
  await new Promise(done => child.once('spawn', done));
  const commands = await systemProcesses((tool, args) => (tool.startsWith('/') ? runTool(tool, args) : fails()));
  assert.equal(await projectProblem(project, home, commands), 'its project is running');
  assert.equal(await projectProblem(project.normalize('NFD'), home, commands), 'its project is running');
});

const fails = (more: object = {}) => { throw Object.assign(new Error('Cannot connect'), { code: 1, ...more }); };
/** Answers like the docker command. `engines` maps each context to the folders its containers use. */
const docker = (engines: Record<string, string[] | undefined>, podman?: string[]) => async (tool: string, args: string[]): Promise<string> => {
  if (tool === 'podman') return podman ? (args[0] === 'ps' ? 'p1' : podman.join('\n')) : fails({ code: 'ENOENT' });
  if (tool !== 'docker') return fails({ code: 'ENOENT' });
  if (args[0] === 'context') return Object.keys(engines).map(name => `${name}\t${name === 'remote' ? 'ssh://server' : 'unix:///x.sock'}`).join('\n');
  const folders = engines[args[1]!];
  if (!folders) return fails();
  return args[2] === 'ps' ? (folders.length ? 'abc\n' : '') : `${folders.join('\n')}\n\n`;
};
const ENGINE = '/Applications/Docker.app/Contents/MacOS/com.docker.backend services';

test('asks every local Docker, and Podman, which folders containers use', async () => {
  const run = docker({ default: ['/host_mnt/Users/a/app'], other: ['/Users/a/b'], remote: ['/Users/a/not-here'] }, ['/Users/a/c']);
  assert.deepEqual(await containerFolders([], run), ['box:/Users/a/app/', 'box:/Users/a/b/', 'box:/Users/a/c/']);
});

test('a container folder reached through a link counts at its real place too', async t => {
  const home = await tempHome(t);
  await mkdir(join(home, 'real/app'), { recursive: true });
  await symlink(join(home, 'real'), join(home, 'dev'));
  assert.ok((await containerFolders([], docker({ default: [join(home, 'dev/app')] }))).includes(`box:${join(home, 'real/app')}/`));
});

test('no container tool, or none running, means no containers', async () => {
  assert.deepEqual(await containerFolders(['node x'], async () => fails({ code: 'ENOENT' })), []);
  assert.deepEqual(await containerFolders(['node x'], docker({ default: undefined })), []);
  assert.deepEqual(await containerFolders(['/opt/homebrew/bin/limactl hostagent default'], docker({ default: undefined })), [], 'Lima alone is not Docker');
});

test('containers that cannot be asked about count as unknown', async () => {
  const stopped = docker({ default: undefined });
  for (const engine of [ENGINE, '/Applications/Rancher Desktop.app/Contents/Resources/lima/bin/limactl hostagent 0', '/opt/homebrew/bin/limactl hostagent colima']) {
    assert.deepEqual(await containerFolders([engine], stopped), ['box:?'], engine);
  }
  assert.deepEqual(await containerFolders([ENGINE], docker({ default: undefined }, [])), ['box:?'], 'Podman cannot answer for Docker');
  assert.deepEqual(await containerFolders(['/opt/podman/bin/gvproxy -mtu 1500'], docker({ default: [] })), ['box:?'], 'Docker cannot answer for Podman');
  assert.deepEqual(await containerFolders([], async () => fails({ killed: true })), ['box:?']);
  assert.deepEqual(await containerFolders([`grep ${ENGINE}`, 'zsh -c /usr/bin/dockerd x'], stopped), [], 'a mention is not the program');
  assert.match(containerProblem('/Users/a/x', ['box:?'])!, /did not answer/);
});

test('the list of what is running includes containers, and says when folders are unknown', async () => {
  const system = (lsof: () => string) => async (tool: string, args: string[]) =>
    tool === '/bin/ps' ? '80 1 node server.js' : tool === '/usr/sbin/lsof' ? lsof() : docker({ default: ['/Users/a/app'] })(tool, args);
  assert.deepEqual(await systemProcesses(system(() => 'p80\nn/Users/a/x\n')), ['node server.js', 'cwd:/Users/a/x/', 'box:/Users/a/app/']);
  assert.ok((await systemProcesses(system(() => fails({ stdout: 'p80\nn/Users/a/x\n' })))).includes('cwd:/Users/a/x/'));
  assert.ok((await systemProcesses(system(() => fails({ killed: true, stdout: 'p80\nn/Users/a/x\n' })))).includes('cwd:?'));
});
