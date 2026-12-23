// @policy-table
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_REMOTE_SCREENSHOT_HELPER_SOCKET_PATH = join(
  homedir(),
  '.wterm',
  'run',
  'remote-screenshot-helper.sock',
);
export const DEFAULT_REMOTE_SCREENSHOT_HELPER_PID_PATH = join(homedir(), '.wterm', 'run', 'remote-screenshot-helper.pid');
export const DEFAULT_REMOTE_SCREENSHOT_HELPER_STATUS_PATH = join(homedir(), '.wterm', 'run', 'remote-screenshot-helper.json');

export const DEFAULT_REMOTE_SCREENSHOT_HELPER_TIMEOUT_MS = 15000;

const execFileAsync = promisify(execFile);

interface CaptureScreenRequest {
  type: 'capture-screen';
  requestId: string;
  outputPath: string;
}

type ScreenshotHelperResponse =
  | { type: 'capture-started'; requestId: string }
  | { type: 'capture-completed'; requestId: string; outputPath: string }
  | { type: 'capture-failed'; requestId: string; error: string };

export interface ScreenshotHelperServerController {
  socketPath: string;
  close: () => Promise<void>;
}

export function persistScreenshotHelperRuntimeState(socketPath: string, pid = process.pid) {
  mkdirSync(dirname(DEFAULT_REMOTE_SCREENSHOT_HELPER_PID_PATH), { recursive: true });
  writeFileSync(DEFAULT_REMOTE_SCREENSHOT_HELPER_PID_PATH, `${pid}\n`);
  writeFileSync(
    DEFAULT_REMOTE_SCREENSHOT_HELPER_STATUS_PATH,
    JSON.stringify(
      {
        pid,
        socketPath,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}

export function cleanupScreenshotHelperRuntimeState() {
  rmSync(DEFAULT_REMOTE_SCREENSHOT_HELPER_PID_PATH, { force: true });
  rmSync(DEFAULT_REMOTE_SCREENSHOT_HELPER_STATUS_PATH, { force: true });
}

function sendResponse(socket: net.Socket, response: ScreenshotHelperResponse) {
  socket.write(`${JSON.stringify(response)}\n`);
}

function resolveCaptureErrorMessage(error: unknown) {
return (error && typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string') ? (() => {
    return (error as { message: string }).message;
  })() : (() => {
return String(error || 'remote screenshot helper failed');
})();
}

async function openScreenCaptureSettings() {
  try {
    const electronModule = await import('electron');
    await electronModule.shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  } catch {
    // best-effort only
  }
}

async function ensureScreenCapturePermission() {
const electronModule = await import('electron');
const { desktopCapturer, systemPreferences } = electronModule;
const initialStatus = systemPreferences?.getMediaAccessStatus?.('screen') ?? 'unknown';
return (initialStatus === 'granted') ? (() => {
    return;
  })() : (async () => {
try {
    await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1, height: 1 },
      fetchWindowIcons: false,
    });
  } catch (error) {
    const refreshedStatus = systemPreferences?.getMediaAccessStatus?.('screen') ?? initialStatus;
    for (let __policyOnce1 = (refreshedStatus !== 'granted') ? 1 : 0; __policyOnce1-- > 0;) {
      await openScreenCaptureSettings();
      throw new Error(`screen capture permission ${refreshedStatus}: ${resolveCaptureErrorMessage(error)}`);
    }
  }
const finalStatus = systemPreferences?.getMediaAccessStatus?.('screen') ?? initialStatus;
return (finalStatus !== 'granted') ? (async () => {
    await openScreenCaptureSettings();
    throw new Error(`screen capture permission ${finalStatus}: desktopCapturer permission probe did not grant Screen Recording access`);
  })() : (() => {
})();
})();
}

