import { sep } from 'node:path';
import type { Item } from './types.ts';

export const size = (bytes: number): string =>
  Math.abs(bytes) >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;

/** File names can contain terminal control codes, or letters that look like nothing; never print them raw. */
export const clear = (text: string): string => text.replace(/\p{Cc}|\p{Cf}|\p{Zl}|\p{Zp}|[\u115f\u1160\u2800\u3164\uffa0]/gu, '?');

export const total = (items: Item[]): number => items.reduce((sum, item) => sum + item.bytes, 0);
export const count = (items: unknown[]): string => `${items.length} ${items.length === 1 ? 'item' : 'items'}`;

export function painter(color: boolean) {
  const style = (on: number, off: number) => (text: string): string => (color ? `\x1b[${on}m${text}\x1b[${off}m` : text);
  return { bold: style(1, 22), dim: style(2, 22), red: style(31, 39), green: style(32, 39), yellow: style(33, 39), cyan: style(36, 39) };
}
export type Paint = ReturnType<typeof painter>;

export function bar(share: number, width: number): string {
  const full = Math.round(Math.min(1, Math.max(0, share || 0)) * width);
  return '█'.repeat(full) + '░'.repeat(width - full);
}

/** Whether the terminal can show more than plain characters, by the settings Linux uses. */
export const utf8 = (env: Record<string, string | undefined>): boolean => /utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || '');
/** Older Windows consoles, and Linux terminals without UTF-8, show our blocks and arrows as rubbish. */
export const drawsBlocks = (system: string, env: Record<string, string | undefined>): boolean =>
  system === 'win32' ? Boolean(env.WT_SESSION) || env.TERM_PROGRAM === 'vscode' : system !== 'linux' || utf8(env);
const PLAIN: Record<string, string> = { '█': '#', '░': '-', '●': '*', '○': 'o', '›': '>', '─': '-', '…': '.', '↑': '^', '↓': 'v' };
/** Swaps what we draw for plain characters. File names stay as they are. */
export const plainText = (text: string): string => text.replace(/[█░●○›─…↑↓]/g, letter => PLAIN[letter]!);

/** Columns a text takes up in the terminal: Chinese, Japanese, Korean and emoji take two. */
export const width = (text: string): number => {
  let columns = 0;
  for (const letter of text) {
    if (/\p{M}/u.test(letter)) continue;
    columns += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|\p{Emoji_Presentation}|[\u{20000}-\u{3fffd}]/u.test(letter) ? 2 : 1;
  }
  return columns;
};
const pad = (text: string, to: number): string => text + ' '.repeat(Math.max(0, to - width(text)));

/** Too small to see what is being chosen. */
export const tooSmall = (rows: number, columns: number): boolean => rows < 12 || columns < 40;

/** Cut to a width, keeping the end, which is the useful part of a path. */
function fit(text: string, most: number, keep: 'start' | 'end' = 'start'): string {
  const letters = [...clear(text)];
  if (width(letters.join('')) <= most) return letters.join('');
  while (letters.length && width(letters.join('')) > most - 1) {
    if (keep === 'start') letters.pop();
    else letters.shift();
  }
  return keep === 'start' ? `${letters.join('')}…` : `…${letters.join('')}`;
}

export type Picker = { items: Item[]; cursor: number; top: number; trash: boolean; noTrash?: boolean };
export type View = { home: string; rows: number; columns: number; paint: Paint };

/** Applies one key. Returns a value only when the person is finished. */
export function press(state: Picker, key: string): 'continue' | 'cancel' | undefined {
  const { items } = state;
  const move = (to: number) => { state.cursor = Math.max(0, Math.min(items.length - 1, to)); };
  switch (key) {
    case 'up': case 'k': move(state.cursor - 1); return undefined;
    case 'down': case 'j': move(state.cursor + 1); return undefined;
    case 'pageup': move(state.cursor - 10); return undefined;
    case 'pagedown': move(state.cursor + 10); return undefined;
    case 'home': move(0); return undefined;
    case 'end': move(items.length - 1); return undefined;
    case 'space': {
      const item = items[state.cursor];
      if (item) item.selected = !item.selected;
      return undefined;
    }
    case 'a': {
      // Items that need a decision are only ever ticked one at a time.
      const safe = items.filter(item => !item.review);
      if (safe.every(item => item.selected)) for (const item of items) item.selected = false;
      else for (const item of safe) item.selected = true;
      return undefined;
    }
    case 't': state.trash = !state.trash && !state.noTrash; return undefined;
    case 'return': case 'enter': return items.some(item => item.selected) ? 'continue' : undefined;
    case 'q': case 'escape': case 'ctrl-c': return 'cancel';
    default: return undefined;
  }
}

