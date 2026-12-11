import { describe, expect, it, vi } from 'vitest';
import {
  createStorageSchemaTable,
  createTypedSignalChannel,
  type StorageLike,
} from './storage-schema-table';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
}

describe('createStorageSchemaTable & createTypedSignalChannel', () => {
  it('evaluates enum, boolean, and custom cells with fallbacks and removal predicates', () => {
    const mem = createMemoryStorage();
    const table = createStorageSchemaTable({
      mode: { kind: 'enum', key: 'k:mode', fallback: 'fit' as 'fit' | 'fill', allowed: ['fit', 'fill'] as const },
      audio: { kind: 'boolean', key: 'k:audio', fallback: false },
      pos: {
        kind: 'custom',
        key: 'k:pos',
        fallback: { x: null as number | null, y: null as number | null },
        parse: (raw) => (raw ? JSON.parse(raw) : { x: null, y: null }),
        serialize: (v) => (v.x === null || v.y === null ? null : JSON.stringify(v)),
      },
    });

    expect(table.mode.read(mem)).toBe('fit');
    mem.setItem('k:mode', 'invalid');
    expect(table.mode.read(mem)).toBe('fit');
    table.mode.write('fill', mem);
    expect(table.mode.read(mem)).toBe('fill');

    expect(table.audio.read(mem)).toBe(false);
    table.audio.write(true, mem);
    expect(table.audio.read(mem)).toBe(true);

    table.pos.write({ x: 12, y: 34 }, mem);
    expect(table.pos.read(mem)).toEqual({ x: 12, y: 34 });
    table.pos.write({ x: null, y: 34 }, mem);
    expect(mem.getItem('k:pos')).toBeNull();
  });

  it('delivers typed signals synchronously without DOM CustomEvent', () => {
    const ch = createTypedSignalChannel<{ id: string }>();
    const fn = vi.fn();
    const unsub = ch.subscribe(fn);
    ch.publish({ id: 's1' });
    expect(fn).toHaveBeenCalledWith({ id: 's1' });
    unsub();
    ch.publish({ id: 's2' });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
