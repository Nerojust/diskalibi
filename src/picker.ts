import { emitKeypressEvents, type Key } from 'node:readline';
import type { Item } from './types.ts';
import { painter, press, renderPicker, type Picker } from './ui.ts';

const OPEN = '\x1b[?1049h\x1b[?25l';
const CLOSE = '\x1b[?25h\x1b[?1049l';

/** Full-screen checklist. Resolves true only when the person chooses to continue. */
export function pick(items: Item[], options: { home: string; color: boolean; trash: boolean; signal: AbortSignal; stop: () => void }): Promise<boolean> {
  const { stdin, stdout } = process;
  const state: Picker = { items, cursor: 0, top: 0 };
  const paint = painter(options.color);
  const draw = () => {
    const lines = renderPicker(state, { home: options.home, rows: stdout.rows || 24, columns: stdout.columns || 80, paint, trash: options.trash });
    stdout.write(`\x1b[H${lines.map(line => `${line}\x1b[K`).join('\n')}\x1b[J`);
  };
  return new Promise((resolve, reject) => {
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
    const onCancel = () => finish(() => resolve(false));
    const onKey = (_: string | undefined, key: Key) => {
      try {
        const name = key.ctrl ? `ctrl-${key.name}` : key.name ?? '';
        const result = press(state, name);
        if (name === 'ctrl-c') options.stop(); // Fires abort, which cancels.
        else if (result) finish(() => resolve(result === 'continue'));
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
