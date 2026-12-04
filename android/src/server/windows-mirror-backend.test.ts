import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createWindowsMirrorAppServer,
  type WindowsMirrorPtyProcess,
} from './windows-mirror-appserver';
import { createWindowsMirrorBackendRuntime } from './windows-mirror-backend';

function createFakePty(): WindowsMirrorPtyProcess & { emitOutput: (text: string) => void; written: string[] } {
  const dataListeners: Array<(data: string) => void> = [];
  const written: string[] = [];
  return {
    pid: 4242,
    written,
    write: (data: string) => {
      written.push(data);
      for (const listener of dataListeners) {
        listener(data);
      }
    },
    resize: () => {},
    kill: () => {},
    onData: (listener) => {
      dataListeners.push(listener);
    },
    onExit: () => {},
    emitOutput: (text: string) => {
      for (const listener of dataListeners) {
        listener(text);
      }
    },
  };
}

describe('Windows persistent mirror appserver & backend', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it('persists sessions and terminal buffer across backend client restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zterm-win-mirror-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const stateFilePath = join(dir, 'appserver.json');
    const fakePty = createFakePty();
    const appServer = createWindowsMirrorAppServer({
      stateFilePath,
      ptyFactory: () => fakePty,
    });
    const desc = await appServer.start();
    cleanups.push(() => appServer.stop());

    const backend1 = createWindowsMirrorBackendRuntime({
      stateFilePath,
      descriptorOverride: desc,
    });
    const created = backend1.createSession({ sessionName: 'cmd-1' });
    expect(created.sessionName).toBe('cmd-1');

    backend1.writeInput('cmd-1', 'echo hello\r\n');
    const snap1 = await backend1.readSnapshot('cmd-1');
    const line0 = snap1.bufferLines[snap1.visibleTopIndex ?? 0]!
      .map((c) => String.fromCodePoint(c.char))
      .join('')
      .trim();
    expect(line0).toContain('echo hello');

    // Simulate daemon restart: new backend instance attaches to same AppServer
    const backend2 = createWindowsMirrorBackendRuntime({
      stateFilePath,
      descriptorOverride: desc,
    });
    await backend2.warmMetadata?.();
    const sessions = backend2.listSessions();
    expect(sessions.map((s) => s.sessionName)).toContain('cmd-1');

    const snap2 = await backend2.readSnapshot('cmd-1');
    const persistedLine0 = snap2.bufferLines[snap2.visibleTopIndex ?? 0]!
      .map((c) => String.fromCodePoint(c.char))
      .join('')
      .trim();
    expect(persistedLine0).toContain('echo hello');

    expect(backend2.renameSession?.('cmd-1', 'cmd-renamed')).toBe('cmd-renamed');
    backend2.resizeSession?.('cmd-renamed', { cols: 100, rows: 30 });
    const snap3 = await backend2.readSnapshot('cmd-renamed');
    expect(snap3.cols).toBe(100);
    expect(snap3.rows).toBe(30);

    backend2.closeSession('cmd-renamed');
    await backend2.warmMetadata?.();
    expect(backend2.listSessions()).toHaveLength(0);
  });
});
