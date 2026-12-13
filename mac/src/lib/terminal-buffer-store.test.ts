import { expect, it } from 'vitest';
import { createTerminalBufferStore } from './terminal-buffer-store';

it('retains the configured terminal history across buffer syncs, using 3000 by default', () => {
  const lines = Array.from({ length: 3200 }, (_, i) => ({ i, t: 'x' }));
  for (const [limit, expected] of [[undefined, 3000], [500, 500], [6000, 3200]] as const) {
    const store = createTerminalBufferStore(limit);
    store.applyServerMessage({ type: 'buffer-sync', payload: {
      revision: 1, startIndex: 0, endIndex: lines.length,
      availableStartIndex: 0, availableEndIndex: lines.length,
      cols: 1, rows: 24, cursorKeysApp: false, lines,
    } });
    expect(store.getState().canonicalBuffer.lines).toHaveLength(expected);
  }
});
