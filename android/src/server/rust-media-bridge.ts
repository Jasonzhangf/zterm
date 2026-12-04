import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const RUST_MEDIA_MESSAGE_TYPES = new Set([
  'remote-window-stream-start-v2-request',
  'remote-window-stream-answer-v2',
  'remote-window-stream-ice-candidate',
  'remote-window-stream-quality-request',
  'remote-window-stream-update-focus',
  'remote-window-stream-switch-target',
  'remote-window-stream-stop-request',
  'remote-window-close-request',
  'remote-window-input',
  'remote-clipboard-set',
  'remote-clipboard-get',
  'remote-clipboard-paste',
  'virtual-mic-start',
  'virtual-mic-audio',
  'virtual-mic-stop',
  'virtual-mic-ptt-down',
  'virtual-mic-ptt-up',
  'remote-audio-start',
  'remote-audio-stop',
]);

const IPC_TOKEN = process.env.ZTERM_MEDIA_IPC_TOKEN || randomBytes(32).toString('hex');

interface RustMediaSession {
  ws: WebSocket;
  ready: boolean;
  pending: string[];
  onReply?: (msg: Record<string, unknown>) => void;
  retryCount: number;
  closedByHost: boolean;
}

const sessions = new Map<string, RustMediaSession>();
let managedChild: ChildProcess | null = null;
let exitHookRegistered = false;
let consecutiveCrashCount = 0;
let nextSpawnAllowedAt = 0;

function resolveRustMediaBinPath(): string {
  const name = process.platform === 'win32' ? 'zterm-media-rs.exe' : 'zterm-media-rs';
  return process.env.ZTERM_MEDIA_RS_BIN || join(homedir(), '.zterm', 'bin', name);
}

function ensureRustMediaChildProcess(port: number): void {
  if (managedChild && managedChild.exitCode === null && !managedChild.killed) {
    return;
  }
  if (Date.now() < nextSpawnAllowedAt) {
    return;
  }
  const binPath = resolveRustMediaBinPath();
  if (!existsSync(binPath)) {
    return;
  }
  const spawnStartedAt = Date.now();
  const child = spawn(binPath, [], {
    env: { ...process.env, ZTERM_MEDIA_RS_PORT: String(port), ZTERM_MEDIA_IPC_TOKEN: IPC_TOKEN },
    stdio: ['ignore', 'pipe', 'pipe'],
  }) as unknown as ChildProcess;
  managedChild = child;
  child.stdout?.on('data', (d) => process.stdout.write(`[zterm-media-rs] ${d.toString()}`));
  child.stderr?.on('data', (d) => process.stderr.write(`[zterm-media-rs] ${d.toString()}`));
  (child as unknown as NodeJS.EventEmitter).on('exit', (code: number | null, signal: string | null) => {
    if (managedChild === child) {
      managedChild = null;
    }
    const uptimeMs = Date.now() - spawnStartedAt;
    if (uptimeMs >= 5000) {
      consecutiveCrashCount = 0;
      nextSpawnAllowedAt = 0;
    } else if (code !== 0 || signal !== null) {
      consecutiveCrashCount += 1;
      const backoffMs = Math.min(30_000, 1000 * 2 ** Math.min(consecutiveCrashCount - 1, 5));
      nextSpawnAllowedAt = Date.now() + backoffMs;
      console.error(`[zterm-media-rs] exited early (code=${code}, signal=${signal}); backing off ${backoffMs}ms`);
    }
  });
  if (!exitHookRegistered) {
    exitHookRegistered = true;
    const cleanup = () => {
      if (managedChild && managedChild.exitCode === null) {
        try { managedChild.kill('SIGTERM'); } catch { /* ignore */ }
      }
    };
    process.once('exit', cleanup);
    process.once('SIGTERM', cleanup);
    process.once('SIGINT', cleanup);
  }
}

if ((process.platform === 'darwin' || process.platform === 'linux' || process.platform === 'win32') && process.env.ZTERM_RUST_MEDIA_BRIDGE !== '0' && process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
  ensureRustMediaChildProcess(Number(process.env.ZTERM_MEDIA_RS_PORT || 3334));
}

export interface RustMediaActiveStreamStatus {
  streamId: string;
  targetId: string;
  targetTitle: string;
  targetPid: number;
  targetWindowId: number;
  tier: 'low' | 'mid' | 'high' | string;
  relayOnly: boolean;
  bitrateBps: number;
  fps: number;
  width: number;
  height: number;
}

export interface RustMediaStatusSnapshot {
  ok: boolean;
  activeEncoders: number;
  activeStreamsCount: number;
  totalOutboundMbps: number;
  maxUplinkMbps: number;
  activeStreams: RustMediaActiveStreamStatus[];
}

const RUST_MEDIA_STATUS_CACHE_TTL_MS = 2000;
let cachedMediaStatus: { value: RustMediaStatusSnapshot | null; fetchedAt: number } = {
  value: null,
  fetchedAt: 0,
};

