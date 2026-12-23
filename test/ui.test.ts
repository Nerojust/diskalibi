import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stripVTControlCharacters as plain } from 'node:util';
import type { Item } from '../src/types.ts';
import { cleaningTest } from './helpers.ts';
import { bar, painter, press, renderPicker, tooSmall, width, type Picker, plainText, utf8 } from '../src/ui.ts';

const MB = 1_000_000;
const item = (name: string, review = false, bytes = MB): Item => ({
  ruleId: 'r', name, path: `/h/work/${name}`, within: '/h/work', bytes, why: 'Why', cost: 'Cost', action: { type: 'delete' },
  identity: { dev: 1, ino: 1 }, newest: 0, processes: [], selected: false, review, upTo: false,
});
const start = (items: Item[]): Picker => ({ items, cursor: 0, top: 0, trash: false });
const many = () => [...Array.from({ length: 60 }, (_, i) => item(`build-${i}`)), ...Array.from({ length: 20 }, (_, i) => item(`maybe-${i}`, true))];
const view = { home: '/h', rows: 24, columns: 80, paint: painter(false) };

test('space changes only the highlighted item', () => {
  const state = start([item('a'), item('b'), item('c', true)]);
  press(state, 'down');
  press(state, 'space');
  assert.deepEqual(state.items.map(i => i.selected), [false, true, false]);
  press(state, 'space');
  assert.deepEqual(state.items.map(i => i.selected), [false, false, false]);
});

test('"a" selects everything that can be rebuilt, never what needs a decision', () => {
  const state = start([item('a'), item('b'), item('c', true)]);
  press(state, 'a');
  assert.deepEqual(state.items.map(i => i.selected), [true, true, false]);
});

test('"a" completes a partial choice, and clears a complete one', () => {
  const state = start([item('a'), item('b'), item('c', true)]);
  press(state, 'space');
  state.items[2]!.selected = true;
  press(state, 'a');
  assert.deepEqual(state.items.map(i => i.selected), [true, true, true]);
  press(state, 'a');
  assert.deepEqual(state.items.map(i => i.selected), [false, false, false]);
});

test('with only items that need a decision, "a" can still clear them', () => {
  const state = start([item('c', true)]);
  press(state, 'a');
  assert.equal(state.items[0]!.selected, false);
  press(state, 'space');
  press(state, 'a');
  assert.equal(state.items[0]!.selected, false);
});

test('t switches between deleting for good and the Trash, and both are always shown', () => {
  const state = start([item('a')]);
  const text = () => renderPicker(state, view).join('\n');
  assert.match(text(), /● Delete permanently +○ Move to Trash/);
  press(state, 't');
  assert.equal(state.trash, true);
  assert.match(text(), /○ Delete permanently +● Move to Trash/);
  press(state, 't');
  assert.equal(state.trash, false);
});

test('enter does nothing until something is selected', () => {
  const state = start([item('a')]);
  assert.equal(press(state, 'return'), undefined);
  assert.match(renderPicker(state, view).join('\n'), /Nothing selected/);
  press(state, 'space');
  assert.equal(press(state, 'return'), 'continue');
  for (const key of ['q', 'escape', 'ctrl-c']) assert.equal(press(state, key), 'cancel');
  for (const key of ['y', 'x', 'up', 'down', '']) assert.equal(press(state, key), undefined);
  assert.equal(state.items[0]!.selected, true);
});

test('always fits the window and shows the highlighted item', () => {
  for (const [rows, columns] of [[24, 80], [12, 40], [50, 200]] as const) {
    const state = start(many());
    for (let i = 0; i < 80; i++) {
      const lines = renderPicker(state, { ...view, rows, columns }).map(plain);
      assert.ok(lines.length <= rows, `${lines.length} lines in ${rows}`);
      for (const line of lines) assert.ok([...line].length <= columns, `${line.length}: ${line}`);
      const highlighted = lines.find(line => line.startsWith('›'));
      assert.ok(highlighted?.includes(state.items[state.cursor]!.name), `item ${i}`);
      press(state, 'down');
    }
    assert.equal(state.cursor, 79);
  }
});

cleaningTest('shows where the highlighted item is and what it costs', () => {
  const text = renderPicker(start([item('a')]), view).join('\n');
  assert.match(text, /~\/work\/a/);
  assert.match(text, /Cost/);
});

test('file names cannot control the terminal', () => {
  assert.ok(!renderPicker(start([item('a\x1b[2Jb\nc')]), view).join('').includes('\x1b'));
});

test('bars and colour', () => {
  assert.equal(bar(0.5, 10), '█████░░░░░');
  assert.equal(bar(7, 4), '████');
  assert.equal(bar(NaN, 4), '░░░░');
  assert.equal(painter(false).bold('x'), 'x');
  assert.equal(painter(true).bold('x'), '\x1b[1mx\x1b[22m');
});

test('wide characters are counted as two columns', () => {
  assert.equal(width('日本語'), 6);
  assert.equal(width('a👍b'), 4);
  const state = start([item('写真のバックアップ'.repeat(8))]);
  for (const line of renderPicker(state, view)) assert.ok(width(line) <= 80, line);
});

test('a window too small to show the choice says so', () => {
  for (const [rows, columns] of [[6, 80], [24, 20]] as const) {
    assert.equal(tooSmall(rows, columns), true);
    const lines = renderPicker(start(many()), { ...view, rows, columns });
    assert.ok(lines.length <= rows);
    assert.match(lines.join(' '), /larger/);
  }
  assert.equal(tooSmall(12, 40), false);
});

test('the warning has its own line, so a long reason cannot push it out of view', () => {
  const one = { ...item('a', true), why: 'Long reason '.repeat(10), cost: 'Contains finished files (App.dmg)' };
  assert.ok(renderPicker(start([one]), { ...view, columns: 50 }).some(line => line.includes('Contains finished files (App.dmg)')));
});

test('draws only plain characters where the terminal cannot show others', () => {
  const screen = renderPicker(start(many()), view).join('\n');
  assert.doesNotMatch(plainText(screen), /[^\x00-\x7f]/);
  assert.equal(plainText(screen).length, screen.length);
  assert.equal(plainText('~/Müsik'), '~/Müsik');
  assert.deepEqual([utf8({ LANG: 'en_US.UTF-8' }), utf8({ LC_ALL: 'C', LANG: 'en_US.UTF-8' }), utf8({ LC_CTYPE: 'C.utf8' }), utf8({})], [true, false, true, false]);
});
