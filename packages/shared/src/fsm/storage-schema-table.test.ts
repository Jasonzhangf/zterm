import { describe, expect, it, vi } from 'vitest';
import {
  createStorageSchemaTable,
  createTypedSignalChannel,
  type StorageLike,
} from './storage-schema-table';
import {
  androidPipStateSignalChannel,
  androidRemoteBackSignalChannel,
  harmonyContinuationSignalChannel,
  harmonyDeviceProfileSignalChannel,
  installAndroidNativeBridge,
  nativeImeInsetsChangeSignalChannel,
  nativeSafeAreaChangeSignalChannel,
} from './android-native-bridge';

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

  it('supports clear(), onWriteError throw propagation, and isolates subscriber errors', () => {
    const map = new Map<string, string>();
    const mem = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
      removeItem: (k: string) => { map.delete(k); },
    };
    const throwingStorage = {
      getItem: () => null,
      setItem: () => { throw new Error('quota exceeded'); },
      removeItem: () => { throw new Error('quota exceeded'); },
    };

    const table = createStorageSchemaTable({
      ignoredFlag: { kind: 'boolean', key: 'k:ignored', fallback: false },
      strictFlag: { kind: 'boolean', key: 'k:strict', fallback: false, onWriteError: 'throw' },
    });

    expect(table.ignoredFlag.write(true, throwingStorage)).toBe(false);
    expect(() => table.strictFlag.write(true, throwingStorage)).toThrow('quota exceeded');

    const badSub = vi.fn(() => { throw new Error('sub crash'); });
    const goodSub = vi.fn();
    table.ignoredFlag.subscribe(badSub);
    table.ignoredFlag.subscribe(goodSub);
    expect(table.ignoredFlag.write(true, mem)).toBe(true);
    expect(goodSub).toHaveBeenCalledWith(true);

    table.ignoredFlag.clear(mem);
    expect(map.has('k:ignored')).toBe(false);
    expect(goodSub).toHaveBeenCalledWith(false);
  });

  it('installs the Android native bridge and routes PiP and back signals without CustomEvent', () => {
    const win: { __ztermPipActive?: boolean; __ztermNativeBridge?: ReturnType<typeof installAndroidNativeBridge> } = {};
    const doc: { documentElement: null | { dataset: Record<string, string | undefined> } } = {
      documentElement: null,
    };
    const bridge = installAndroidNativeBridge(win, doc);
    const pipEvents: boolean[] = [];
    const backCalls: number[] = [];
    const unsubPip = androidPipStateSignalChannel.subscribe(({ active }) => pipEvents.push(active));
    const unsubBack = androidRemoteBackSignalChannel.subscribe(() => backCalls.push(1));
    const safeAreas: number[] = [];
    const imeInsets: Array<{ bottomPx: number; source: 'android' | 'harmony' }> = [];
    const profiles: Array<Record<string, unknown>> = [];
    const continuations: number[] = [];
    const unsubSafe = nativeSafeAreaChangeSignalChannel.subscribe(({ safeTopPx }) => safeAreas.push(safeTopPx));
    const unsubIme = nativeImeInsetsChangeSignalChannel.subscribe((payload) => imeInsets.push(payload));
    const unsubProfile = harmonyDeviceProfileSignalChannel.subscribe((profile) => profiles.push(profile));
    const unsubCont = harmonyContinuationSignalChannel.subscribe(() => continuations.push(1));

    try {
      bridge.emitPipState(false);
      expect(win.__ztermPipActive).toBe(false);
      doc.documentElement = { dataset: {} };
      bridge.emitPipState(true);
      expect(win.__ztermPipActive).toBe(true);
      expect(doc.documentElement.dataset.ztermPip).toBe('1');
      bridge.emitPipState(false);
      expect(doc.documentElement.dataset.ztermPip).toBeUndefined();
      bridge.emitRemoteAndroidBack();
      bridge.emitSafeAreaChange(42);
      bridge.emitImeInsetsChange(280);
      bridge.emitHarmonyKeyboardInset(310);
      bridge.emitHarmonyDeviceProfile({ formFactor: 'tablet', widthVp: 1280, heightVp: 800 });
      bridge.emitHarmonyContinuation();
      expect(pipEvents).toEqual([false, true, false]);
      expect(backCalls).toHaveLength(1);
      expect(safeAreas).toEqual([42]);
      expect(imeInsets).toEqual([
        { bottomPx: 280, source: 'android' },
        { bottomPx: 310, source: 'harmony' },
      ]);
      expect(profiles).toEqual([{ formFactor: 'tablet', widthVp: 1280, heightVp: 800 }]);
      expect(continuations).toHaveLength(1);
    } finally {
      unsubPip();
      unsubBack();
      unsubSafe();
      unsubIme();
      unsubProfile();
      unsubCont();
    }
  });

  it('bridges legacy installed-HAP/APK DOM shell events into typed signal channels idempotently', () => {
    const listeners = new Map<string, Array<(event: Event) => void>>();
    const win: {
      __ztermPipActive?: boolean;
      __ztermNativeSafeTopPx?: number;
      __ztermNativeImeBottomPx?: number;
      __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number;
      __ZTERM_HARMONY_DEVICE_PROFILE?: Record<string, unknown>;
      __ztermNativeBridge?: ReturnType<typeof installAndroidNativeBridge>;
      addEventListener: (type: string, listener: (event: Event) => void) => void;
    } = {
      addEventListener(type, listener) {
        const existing = listeners.get(type) ?? [];
        existing.push(listener);
        listeners.set(type, existing);
      },
    };
    const emit = (type: string, detail?: unknown) => {
      const event = { detail } as Event;
      for (const listener of listeners.get(type) ?? []) {
        listener(event);
      }
    };

    installAndroidNativeBridge(win, { documentElement: { dataset: {} } });
    // Second install must be idempotent and must not duplicate listener deliveries.
    installAndroidNativeBridge(win, { documentElement: { dataset: {} } });

    const imeInsets: Array<{ bottomPx: number; source: 'android' | 'harmony' }> = [];
    const profiles: Array<Record<string, unknown>> = [];
    const continuations: number[] = [];
    const backs: number[] = [];
    const unsubIme = nativeImeInsetsChangeSignalChannel.subscribe((payload) => imeInsets.push(payload));
    const unsubProfile = harmonyDeviceProfileSignalChannel.subscribe((profile) => profiles.push(profile));
    const unsubCont = harmonyContinuationSignalChannel.subscribe(() => continuations.push(1));
    const unsubBack = androidRemoteBackSignalChannel.subscribe(() => backs.push(1));

    try {
      emit('zterm-harmony-keyboard-inset', { height: 320 });
      emit('zterm-harmony-keyboard-inset', { height: 0 });
      win.__ztermNativeImeBottomPx = 270;
      emit('zterm-ime-insets-change');
      emit('zterm-harmony-device-profile', { formFactor: 'foldable', widthVp: 965, heightVp: 1000 });
      emit('zterm-harmony-continuation');
      emit('zterm-remote-android-back');

      expect(imeInsets).toEqual([
        { bottomPx: 320, source: 'harmony' },
        { bottomPx: 0, source: 'harmony' },
        { bottomPx: 270, source: 'android' },
      ]);
      expect(win.__ZTERM_HARMONY_KEYBOARD_INSET_PX).toBe(0);
      expect(profiles).toEqual([{ formFactor: 'foldable', widthVp: 965, heightVp: 1000 }]);
      expect(continuations).toHaveLength(1);
      expect(backs).toHaveLength(1);
    } finally {
      unsubIme();
      unsubProfile();
      unsubCont();
      unsubBack();
    }
  });
});