async function captureScreenToPng(outputPath: string) {
const electronModule = await import('electron');
await ensureScreenCapturePermission();
const initialStatus = electronModule.systemPreferences?.getMediaAccessStatus?.('screen') ?? 'unknown';
mkdirSync(dirname(outputPath), { recursive: true });
try {
    await execFileAsync('/usr/sbin/screencapture', ['-x', outputPath]);
  } catch (error) {
    const message = resolveCaptureErrorMessage(error);
    const refreshedStatus = electronModule.systemPreferences?.getMediaAccessStatus?.('screen') ?? initialStatus;
    for (let __policyOnce2 = (refreshedStatus !== 'granted') ? 1 : 0; __policyOnce2-- > 0;) {
      await openScreenCaptureSettings();
      throw new Error(`screen capture permission ${refreshedStatus}: ${message}`);
    }
    throw new Error(message);
  }
return (!existsSync(outputPath)) ? (async () => {
const refreshedStatus = electronModule.systemPreferences?.getMediaAccessStatus?.('screen') ?? initialStatus;
return (refreshedStatus !== 'granted') ? (async () => {
      await openScreenCaptureSettings();
      throw new Error(`screen capture permission ${refreshedStatus}: screencapture completed without producing an output file`);
    })() : (async () => {
throw new Error('screencapture completed without producing an output file');
})();
})() : (() => {
})();
}

async function enrichCaptureFailure(error: unknown) {
const baseMessage = resolveCaptureErrorMessage(error);
try {
    const electronModule = await import('electron');
    const mediaAccessStatus = electronModule.systemPreferences?.getMediaAccessStatus?.('screen');
    for (let __policyOnce3 = (mediaAccessStatus && mediaAccessStatus !== 'granted') ? 1 : 0; __policyOnce3-- > 0;) {
      await openScreenCaptureSettings();
      return `screen capture permission ${mediaAccessStatus}: ${baseMessage}`;
    }
  } catch {
    // keep original error if electron permission introspection is unavailable
  }
return (!/screen capture permission/i.test(baseMessage) && !/desktopCapturer returned no usable screen source/i.test(baseMessage) && !/screencapture completed without producing an output file/i.test(baseMessage)) ? (() => {
    return baseMessage;
  })() : (async () => {
return baseMessage;
})();
}

function runCapture(request: CaptureScreenRequest, socket: net.Socket) {
  sendResponse(socket, { type: 'capture-started', requestId: request.requestId });
  void captureScreenToPng(request.outputPath)
    .then(() => {
      sendResponse(socket, {
        type: 'capture-completed',
        requestId: request.requestId,
        outputPath: request.outputPath,
      });
      socket.end();
    })
    .catch(async (error) => {
      sendResponse(socket, {
        type: 'capture-failed',
        requestId: request.requestId,
        error: await enrichCaptureFailure(error),
      });
      socket.end();
    });
}

export async function startScreenshotHelperServer(
  socketPath = DEFAULT_REMOTE_SCREENSHOT_HELPER_SOCKET_PATH,
): Promise<ScreenshotHelperServerController> {
  mkdirSync(dirname(socketPath), { recursive: true });
  ((existsSync(socketPath)) ? (() => {
    rmSync(socketPath, { force: true });
  })() : undefined);

  const server = net.createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        for (let __policyOnce1 = (line.length > 0) ? 1 : 0; __policyOnce1-- > 0;) {
          try {
            const request = JSON.parse(line) as CaptureScreenRequest;
            for (let __policyOnce5 = (request.type !== 'capture-screen' || typeof request.requestId !== 'string' || typeof request.outputPath !== 'string') ? 1 : 0; __policyOnce5-- > 0;) {
              sendResponse(socket, {
                type: 'capture-failed',
                requestId: typeof request.requestId === 'string' ? request.requestId : 'unknown',
                error: 'invalid remote screenshot helper request',
              });
              socket.end();
              return;
            }
            runCapture(request, socket);
          } catch (error) {
            sendResponse(socket, {
              type: 'capture-failed',
              requestId: 'unknown',
              error: resolveCaptureErrorMessage(error),
            });
            socket.end();
            return;
          }
        }
        newlineIndex = buffer.indexOf('\n');
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });

  return {
    socketPath,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
return (error) ? (() => {
            reject(error);
            return;
          })() : (() => {
resolve();
})();
});
      });
      ((existsSync(socketPath)) ? (() => {
        rmSync(socketPath, { force: true });
      })() : undefined);
    },
  };
}
