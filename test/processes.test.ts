import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseProcesses } from '../src/processes.ts';

test('leaves out itself and whatever started it', () => {
  const text = ' 1 0 /sbin/launchd\n 50 1 -zsh\n 60 50 npm exec diskalibi clean --rule gradle\n 70 60 node diskalibi clean --rule gradle\n 80 1 gradle build\n';
  assert.deepEqual(parseProcesses(text, 70), ['/sbin/launchd', '-zsh', 'gradle build']);
});
