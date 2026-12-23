import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findRunning, parseProcesses } from '../src/processes.ts';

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