/** The whole screen as lines, never taller or wider than the window. */
export function renderPicker(state: Picker, view: View): string[] {
  const { home, rows, columns, paint } = view;
  const { items, cursor, trash } = state;
  if (tooSmall(rows, columns)) return ['Please make', 'this window', 'larger.'].slice(0, rows).map(text => text.slice(0, columns));
  const chosen = items.filter(item => item.selected);
  const largest = Math.max(1, ...items.map(item => item.bytes));
  const barWidth = columns >= 90 ? 16 : columns >= 64 ? 8 : 0;
  const nameWidth = Math.max(4, columns - 16 - (barWidth ? barWidth + 2 : 0));

  const list: string[] = [];
  let cursorLine = 0;
  items.forEach((item, index) => {
    if (index === 0 || item.review !== items[index - 1]!.review) {
      const group = items.filter(other => other.review === item.review);
      if (index) list.push('');
      const title = fit(`${item.review ? 'NEEDS YOUR DECISION' : 'CAN BE REBUILT'}  ${size(total(group))}`, columns - 2);
      list.push(`  ${item.review ? paint.yellow(title) : paint.green(title)}`);
    }
    const here = index === cursor;
    if (here) cursorLine = list.length;
    const mark = item.selected ? paint.green('●') : paint.dim('○');
    const name = pad(fit(item.name, nameWidth), nameWidth);
    const amount = size(item.bytes).padStart(9);
    const meter = barWidth ? `  ${paint.dim(bar(item.bytes / largest, barWidth))}` : '';
    list.push(`${here ? paint.cyan('›') : ' '} ${mark} ${here ? paint.bold(name) : name} ${amount}${meter}`);
  });

  const option = (on: boolean, text: string, color: (text: string) => string) => (on ? color(paint.bold(`● ${text}`)) : paint.dim(`○ ${text}`));
  const rule = paint.dim('─'.repeat(columns));
  const current = items[cursor];
  const path = current ? (current.path.startsWith(home + sep) ? `~${current.path.slice(home.length)}` : current.path) : '';
  const footer = [
    rule,
    `  ${fit(path, columns - 2, 'end')}`,
    `  ${paint.dim(fit(current ? `${current.why}.` : '', columns - 2))}`,
    `  ${(current?.review ? paint.yellow : paint.dim)(fit(current ? `${current.cost}.` : '', columns - 2))}`,
    rule,
    `  ${chosen.length ? paint.bold(fit(`${count(chosen)} selected, ${size(total(chosen))}`, columns - 2)) : paint.dim(fit('Nothing selected yet', columns - 2))}`,
    state.noTrash ? `  ${option(true, columns < 60 ? 'Delete' : 'Delete permanently', paint.red)}` : `  ${option(!trash, columns < 60 ? 'Delete' : 'Delete permanently', paint.red)}   ${option(trash, columns < 60 ? 'Trash' : 'Move to Trash', paint.green)}   ${paint.dim('t to switch')}`,
    `  ${paint.dim(fit('↑↓ move   space select   a all   enter continue   q quit', columns - 2))}`,
  ];
  const header = rows >= 20 ? [`${paint.bold('diskalibi')}  ${paint.dim('by Nerojust')}`, ''] : [];

  const space = Math.max(1, rows - header.length - footer.length);
  if (cursorLine < state.top) state.top = cursorLine;
  if (cursorLine >= state.top + space) state.top = cursorLine - space + 1;
  if (cursor === 0) state.top = 0;
  state.top = Math.max(0, Math.min(state.top, list.length - space));
  if (cursorLine >= state.top + space) state.top = cursorLine - space + 1;
  return [...header, ...list.slice(state.top, state.top + space), ...footer];
}
