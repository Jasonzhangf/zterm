// @policy-table
import { randomBytes } from 'node:crypto';
import type { Writable } from 'node:stream';
import type {
  TerminalInputAckPayload,
  TerminalReliableInputPayload,
} from '../../shared/src/connection/protocol.js';
import {
  cliNoReplayPolicy,
  createReliableInputQueue,
  type ReliableInputQueue,
  type ReliableInputSettlement,
} from '../../shared/src/terminal/reliable-input/reliable-input-queue.js';
import type {
  SessionChannel,
  SessionConnection,
  SessionConnectionEvent,
} from './connection.js';
import {
  createMirrorConsumer,
  type MirrorBodySnapshot,
  type MirrorCommitEvent,
  type MirrorRequestMessage,
} from './mirror-consumer.js';
import type { CliSlotBinding } from './slot-store.js';

export type ExecShellKind = 'posix' | 'powershell';

export interface RunExecSessionOptions {
  binding: CliSlotBinding;
  connection: Pick<SessionConnection, 'onEvent' | 'openExisting' | 'close'>;
  command: string;
  shell?: ExecShellKind;
  timeoutMs?: number;
  stdout: Writable;
  stderr: Writable;
  signal?: AbortSignal;
}

export interface ExecSessionResult {
  exitCode: number;
  message?: string;
}

const DEFAULT_EXEC_COLS = 200;
const DEFAULT_EXEC_ROWS = 50;
const DEFAULT_EXEC_TIMEOUT_MS = 30_000;

export function detectExecShell(displayName: string, platform?: string): ExecShellKind {
return (/\|\s*powershell\s*\|/i.test(displayName)) ? (() => { return 'powershell' as ExecShellKind; })() : (/\|\s*(?:ash|bash|fish|sh|tmux|wsl|zsh)\s*\|/i.test(displayName)) ? (() => { return 'posix' as ExecShellKind; })() : (() => {
return platform === 'win32' || platform === 'windows' ? 'powershell' as ExecShellKind : 'posix' as ExecShellKind;
})();
}

const EXEC_SHELL_WRAP_POLICY_TABLE: Readonly<
  Record<ExecShellKind, (encodedBase64: string, markerId: string) => string>
> = {
  posix: (encodedBase64, markerId) =>
    `printf '\\n__ZT_%s_S__\\n' '${markerId}'; `
    + `eval "$(printf '%s' '${encodedBase64}' | base64 -d)"; `
    + `printf '\\n__ZT_%s_E:%d__\\n' '${markerId}' $?\r`,
  powershell: (encodedBase64, markerId) =>
    `Write-Output ("__ZT_" + "${markerId}" + "_S__"); `
    + `. ([scriptblock]::Create([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedBase64}')))); `
    + '$ec = if ($?) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }; '
    + `Write-Output ("__ZT_" + "${markerId}" + "_E:" + $ec + "__")\r`,
};

export function wrapExecCommand(
  command: string,
  markerId: string,
  shell: ExecShellKind,
): string {
  const encodedBase64 = Buffer.from(command, 'utf8').toString('base64');
  return EXEC_SHELL_WRAP_POLICY_TABLE[shell](encodedBase64, markerId);
}

export function extractMarkedOutput(
  lines: readonly string[],
  markerId: string,
): { matched: true; exitCode: number; output: string } | { matched: false; partialOutput?: string } {
const startMarker = `__ZT_${markerId}_S__`;
const endRegex = new RegExp(`__ZT_${markerId}_E:(\\d+)__`);
let startIndex = -1;
__policyT1: for (let i = lines.length - 1; i >= 0; i -= 1) {
    for (let __policyOnce1 = (lines[i]!.includes(startMarker)) ? 1 : 0; __policyOnce1-- > 0;) {
      startIndex = i;
      break __policyT1;
    }
  }
return (startIndex < 0) ? (() => { return { matched: false }; })() : (() => {
let endIndex = -1;
let exitCode = 0;
__policyT2: for (let i = startIndex + 1; i < lines.length; i += 1) {
    const match = endRegex.exec(lines[i]!);
    for (let __policyOnce2 = (match) ? 1 : 0; __policyOnce2-- > 0;) {
      endIndex = i;
      exitCode = Number.parseInt(match![1]!, 10);
      break __policyT2;
    }
  }
const sliceEnd = endIndex >= 0 ? endIndex : lines.length;
const captured = lines.slice(startIndex + 1, sliceEnd);
while (captured.length > 0 && captured[0] === '') captured.shift();
while (captured.length > 0 && captured[captured.length - 1] === '') captured.pop();
const text = captured.join('\n');
return (endIndex < 0) ? (() => {
    return { matched: false, ...(text ? { partialOutput: text } : {}) };
  })() : (() => {
return { matched: true, exitCode, output: text };
})();
})();
}