export async function fetchRustMediaStatus(): Promise<RustMediaStatusSnapshot | null> {
  if (
    process.env.ZTERM_RUST_MEDIA_BRIDGE === '0'
    || ((process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)) && process.env.ZTERM_RUST_MEDIA_BRIDGE !== '1')
  ) {
    return null;
  }
  const now = Date.now();
  if (now - cachedMediaStatus.fetchedAt < RUST_MEDIA_STATUS_CACHE_TTL_MS) {
    return cachedMediaStatus.value;
  }
  const port = Number(process.env.ZTERM_MEDIA_RS_PORT || 3334);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 800);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`, {
      signal: controller.signal,
    });
    if (!res.ok) {
      cachedMediaStatus = { value: null, fetchedAt: Date.now() };
      return null;
    }
    const data = (await res.json()) as Partial<RustMediaStatusSnapshot>;
    const snapshot: RustMediaStatusSnapshot = {
      ok: Boolean(data.ok),
      activeEncoders: Number(data.activeEncoders ?? 0),
      activeStreamsCount: Number(data.activeStreamsCount ?? 0),
      totalOutboundMbps: Number(data.totalOutboundMbps ?? 0),
      maxUplinkMbps: Number(data.maxUplinkMbps ?? 24),
      activeStreams: Array.isArray(data.activeStreams) ? data.activeStreams : [],
    };
    cachedMediaStatus = { value: snapshot, fetchedAt: Date.now() };
    return snapshot;
  } catch {
    cachedMediaStatus = { value: null, fetchedAt: Date.now() };
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function isRustMediaBridgeEligibleMessage(type: string): boolean {
  return RUST_MEDIA_MESSAGE_TYPES.has(type);
}

export function tryForwardToRustMediaService(
  transportId: string,
  message: unknown,
  onReply?: (msg: Record<string, unknown>) => void,
): boolean {
  if (
    (process.platform !== 'darwin' && process.platform !== 'linux' && process.platform !== 'win32')
    || process.env.ZTERM_RUST_MEDIA_BRIDGE === '0'
    || ((process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)) && process.env.ZTERM_RUST_MEDIA_BRIDGE !== '1')
  ) {
    return false;
  }
  const typed = message as { type?: string };
  if (!typed?.type || !RUST_MEDIA_MESSAGE_TYPES.has(typed.type)) {
    return false;
  }
  const binPath = resolveRustMediaBinPath();
  if (!existsSync(binPath)) {
    return false;
  }

  const port = Number(process.env.ZTERM_MEDIA_RS_PORT || 3334);

  const connectSession = (existing?: RustMediaSession): RustMediaSession => {
    ensureRustMediaChildProcess(port);
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(IPC_TOKEN)}`);
    const session: RustMediaSession = existing ?? {
      ws,
      ready: false,
      pending: [],
      onReply,
      retryCount: 0,
      closedByHost: false,
    };
    session.ws = ws;
    session.ready = false;
    if (typeof onReply === 'function') {
      session.onReply = onReply;
    }
    sessions.set(transportId, session);

    ws.on('open', () => {
      const current = sessions.get(transportId);
      if (!current || current.ws !== ws) return;
      current.ready = true;
      current.retryCount = 0;
      for (const raw of current.pending) {
        ws.send(raw);
      }
      current.pending.length = 0;
    });

    ws.on('message', (data) => {
      const current = sessions.get(transportId);
      if (!current || current.ws !== ws) return;
      try {
        const parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        current.onReply?.(parsed);
      } catch {
        // ignore malformed JSON
      }
    });

    ws.on('error', () => {
      const current = sessions.get(transportId);
      if (!current || current.ws !== ws) return;
      if (!current.ready && !current.closedByHost && current.retryCount < 8) {
        current.retryCount += 1;
        setTimeout(() => {
          const latest = sessions.get(transportId);
          if (latest === current && !latest.closedByHost) {
            connectSession(latest);
          }
        }, 120);
        return;
      }
      sessions.delete(transportId);
    });

    ws.on('close', () => {
      const current = sessions.get(transportId);
      if (current?.ws === ws && (current.ready || current.closedByHost || current.retryCount >= 8)) {
        sessions.delete(transportId);
      }
    });

    return session;
  };

  let session = sessions.get(transportId);
  if (!session || session.ws.readyState === WebSocket.CLOSING || session.ws.readyState === WebSocket.CLOSED) {
    session = connectSession(session && !session.ready && !session.closedByHost ? session : undefined);
  } else if (typeof onReply === 'function') {
    session.onReply = onReply;
  }

  const encoded = JSON.stringify(message);
  if (session.ready && session.ws.readyState === WebSocket.OPEN) {
    session.ws.send(encoded);
  } else {
    session.pending.push(encoded);
  }
  return true;
}

export function closeRustMediaBridgeSession(transportId: string): void {
  const session = sessions.get(transportId);
  if (!session) return;
  session.closedByHost = true;
  sessions.delete(transportId);
  try {
    session.ws.close();
  } catch {
    // ignore
  }
}

export function sendRustMediaClipboardAndPaste(
  transportId: string,
  options: {
    imagePngBase64?: string;
    text?: string;
    pasteShortcut?: 'cmd+v' | 'ctrl+v';
    streamId?: string;
    targetId?: string;
  },
): boolean {
  const key = transportId || 'daemon-internal-paste';
  return tryForwardToRustMediaService(
    key,
    {
      type: 'remote-clipboard-paste',
      payload: {
        ...(options.imagePngBase64 ? { imagePngBase64: options.imagePngBase64 } : {}),
        ...(typeof options.text === 'string' && options.text.length > 0 ? { text: options.text } : {}),
        ...(options.pasteShortcut ? { pasteShortcut: options.pasteShortcut } : {}),
        ...(options.streamId ? { streamId: options.streamId } : {}),
        ...(options.targetId ? { targetId: options.targetId } : {}),
      },
    },
  );
}
