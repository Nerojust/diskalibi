import { emitKeypressEvents, type Key } from 'node:readline';
import type { Item } from './types.ts';
import { painter, plainText, press, renderPicker, tooSmall, type Picker } from './ui.ts';

// Own screen, no cursor, no line wrap, and pasted text marked as such.
const OPEN = '\x1b[?1049h\x1b[?25l\x1b[?7l\x1b[?2004h';
const CLOSE = '\x1b[?2004l\x1b[?7h\x1b[?25h\x1b[?1049l';
/** Keys pressed before the list could be seen are not answers to it. */
const IGNORE_MS = 300;

/** Full-screen checklist. Resolves with the choice, or undefined when the person leaves. */
export function pick(items: Item[], options: { home: string; color: boolean; trash: boolean; noTrash?: boolean; plain?: boolean; signal: AbortSignal; stop: () => void }): Promise<{ trash: boolean } | undefined> {
  const { stdin, stdout } = process;
  const state: Picker = { items, cursor: 0, top: 0, trash: options.trash, noTrash: options.noTrash };
  const paint = painter(options.color);
  const draw = () => {
    const lines = renderPicker(state, { home: options.home, rows: stdout.rows || 24, columns: stdout.columns || 80, paint });
    const text = lines.map(line => `${line}\x1b[K`).join('\n');
    stdout.write(`\x1b[H${options.plain ? plainText(text) : text}\x1b[J`);
  };
  return new Promise((resolve, reject) => {
    const shown = Date.now();
    let pasting = false;
    const restore = () => stdout.write(CLOSE);
    const finish = (settle: () => void) => {
      stdin.off('keypress', onKey);
      stdin.off('end', onCancel);
      stdout.off('resize', draw);
      options.signal.removeEventListener('abort', onCancel);
      process.off('exit', restore);
      stdin.setRawMode(false);
      stdin.pause();
      restore();
      settle();
    };
    const onCancel = () => finish(() => resolve(undefined));
    const onKey = (_: string | undefined, key: Key) => {
      try {
        const name = key.ctrl ? `ctrl-${key.name}` : key.name ?? '';
        if (name === 'ctrl-c') return options.stop(); // Fires abort, which cancels.
        if (name === 'paste-start') pasting = true;
        if (name === 'paste-end') pasting = false;
        const leaving = name === 'q' || name === 'escape';
        if (pasting || Date.now() - shown < IGNORE_MS) return;
        if (tooSmall(stdout.rows || 24, stdout.columns || 80) && !leaving) return;
        const result = press(state, name);
        if (result) finish(() => resolve(result === 'continue' ? { trash: state.trash } : undefined));
        else draw();
      } catch (error) {
        finish(() => reject(error));
      }
    };
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.on('keypress', onKey);
    stdin.once('end', onCancel);
    stdout.on('resize', draw);
    options.signal.addEventListener('abort', onCancel, { once: true });
    process.once('exit', restore);
    stdin.resume();
    stdout.write(OPEN);
    draw();
  });
}