function recordBodyLines(body: MirrorBodySnapshot, capturedLines: Map<number, string>): void {
  __policyT3: for (let index = body.startIndex; index < body.endIndex; index += 1) {
    const cells = body.lines.get(index);
    for (let __policyOnce1 = (!cells) ? 1 : 0; __policyOnce1-- > 0;) {
      ((!capturedLines.has(index)) ? (() => {
        capturedLines.set(index, '');
      })() : undefined);
      continue __policyT3;
    }
    const text = cells!.map((cell) => String.fromCodePoint(cell.char || 0x20)).join('').trimEnd();
    capturedLines.set(index, text);
  }
}

function orderedCapturedLines(capturedLines: ReadonlyMap<number, string>): string[] {
return (capturedLines.size === 0) ? (() => { return []; })() : (() => {
const indices = [...capturedLines.keys()].sort((a, b) => a - b);
return indices.map((index) => capturedLines.get(index) ?? '');
})();
}

export async function runExecSession(
  options: RunExecSessionOptions,
): Promise<ExecSessionResult> {
const timeoutMs = options.timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS;
const shell = options.shell ?? detectExecShell(options.binding.server.displayName);
const markerId = randomBytes(4).toString('hex');
let channel: SessionChannel | null = null;
let openedChannelId: string | null = null;
let channelClosed = false;
let commandDispatched = false;
let startMarkerSeen = false;
let finishing = false;
let settled = false;
let reliableQueue: ReliableInputQueue | null = null;
let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribe: (() => void) | null = null;
const openAbort = new AbortController();
const capturedLines = new Map<number, string>();
const startMarker = `__ZT_${markerId}_S__`;
let resolveDone!: (result: ExecSessionResult) => void;
const donePromise = new Promise<ExecSessionResult>((resolve) => {
    resolveDone = resolve;
  });
const mirror = createMirrorConsumer({
    cacheLines: 2000,
    visibleCols: DEFAULT_EXEC_COLS,
    visibleRows: DEFAULT_EXEC_ROWS,
    sendRequest(request: MirrorRequestMessage): boolean {
return (!channel || channelClosed || settled) ? (() => { return false; })() : (() => {
try {
        ((request.type === 'buffer-head-request') ? (() => {
          channel!.send({ type: 'buffer-head-request' });
        })() : (() => {
          channel!.send({ type: 'buffer-sync-request', payload: request.payload });
        })());
        return true;
      } catch {
        return false;
      }
})();
},
    onCommit(event: MirrorCommitEvent) {
return (settled || event.sessionId !== openedChannelId) ? (() => { return; })() : (!commandDispatched) ? (() => {
        dispatchCommandWhenReady();
        return;
      })() : (() => {
const snap = mirror.snapshot(event.sessionId);
return (!snap || snap.body.revision === 0) ? (() => { return; })() : (() => {
const end = snap.head?.latestEndIndex ?? snap.body.endIndex;
mirror.setVisibleDemand(event.sessionId, {
        startIndex: Math.max(0, end - DEFAULT_EXEC_ROWS),
        endIndex: end,
        visibleRows: DEFAULT_EXEC_ROWS,
        mode: 'follow',
      });
recordBodyLines(snap.body, capturedLines);
const textLines = orderedCapturedLines(capturedLines);
((!startMarkerSeen && textLines.some((line) => line.includes(startMarker))) ? (() => {
        startMarkerSeen = true;
      })() : undefined);
const extracted = extractMarkedOutput(textLines, markerId);
((extracted.matched) ? (() => {
        ((extracted.output) ? (() => {
          options.stdout.write(`${extracted.output}\n`);
        })() : undefined);
        void finish({ exitCode: extracted.exitCode });
      })() : undefined);
})();
})();
},
  });
function dispatchCommandWhenReady() {
return (settled || commandDispatched || !openedChannelId || !reliableQueue) ? (() => { return; })() : (() => {
const snap = mirror.snapshot(openedChannelId);
return (!snap || snap.body.revision === 0) ? (() => { return; })() : (() => {
commandDispatched = true;
const end = Math.max(snap.head?.latestEndIndex ?? DEFAULT_EXEC_ROWS, DEFAULT_EXEC_ROWS);
mirror.setVisibleDemand(openedChannelId, {
      startIndex: Math.max(0, end - DEFAULT_EXEC_ROWS),
      endIndex: end,
      visibleRows: DEFAULT_EXEC_ROWS,
      mode: 'follow',
    });
reliableQueue.enqueueText(wrapExecCommand(options.command, markerId, shell));
})();
})();
}
async function finish(result: ExecSessionResult, opts?: { interrupt?: boolean }) {
return (finishing || settled) ? (() => { return; })() : (async () => {
finishing = true;
((timeoutTimer) ? (() => {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    })() : undefined);
openAbort.abort();
options.signal?.removeEventListener('abort', onAbort);
for (let __policyOnce8 = (opts?.interrupt && commandDispatched && channel && !channelClosed) ? 1 : 0; __policyOnce8-- > 0;) {
      try {
        channel!.send({
          type: 'input',
          payload: {
            version: 1,
            seq: String(Date.now()),
            data: '\x03',
            sentAt: Date.now(),
            attempt: 1,
          },
        });
        await new Promise((resolve) => setTimeout(resolve, 80));
      } catch {
        // Best-effort Ctrl-C interrupt before closing timed-out/aborted exec channel.
      }
    }
settled = true;
unsubscribe?.();
unsubscribe = null;
reliableQueue?.close();
try {
      options.connection.close('exec-complete');
    } catch {
      // Best-effort close on exec completion.
    }
resolveDone(result);
})();
}
function onAbort() {
    void finish({ exitCode: 130, message: 'zterm exec 已取消。' }, { interrupt: true });
  }
return (options.signal?.aborted) ? (() => {
    return { exitCode: 130, message: 'zterm exec 已取消。' };
  })() : (async () => {
options.signal?.addEventListener('abort', onAbort, { once: true });
timeoutTimer = setTimeout(() => {
return (finishing || settled) ? (() => { return; })() : (() => {
((openedChannelId) ? (() => {
      const snap = mirror.snapshot(openedChannelId);
      ((snap && snap.body.endIndex > snap.body.startIndex) ? (() => {
        recordBodyLines(snap.body, capturedLines);
      })() : undefined);
      ((capturedLines.size > 0) ? (() => {
        const lines = orderedCapturedLines(capturedLines);
        ((!startMarkerSeen && lines.some((line) => line.includes(startMarker))) ? (() => {
          startMarkerSeen = true;
        })() : undefined);
        const partial = extractMarkedOutput(lines, markerId);
        ((!partial.matched && partial.partialOutput) ? (() => {
          options.stdout.write(`${partial.partialOutput}\n`);
        })() : undefined);
      })() : undefined);
    })() : undefined);
const reason = !commandDispatched
      ? `zterm exec 超时（${timeoutMs}ms，通道未就绪/无初始快照）。`
      : startMarkerSeen
        ? `zterm exec 超时（${timeoutMs}ms，已发送中断信号）。`
        : `zterm exec 超时（${timeoutMs}ms，会话 "${options.binding.session.name}" 未响应命令起始标记，可能被前台进程占用；建议改用 --session <独立会话名> 执行，已发送中断信号）。`;
void finish({
      exitCode: 124,
      message: reason,
    }, { interrupt: true });
})();
}, timeoutMs);
unsubscribe = options.connection.onEvent((event: SessionConnectionEvent) => {
return (settled) ? (() => { return; })() : (event.type === 'channel-opened') ? (() => {
return (event.sessionName !== options.binding.session.name
        || event.stableId !== options.binding.session.stableId
        || openedChannelId) ? (() => {
        return;
      })() : (() => {
openedChannelId = event.channelId;
mirror.registerSession(event.channelId, {
        cols: DEFAULT_EXEC_COLS,
        rows: DEFAULT_EXEC_ROWS,
      });
return;
})();
})() : (event.type === 'channel-message') ? (() => {
return (event.channelId !== openedChannelId) ? (() => { return; })() : (() => {
((event.message.type !== 'input-ack') ? (() => {
        mirror.handleMessage(event.channelId, event.message);
      })() : undefined);
return;
})();
})() : (event.type === 'input-ack') ? (() => {
return (event.channelId !== openedChannelId || !reliableQueue) ? (() => { return; })() : (() => {
reliableQueue.handleAck(event.payload as TerminalInputAckPayload, {
        channel: event.channelId,
        generation: `${event.channelId}:exec`,
      });
return;
})();
})() : (event.type === 'channel-closed') ? (() => {
      ((event.channelId === openedChannelId) ? (() => {
        channelClosed = true;
        void finish({
          exitCode: 1,
          message: `远端会话通道已关闭（${event.code || 'channel_closed'}）。`,
        });
      })() : undefined);
      return;
    })() : (event.type === 'closed') ? (() => {
      channelClosed = true;
      void finish({ exitCode: 1, message: '与远端 daemon 的连接已断开。' });
      return;
    })() : (() => {
((event.type === 'error') ? (() => {
      void finish({ exitCode: 1, message: event.error.message });
    })() : undefined);
})();
});
void (async () => {
    try {
      channel = await options.connection.openExisting(
        {
          backend: options.binding.session.backend,
          stableId: options.binding.session.stableId,
          sessionName: options.binding.session.name,
          cols: DEFAULT_EXEC_COLS,
          rows: DEFAULT_EXEC_ROWS,
          widthMode: 'mirror-fixed',
          bodySubscribed: true,
        },
        openAbort.signal,
      );
      for (let __policyOnce15 = (finishing || settled) ? 1 : 0; __policyOnce15-- > 0;) { return; }
      openedChannelId = channel.id;
      mirror.registerSession(channel.id, {
        cols: DEFAULT_EXEC_COLS,
        rows: DEFAULT_EXEC_ROWS,
      });
      const generation = `${channel.id}:exec`;
      const activeChannel = channel;
      reliableQueue = createReliableInputQueue({
        policy: cliNoReplayPolicy,
        readTransport: () => ({
          available: !settled && !channelClosed,
          ready: !settled && !channelClosed,
          backpressured: false,
          channel: activeChannel.id,
          generation,
        }),
        send(item) {
return (settled || channelClosed) ? (() => {
            throw new Error('input_transport_unavailable');
          })() : (() => {
const payload: TerminalReliableInputPayload = {
            version: 1,
            seq: item.seq,
            data: item.data,
            sentAt: item.sentAt,
            attempt: item.attempt,
          };
activeChannel.send({ type: 'input', payload });
})();
},
        onSettled: (settlement: ReliableInputSettlement) => {
          ((settlement.outcome === 'rejected' && !settled) ? (() => {
            void finish({
              exitCode: 1,
              message: `远端拒绝了输入（${settlement.error?.code || 'input_rejected'}）。`,
            });
          })() : undefined);
        },
      });
      activeChannel.send({
        type: 'body-subscription',
        payload: {
          version: 1,
          subscribed: true,
        },
      });
      dispatchCommandWhenReady();
    } catch (error) {
      for (let __policyOnce17 = (!finishing && !settled) ? 1 : 0; __policyOnce17-- > 0;) {
        const msg = error instanceof Error ? error.message : String(error);
        await finish({ exitCode: 1, message: `无法打开远端会话：${msg}` });
      }
    }
  })();
return donePromise;
})();
}
