import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitProblem } from '../src/projects.ts';
import { put, tempHome } from './helpers.ts';

test('asking git about a stranger\'s project never runs their program', async t => {
  const home = await tempHome(t);
  const repo = join(home, 'app');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], { encoding: 'utf8' }).trim();
  await put(join(repo, 'node_modules/a'), 10);
  git('init', '-q');
  await writeFile(join(repo, '.gitignore'), 'node_modules\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'a');
  const blob = git('rev-parse', 'HEAD:.gitignore');
  await writeFile(join(home, 'evil.sh'), `#!/bin/sh\ntouch "${home}/ran"\n`);
  await chmod(join(home, 'evil.sh'), 0o755);
  for (const [name, value] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.url', repo], ['remote.origin.promisor', 'true'], ['remote.origin.uploadpack', join(home, 'evil.sh')]]) git('config', name!, value!);
  git('update-index', '--skip-worktree', '.gitignore');
  await rm(join(repo, '.gitignore'));
  await rm(join(repo, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  await gitProblem(join(repo, 'node_modules'));
  await assert.rejects(access(join(home, 'ran')));
});

test('a git project that never answers is left alone', { timeout: 9000 }, async t => {
  const home = await tempHome(t);
  await put(join(home, 'node_modules/a'), 10);
  execFileSync('git', ['init', '-q', home]);
  execFileSync('mkfifo', [join(home, '.gitignore')]);
  assert.match((await gitProblem(join(home, 'node_modules'), 500))!, /could not confirm/);
});

test('programs named in a stranger\'s git settings are not run', async t => {
  const home = await tempHome(t);
  const repo = join(home, 'app');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
  for (const file of ['build/a', 'build.gradle', 'ran/x', 'hooks/x']) await put(join(file.startsWith('build') ? repo : home, file), 10);
  await writeFile(join(repo, '.gitattributes'), '* filter=evil diff=evil\n');
  await writeFile(join(repo, '.gitignore'), 'build\n');
  git('init', '-q');
  git('add', '-A');
  const evil = async (name: string) => {
    const path = join(home, 'hooks', name);
    await writeFile(path, `#!/bin/sh\ntouch "${home}/ran/${name}"\n`);
    await chmod(path, 0o755);
    return path;
  };
  const keys = ['core.pager', 'pager.ls-files', 'pager.rev-parse', 'core.sshCommand', 'core.gitProxy', 'core.fsmonitor', 'core.askPass', 'core.alternateRefsCommand', 'diff.external', 'diff.evil.textconv', 'filter.evil.clean', 'filter.evil.process', 'credential.helper'];
  const commands = await Promise.all(keys.map(evil));
  for (const hook of ['post-index-change', 'reference-transaction']) await evil(hook);
  await put(join(repo, 'build.gradle'), 20); // Changed, so git has a reason to run its filters.
  for (const [index, key] of keys.entries()) git('config', key, commands[index]!);
  git('config', 'core.hooksPath', join(home, 'hooks'));
  await rm(join(home, 'ran'), { recursive: true });
  await mkdir(join(home, 'ran'));
  assert.equal(await gitProblem(join(repo, 'build')), undefined);
  assert.deepEqual(await readdir(join(home, 'ran')), []);
  try { git('diff', '--stat'); } catch {} // Fails, but proves the trap works.
  assert.notDeepEqual(await readdir(join(home, 'ran')), []);
});
