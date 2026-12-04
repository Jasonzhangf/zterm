import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type {
  TerminalSessionIdentity,
  TerminalSourceAdapter,
  TerminalSourceMirrorSnapshot,
  TerminalSourceSession,
} from './terminal-source-adapter';
import {
  resolveDefaultWindowsMirrorStateFilePath,
  type WindowsMirrorAppServerDescriptor,
} from './windows-mirror-appserver';

export interface WindowsMirrorBackendOptions {
  stateFilePath?: string;
  defaultCols?: number;
  defaultRows?: number;
  spawnAppServer?: () => Promise<WindowsMirrorAppServerDescriptor>;
  descriptorOverride?: WindowsMirrorAppServerDescriptor;
}

function readDescriptor(stateFilePath: string): WindowsMirrorAppServerDescriptor | null {
  try {
    if (!existsSync(stateFilePath)) return null;
    const raw = JSON.parse(readFileSync(stateFilePath, 'utf8')) as Partial<WindowsMirrorAppServerDescriptor>;
    if (
      typeof raw.port === 'number'
      && raw.port > 0
      && typeof raw.token === 'string'
      && raw.token
    ) {
      return raw as WindowsMirrorAppServerDescriptor;
    }
    return null;
  } catch {
    return null;
  }
}

async function isDescriptorAlive(desc: WindowsMirrorAppServerDescriptor): Promise<boolean> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`http://127.0.0.1:${desc.port}/health`, {
      headers: { 'x-zterm-win-mirror-token': desc.token },
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function defaultSpawnAppServer(stateFilePath: string): Promise<WindowsMirrorAppServerDescriptor> {
  const scriptPath = typeof __filename !== 'undefined'
    ? __filename
    : fileURLToPath(new URL('./windows-mirror-appserver.ts', import.meta.url));
  const jsScriptPath = scriptPath.replace(/\.ts$/, '.js');
  const entry = existsSync(jsScriptPath) ? jsScriptPath : scriptPath;
  const child = spawn(
    process.execPath,
    entry.endsWith('.ts')
      ? ['--import', 'tsx', entry, '--serve-windows-mirror-appserver', '--state-file', stateFilePath]
      : [entry, '--serve-windows-mirror-appserver', '--state-file', stateFilePath],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  child.unref();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const desc = readDescriptor(stateFilePath);
    if (desc && (await isDescriptorAlive(desc))) {
      return desc;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('Timed out waiting for Windows mirror appserver to start');
}

export function createWindowsMirrorBackendRuntime(
  options: WindowsMirrorBackendOptions = {},
): TerminalSourceAdapter {
  const stateFilePath = options.stateFilePath ?? resolveDefaultWindowsMirrorStateFilePath();
  const defaultCols = options.defaultCols ?? 120;
  const defaultRows = options.defaultRows ?? 36;
  let activeDescriptor: WindowsMirrorAppServerDescriptor | null = options.descriptorOverride ?? null;
  let ensurePromise: Promise<WindowsMirrorAppServerDescriptor> | null = null;
  let cachedSessions: TerminalSourceSession[] = [];
  let mutationChain: Promise<unknown> = Promise.resolve();
  let localSeq = 1;

  const ensureDescriptor = async (): Promise<WindowsMirrorAppServerDescriptor> => {
    if (activeDescriptor && (await isDescriptorAlive(activeDescriptor))) {
      return activeDescriptor;
    }
    if (ensurePromise) {
      return ensurePromise;
    }
    ensurePromise = (async () => {
      const existing = readDescriptor(stateFilePath);
      if (existing && (await isDescriptorAlive(existing))) {
        activeDescriptor = existing;
        return existing;
      }
      const spawned = options.spawnAppServer
        ? await options.spawnAppServer()
        : await defaultSpawnAppServer(stateFilePath);
      activeDescriptor = spawned;
      return spawned;
    })().finally(() => {
      ensurePromise = null;
    });
    return ensurePromise;
  };

  const callAppServer = async <T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> => {
    const desc = await ensureDescriptor();
    const res = await fetch(`http://127.0.0.1:${desc.port}${path}`, {
      method,
      headers: {
        'x-zterm-win-mirror-token': desc.token,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const json = await res.json() as T & { error?: string };
    if (!res.ok) {
      throw new Error(json.error || `Windows mirror appserver HTTP ${res.status}`);
    }
    return json;
  };

  const enqueueSessionOp = <T>(_sessionName: string, task: () => Promise<T>): Promise<T> => {
    const next = mutationChain.catch(() => undefined).then(task);
    mutationChain = next;
    return next;
  };

  const refreshSessions = async (): Promise<TerminalSourceSession[]> => {
    const { sessions } = await callAppServer<{ sessions: TerminalSourceSession[] }>('GET', '/sessions');
    cachedSessions = sessions;
    return sessions;
  };

  return {
    kind: 'wezterm',
    supportsSessionRename: true,

    warmMetadata: async () => {
      await mutationChain.catch(() => undefined);
      await refreshSessions();
    },

    listSessions: () => cachedSessions.map((s) => ({ ...s })),

    createSession: (input) => {
      const requested = (input?.sessionName || '').trim();
      const sessionName = requested || `win-${localSeq++}`;
      const existing = cachedSessions.find((s) => s.sessionName === sessionName);
      if (existing) {
        return { ...existing };
      }
      const placeholder: TerminalSourceSession = {
        sessionName,
        paneId: `pending:${sessionName}`,
        workspace: 'windows-mirror',
        title: sessionName,
        cwd: (input?.cwd || '').trim() || homedir(),
        cols: defaultCols,
        rows: defaultRows,
      };
      cachedSessions = [...cachedSessions, placeholder];
      void enqueueSessionOp(sessionName, async () => {
        const { session } = await callAppServer<{ session: TerminalSourceSession }>('POST', '/sessions', {
          sessionName,
          cwd: input?.cwd,
          command: input?.command,
        });
        cachedSessions = cachedSessions.map((s) => (s.sessionName === sessionName ? session : s));
      });
      return placeholder;
    },

    readSnapshot: async (sessionName) => {
      await mutationChain.catch(() => undefined);
      const { snapshot } = await callAppServer<{ snapshot: TerminalSourceMirrorSnapshot }>(
        'GET',
        `/sessions/${encodeURIComponent(sessionName)}/snapshot`,
      );
      return snapshot;
    },

    writeInput: (sessionName, input) => {
      const text = Buffer.isBuffer(input) ? input.toString('utf8') : input;
      void enqueueSessionOp(sessionName, () =>
        callAppServer('POST', `/sessions/${encodeURIComponent(sessionName)}/input`, { input: text }),
      ).catch(() => undefined);
    },

    resizeSession: (sessionName, geometry) => {
      cachedSessions = cachedSessions.map((s) =>
        s.sessionName === sessionName ? { ...s, cols: geometry.cols, rows: geometry.rows } : s,
      );
      void enqueueSessionOp(sessionName, () =>
        callAppServer('POST', `/sessions/${encodeURIComponent(sessionName)}/resize`, geometry),
      ).catch(() => undefined);
    },

    renameSession: (currentName, nextName) => {
      const clean = nextName.trim();
      if (!clean) {
        throw new Error('Next session name must be non-empty');
      }
      cachedSessions = cachedSessions.map((s) =>
        s.sessionName === currentName ? { ...s, sessionName: clean, title: clean } : s,
      );
      void enqueueSessionOp(currentName, () =>
        callAppServer('POST', `/sessions/${encodeURIComponent(currentName)}/rename`, { nextName: clean }),
      ).catch(() => undefined);
      return clean;
    },

    closeSession: (sessionName) => {
      cachedSessions = cachedSessions.filter((s) => s.sessionName !== sessionName);
      void enqueueSessionOp(sessionName, () =>
        callAppServer('DELETE', `/sessions/${encodeURIComponent(sessionName)}`),
      ).catch(() => undefined);
    },

    readCurrentPath: (sessionName) => {
      return cachedSessions.find((s) => s.sessionName === sessionName)?.cwd || homedir();
    },

    readSessionIdentity: (sessionName): TerminalSessionIdentity => {
      const found = cachedSessions.find((s) => s.sessionName === sessionName);
      return {
        backend: 'tmux',
        sessionName,
        stableId: found?.stableId || `win-mirror:${sessionName}`,
      };
    },
  };
}
