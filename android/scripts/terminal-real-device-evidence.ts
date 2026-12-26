#!/usr/bin/env tsx
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { WebSocket } from 'ws';
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT_DIR = resolve(__dirname, '..');
const APP_ID = 'com.zterm.android';
const ACTIVITY = 'com.zterm.android/.MainActivity';
const DEFAULT_APK_PATHS = [
  resolve(ROOT_DIR, 'update-dist', 'zterm-latest-debug.apk'),
  resolve(ROOT_DIR, 'native/android/app/build/outputs/apk/debug/app-debug.apk'),
];
const WEBVIEW_DEVTOOLS_FORWARD_PORT = 19222;
const WEBVIEW_CDP_RETRY_COUNT = 8;
const WEBVIEW_CDP_RETRY_DELAY_MS = 300;

type Command = 'build' | 'skip-build';

interface CliOptions {
  buildMode: Command;
  serial?: string;
  apkPath?: string;
  host?: string;
  port?: number;
  token?: string;
}

function run(command: string, args: string[], cwd = ROOT_DIR, encoding: BufferEncoding | 'buffer' = 'utf8') {
  return execFileSync(command, args, {
    cwd,
    encoding: encoding === 'buffer' ? undefined : encoding,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runText(command: string, args: string[], cwd?: string) {
  return String(run(command, args, cwd, 'utf8')).trim();
}

function fail(message: string): never {
  throw new Error(message);
}

function parseCli(argv: string[]): CliOptions {
  const options: CliOptions = {
    buildMode: 'skip-build',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === '--build') {
      options.buildMode = 'build';
      continue;
    }
    if (value === '--serial') {
      options.serial = argv[index + 1]?.trim() || undefined;
      index += 1;
      continue;
    }
    if (value === '--apk') {
      options.apkPath = argv[index + 1]?.trim() || undefined;
      index += 1;
      continue;
    }
    if (value === '--host') {
      options.host = argv[index + 1]?.trim() || undefined;
      index += 1;
      continue;
    }
    if (value === '--port') {
      const port = Number.parseInt(argv[index + 1]?.trim() || '', 10);
      options.port = Number.isFinite(port) && port > 0 ? port : undefined;
      index += 1;
      continue;
    }
    if (value === '--token') {
      options.token = argv[index + 1]?.trim() || undefined;
      index += 1;
    }
  }
  return options;
}

function resolveApkPath(cliApkPath?: string) {
  const candidates = cliApkPath ? [resolve(ROOT_DIR, cliApkPath)] : DEFAULT_APK_PATHS;
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  fail(`apk not found; tried: ${candidates.join(', ')}`);
}

function listAuthorizedDevices() {
  const output = runText('adb', ['devices', '-l']);
  return output
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial, state] = line.split(/\s+/, 3);
      return { serial, state: state || '', raw: line };
    })
    .filter((entry) => entry.state === 'device');
}

function resolveSerial(requestedSerial?: string) {
  const devices = listAuthorizedDevices();
  if (devices.length === 0) {
    fail(`adb device not found\n${runText('adb', ['devices', '-l'])}`);
  }
  if (requestedSerial) {
    const matched = devices.find((device) => device.serial === requestedSerial);
    if (!matched) {
      fail(`requested device not found: ${requestedSerial}\n${devices.map((device) => device.raw).join('\n')}`);
    }
    return matched.serial;
  }
  if (devices.length > 1) {
    fail(`multiple adb devices found; pass --serial\n${devices.map((device) => device.raw).join('\n')}`);
  }
  return devices[0].serial;
}

function adb(serial: string, args: string[], encoding: BufferEncoding | 'buffer' = 'utf8') {
  return run('adb', ['-s', serial, ...args], ROOT_DIR, encoding);
}

function adbText(serial: string, args: string[]) {
  return String(adb(serial, args, 'utf8')).trim();
}

function sleep(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function resolveDaemonAuthToken() {
  const fromEnvironment = process.env.ZTERM_DAEMON_AUTH_TOKEN?.trim();
  if (fromEnvironment) {
    return fromEnvironment;
  }
  try {
    const config = JSON.parse(readFileSync(resolve(homedir(), '.zterm/config.json'), 'utf8')) as {
      mobile?: { daemon?: { authToken?: unknown } };
    };
    const fromConfig = config.mobile?.daemon?.authToken;
    return typeof fromConfig === 'string' ? fromConfig.trim() : '';
  } catch {
    return '';
  }
}

function resolveDaemonDeviceHost() {
  const fromEnvironment = process.env.ZTERM_DAEMON_DEVICE_HOST?.trim();
  if (fromEnvironment) {
    return fromEnvironment;
  }
  try {
    const tailscaleHosts = runText('tailscale', ['ip', '-4'])
      .split(/\r?\n/u)
      .map((value) => value.trim())
      .filter(Boolean);
    if (tailscaleHosts.length === 1) {
      return tailscaleHosts[0]!;
    }
  } catch {
    // Report the missing device-reachable host below.
  }
  fail('live-gate fixture could not resolve one device-reachable daemon host from ZTERM_DAEMON_DEVICE_HOST or tailscale ip -4');
}

function timestamp() {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function ensureInteractiveDevice(serial: string) {
  adbText(serial, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
  adbText(serial, ['shell', 'wm', 'dismiss-keyguard']);
  adbText(serial, ['shell', 'cmd', 'statusbar', 'collapse']);
  adbText(serial, ['shell', 'input', 'keyevent', '82']);
  adbText(serial, ['shell', 'cmd', 'statusbar', 'collapse']);
  adbText(serial, ['shell', 'input', 'swipe', '600', '2200', '600', '800']);
  adbText(serial, ['shell', 'cmd', 'statusbar', 'collapse']);
  sleep(1000);
}

function captureWindowDump(serial: string) {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      return adbText(serial, ['shell', 'dumpsys', 'window', 'windows']);
    } catch (error) {
      lastError = error;
      sleep(500);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function waitForForeground(serial: string, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let lastDump = '';
  let lastWindowDump = '';
  while (Date.now() <= deadline) {
    adbText(serial, ['shell', 'cmd', 'statusbar', 'collapse']);
    lastDump = adbText(serial, ['shell', 'dumpsys', 'activity', 'activities']);
    const activityResumed = (
      /ResumedActivity: .*com\.zterm\.android\/\.MainActivity/m.test(lastDump)
      || /topResumedActivity=.*com\.zterm\.android\/\.MainActivity/m.test(lastDump)
      || /mFocusedApp=.*com\.zterm\.android\/\.MainActivity/m.test(lastDump)
    );
    const activityWindowFocused = (
      /mCurrentFocus=.*com\.zterm\.android\/com\.zterm\.android\.MainActivity/m.test(lastDump)
      || /mFocusedWindow=.*com\.zterm\.android\/com\.zterm\.android\.MainActivity/m.test(lastDump)
      || /mFocusedApp=.*com\.zterm\.android\/\.MainActivity/m.test(lastDump)
    );
    const windowDump = captureWindowDump(serial);
    lastWindowDump = windowDump;
    const notificationShadeFocused = (
      /mCurrentFocus=.*NotificationShade/m.test(windowDump)
      || /mCurrentFocus=.*NotificationShade/m.test(lastDump)
      || /mFocusedWindow=.*NotificationShade/m.test(windowDump)
      || /mFocusedWindow=.*NotificationShade/m.test(lastDump)
    );
    const windowFocused = (
      activityWindowFocused
      || /mCurrentFocus=.*com\.zterm\.android\/com\.zterm\.android\.MainActivity/m.test(windowDump)
      || /mFocusedWindow=.*com\.zterm\.android\/com\.zterm\.android\.MainActivity/m.test(windowDump)
      || /mFocusedApp=.*com\.zterm\.android\/\.MainActivity/m.test(windowDump)
      || /ime(?:Layering|Input|Control)Target.*com\.zterm\.android\/com\.zterm\.android\.MainActivity/m.test(windowDump)
      || (/topApp=.*com\.zterm\.android\/\.MainActivity/m.test(windowDump) && !notificationShadeFocused)
    );
    if (activityResumed && windowFocused) {
      return `${lastDump}\n\n--- window ---\n${windowDump}`;
    }
    sleep(400);
  }
  const lockedOrSleeping = (
    /isSleeping=true/m.test(lastDump)
    || /KeyguardShowing=true/m.test(lastWindowDump)
    || /AodShowing=true/m.test(lastWindowDump)
    || /mCurrentFocus=.*NotificationShade/m.test(lastWindowDump)
  );
  if (lockedOrSleeping) {
    fail(`app not foreground within ${timeoutMs}ms: device is locked/sleeping or NotificationShade owns focus`);
  }
  fail(`app not foreground within ${timeoutMs}ms`);
}

function capturePng(serial: string) {
  return adb(serial, ['exec-out', 'screencap', '-p'], 'buffer') as Buffer;
}

function resolveWebViewDevtoolsSocket(serial: string) {
  const appPids = adbText(serial, ['shell', 'pidof', APP_ID])
    .split(/\s+/u)
    .map((value) => value.trim())
    .filter((value) => /^\d+$/u.test(value));
  if (appPids.length === 0) {
    fail(`could not find the running ${APP_ID} process`);
  }
  const unixSockets = adbText(serial, ['shell', 'cat', '/proc/net/unix']);
  for (const pid of appPids) {
    const socketName = `@webview_devtools_remote_${pid}`;
    if (unixSockets.includes(socketName)) {
      return socketName;
    }
  }
  fail(`could not find a WebView DevTools socket owned by ${APP_ID} PID(s) ${appPids.join(', ')}`);
}

async function fetchWebViewDevtoolsPages() {
  try {
    const response = await fetch(`http://127.0.0.1:${WEBVIEW_DEVTOOLS_FORWARD_PORT}/json/list`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`HTTP ${response.status}: ${body}`);
    }
    return await response.json() as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
  } catch (error) {
    throw new Error(`CDP target discovery fetch failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function evaluateWebViewExpressionOnce(serial: string, expression: string) {
  const socketName = resolveWebViewDevtoolsSocket(serial);
  if (!socketName) {
    fail('could not find the running Android WebView DevTools socket');
  }
  adbText(serial, ['forward', `tcp:${WEBVIEW_DEVTOOLS_FORWARD_PORT}`, `localabstract:${socketName.slice(1)}`]);
  const pages = await fetchWebViewDevtoolsPages();
  const page = pages.find((candidate) => candidate.type === 'page' && candidate.webSocketDebuggerUrl);
  const webSocketDebuggerUrl = page?.webSocketDebuggerUrl;
  if (!webSocketDebuggerUrl) {
    fail('running Android WebView has no debuggable page target');
  }

  return await new Promise<unknown>((resolveResult, reject) => {
    const socket = new WebSocket(webSocketDebuggerUrl);
    const requestId = 1;
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error('timed out evaluating the current Android WebView through CDP'));
    }, 5_000);
    socket.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    socket.on('message', (raw) => {
      let message: {
        id?: number;
        error?: unknown;
        result?: { result?: { value?: unknown } };
      };
      try {
        message = JSON.parse(String(raw)) as typeof message;
      } catch (error) {
        clearTimeout(timeout);
        socket.close();
        reject(new Error(`CDP returned malformed message: ${error instanceof Error ? error.message : String(error)}`));
        return;
      }
      if (message.id !== requestId) {
        return;
      }
      clearTimeout(timeout);
      if (message.error) {
        socket.close();
        reject(new Error(`CDP Runtime.evaluate failed: ${JSON.stringify(message.error)}`));
        return;
      }
      const value = message.result?.result?.value;
      if (value === undefined) {
        socket.close();
        reject(new Error('CDP Runtime.evaluate returned no value'));
        return;
      }
      socket.close();
      resolveResult(value);
    });
    socket.once('open', () => {
      socket.send(JSON.stringify({
        id: requestId,
        method: 'Runtime.evaluate',
        params: {
          expression,
          returnByValue: true,
          awaitPromise: true,
        },
      }));
    });
  });
}

async function evaluateWebViewExpression(serial: string, expression: string) {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= WEBVIEW_CDP_RETRY_COUNT; attempt += 1) {
    try {
      return await evaluateWebViewExpressionOnce(serial, expression);
    } catch (error) {
      lastError = error;
      if (attempt < WEBVIEW_CDP_RETRY_COUNT) {
        sleep(WEBVIEW_CDP_RETRY_DELAY_MS);
      }
    }
  }
  throw new Error(
    `CDP Runtime.evaluate failed after ${WEBVIEW_CDP_RETRY_COUNT} target rediscovery attempts: `
      + `${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function ensureWebViewTerminalPage(
  serial: string,
  sessionName?: string,
  bridgeHost?: string,
  bridgePort?: number,
) {
  let attemptedAction = '';
  let tuiRequested = false;
  let sessionRequested = false;
  let layoutApplied = false;
  let batchApplyRequested = false;
  const deadline = Date.now() + 45_000;
  while (Date.now() <= deadline) {
    try {
      const value = await evaluateWebViewExpression(
        serial,
        `(() => {
          const expectedHost = ${JSON.stringify(bridgeHost || '')};
          const expectedPort = ${JSON.stringify(bridgePort || 0)};
          const expectedEndpoint = expectedPort > 0 ? expectedHost + ':' + expectedPort : expectedHost;
          const targetSessionName = ${JSON.stringify(sessionName || '')};
          const dismiss = document.querySelector('[data-testid="permission-checklist-dismiss"]');
          if (dismiss instanceof HTMLButtonElement) {
            dismiss.click();
            return { terminalPage: false, action: 'dismiss-permissions' };
          }
          const activeOpenTab = (() => {
            try {
              const openTabs = JSON.parse(localStorage.getItem('zterm:open-tabs') || '[]');
              const activeSessionId = localStorage.getItem('zterm:active-session') || '';
              const layout = JSON.parse(localStorage.getItem('zterm:terminal-layout') || '{}');
              const activePane = (layout.panes || []).find((pane) => pane.id === layout.activePaneId);
              const activeTab = (activePane?.tabs || []).find((tab) => tab.id === activePane.activeTabId);
              const layoutSessionId = activeTab?.sessionId || '';
              const sessionId = activeSessionId || layoutSessionId;
              return openTabs.find((tab) => tab.sessionId === sessionId) || null;
            } catch {
              return null;
            }
          })();
          const terminal = document.querySelector('[data-testid^="terminal-view-session-"], [data-testid="terminal-quickbar-shell"]');
          if (terminal && expectedHost && expectedPort > 0 && activeOpenTab) {
            const tabHost = activeOpenTab?.bridgeHost || '';
            const tabPort = Number(activeOpenTab?.bridgePort);
            if (tabHost !== expectedHost || tabPort !== expectedPort) {
              const back = Array.from(document.querySelectorAll('button')).find((candidate) => (
                candidate.getAttribute('data-testid') === 'terminal-portrait-back-button'
              ));
              if (back instanceof HTMLButtonElement) {
                back.click();
                return { terminalPage: false, action: 'wrong-target-back' };
              }
              return { terminalPage: false, action: 'wrong-target' };
            }
          }
          if (terminal) {
            return { terminalPage: true, action: 'terminal' };
          }
          const buttons = Array.from(document.querySelectorAll('button'));
          const resumeButton = buttons.find((candidate) => (
            candidate.getAttribute('aria-label')?.startsWith('Resume ')
            || candidate.getAttribute('aria-label')?.startsWith('恢复 ')
          ));
          if (resumeButton instanceof HTMLButtonElement) {
            resumeButton.click();
            return { terminalPage: false, action: 'resume', button: resumeButton.getAttribute('aria-label') || '' };
          }
          const savedConnection = expectedEndpoint
            ? buttons.find((candidate) => (
              candidate.getAttribute('data-testid') === 'saved-connection-open'
              && (candidate.textContent || '').includes(expectedEndpoint)
            ))
            : undefined;
          if (savedConnection instanceof HTMLButtonElement) {
            savedConnection.click();
            return { terminalPage: false, action: 'open-saved-connection', button: savedConnection.textContent || '' };
          }
          const chooseHost = document.querySelector('[data-testid="workspace-home-choose-host"]');
          if (chooseHost instanceof HTMLButtonElement) {
            chooseHost.click();
            return { terminalPage: false, action: 'choose-host' };
          }
          if (expectedEndpoint) {
            const hostCandidate = buttons.find((candidate) => {
              const text = (candidate.textContent || '').trim();
              const testId = candidate.getAttribute('data-testid') || '';
              return text.includes(expectedEndpoint)
                && !testId.startsWith('workspace-picker')
                && !testId.startsWith('workspace-home')
                && text.length < 120;
            });
            if (hostCandidate instanceof HTMLButtonElement && hostCandidate.textContent?.includes('候选')) {
              hostCandidate.click();
              return { terminalPage: false, action: 'choose-host-candidate', button: hostCandidate.textContent || '' };
            }
          }
          const tuiAlreadyRequested = ${tuiRequested ? 'true' : 'false'};
          const sessionAlreadyRequested = ${sessionRequested ? 'true' : 'false'};
          const layoutAlreadyApplied = ${layoutApplied ? 'true' : 'false'};
          const batchApplyAlreadyRequested = ${batchApplyRequested ? 'true' : 'false'};
          if (!layoutAlreadyApplied && (document.body.innerText || '').includes('分区布局')) {
            const applyButton = buttons.find((candidate) => (candidate.textContent || '').trim() === '应用');
            if (applyButton instanceof HTMLButtonElement) {
              applyButton.click();
              return { terminalPage: false, action: 'apply-layout' };
            }
          }
          if (!tuiAlreadyRequested) {
            const tuiButton = buttons.find((candidate) => (candidate.textContent || '').trim() === 'TUI');
            if (tuiButton instanceof HTMLButtonElement) {
              tuiButton.click();
              return { terminalPage: false, action: 'open-tui-list' };
            }
          }
          if (!sessionAlreadyRequested) {
            const sessionButton = targetSessionName
              ? buttons.find((candidate) => (candidate.textContent || '').trim() === targetSessionName)
              : undefined;
            if (sessionButton instanceof HTMLButtonElement) {
              sessionButton.click();
              return { terminalPage: false, action: 'open-session', button: targetSessionName };
            }
            const newSessionButton = !targetSessionName
              ? buttons.find((candidate) => (candidate.textContent || '').trim() === '新建终端会话')
              : undefined;
            if (newSessionButton instanceof HTMLButtonElement) {
              newSessionButton.click();
              return { terminalPage: false, action: 'open-new-session' };
            }
          }
          if (sessionAlreadyRequested && !batchApplyAlreadyRequested) {
            const batchApplyButton = document.querySelector('[data-testid="workspace-picker-batch-apply"]');
            if (batchApplyButton instanceof HTMLButtonElement && !batchApplyButton.disabled) {
              batchApplyButton.click();
              return { terminalPage: false, action: 'apply-batch' };
            }
          }
          return { terminalPage: false, action: 'idle' };
        })()`,
      );
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        fail('could not inspect the current Android WebView page before terminal resume');
      }
      const state = value as Record<string, unknown>;
      if (state.terminalPage === true) {
        return;
      }
      const action = typeof state.action === 'string' ? state.action : 'idle';
      if (action !== 'idle') {
        attemptedAction = action;
      }
      if (action === 'open-tui-list') {
        tuiRequested = true;
      }
      if (action === 'open-session' || action === 'open-new-session') {
        sessionRequested = true;
      }
      if (action === 'apply-layout') {
        layoutApplied = true;
      }
      if (action === 'apply-batch') {
        batchApplyRequested = true;
      }
    } catch (error) {
      if (!attemptedAction) {
        throw error;
      }
    }
    sleep(250);
  }
  fail(`could not open the Android Terminal page for ${sessionName || 'the active session'} (lastAction=${attemptedAction || 'none'})`);
}

async function establishAuthenticatedBridgeSettings(
  serial: string,
  target?: { host: string; port: number; token: string },
) {
  const authToken = target?.token || resolveDaemonAuthToken();
  if (!authToken) {
    fail('live-gate fixture could not resolve the daemon auth token from ZTERM_DAEMON_AUTH_TOKEN or ~/.zterm/config.json');
  }
  const targetHost = target?.host || resolveDaemonDeviceHost();
  const targetPort = target?.port || 3333;
  const value = await evaluateWebViewExpression(
    serial,
    `(() => {
      const key = 'zterm:bridge-settings';
      const settings = JSON.parse(localStorage.getItem(key) || '{}');
      const authToken = ${JSON.stringify(authToken)};
      const targetHost = ${JSON.stringify(targetHost)};
      const targetPort = ${JSON.stringify(targetPort)};
      const normalizeSessionGroups = (raw) => {
        if (!Array.isArray(raw)) {
          return raw;
        }
        return raw.map((group) => {
          if (!group || typeof group !== 'object') {
            return group;
          }
          const groupHost = typeof group.bridgeHost === 'string' ? group.bridgeHost.trim() : '';
          const groupPort = Number(group.bridgePort);
          const sameDaemon = (
            groupPort === targetPort
            && (
              groupHost === targetHost
              || groupHost === '127.0.0.1'
              || groupHost === 'localhost'
            )
          );
          if (!sameDaemon) {
            return group;
          }
          return {
            ...group,
            id: \`bridge:\${targetHost}::\${targetPort}\`,
            bridgeHost: targetHost,
            bridgePort: targetPort,
            authToken,
          };
        });
      };
      const sessionGroups = normalizeSessionGroups(JSON.parse(localStorage.getItem('zterm:session-groups') || '[]'));
      localStorage.setItem('zterm:session-groups', JSON.stringify(sessionGroups));
      settings.targetHost = targetHost;
      settings.targetPort = targetPort;
      settings.targetAuthToken = authToken;
      const existingServers = Array.isArray(settings.servers) ? settings.servers : [];
      const hasTargetServer = existingServers.some((server) => (
        server.targetHost === targetHost && Number(server.targetPort) === targetPort
      ));
      const presetId = (targetHost + ':' + targetPort).toLowerCase();
      settings.servers = hasTargetServer
        ? existingServers.map((server) => (
          server.targetHost === targetHost && Number(server.targetPort) === targetPort
            ? { ...server, authToken }
            : server
        ))
        : [...existingServers, { id: presetId, name: targetHost, targetHost, targetPort, authToken }];
      if (!settings.defaultServerId || !settings.servers.some((server) => server.id === settings.defaultServerId)) {
        settings.defaultServerId = settings.servers.find((server) => (
          server.targetHost === targetHost && Number(server.targetPort) === targetPort
        )).id;
      }
      localStorage.setItem(key, JSON.stringify(settings));
      return {
        configured: true,
        targetHost,
        targetPort,
        serverCount: settings.servers.length,
        targetServerCount: settings.servers.filter((server) => (
          server.targetHost === targetHost && Number(server.targetPort) === targetPort
        )).length,
      };
    })()`,
  );
  if (
    !value
    || typeof value !== 'object'
    || (value as Record<string, unknown>).configured !== true
    || Number((value as Record<string, unknown>).targetServerCount) < 1
  ) {
    fail(`live-gate fixture could not establish authenticated bridge settings: ${JSON.stringify(value)}`);
  }
  await evaluateWebViewExpression(serial, 'location.reload(); true');
  sleep(1_000);
}

interface IsolatedDaemon {
  runId: string;
  runDir: string;
  port: number;
  token: string;
  localToken: string;
  tmuxTmp: string;
  logFile: string;
}

function readStateEnv(file: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const index = trimmed.indexOf('=');
    if (index <= 0) {
      continue;
    }
    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim().replace(/^'|'$/gu, '');
    env[key] = value;
  }
  return env;
}

function launchIsolatedDaemon(runId: string): IsolatedDaemon {
  const verifyScript = resolve(ROOT_DIR, '..', '.agents/skills/verify-zterm/scripts/verify-zterm.sh');
  if (!existsSync(verifyScript)) {
    fail(`verify-zterm.sh not found: ${verifyScript}`);
  }
  runText('bash', [verifyScript, 'launch', '--run-id', runId], resolve(ROOT_DIR, '..'));
  const runDir = `/tmp/zterm-verify-${runId}`;
  const state = readStateEnv(resolve(runDir, 'state.env'));
  const port = Number.parseInt(state.PORT || '', 10);
  if (!Number.isFinite(port) || port <= 0 || !state.TOKEN || !state.TMUX_TMPDIR || !state.ZTERM_HOME) {
    fail(`isolated daemon launch did not produce a usable state.env: ${JSON.stringify(state)}`);
  }
  const runtime = JSON.parse(readFileSync(resolve(state.ZTERM_HOME, 'daemon-runtime.json'), 'utf8')) as { localToken?: string };
  if (!runtime.localToken) {
    fail('isolated daemon-runtime.json missing localToken');
  }
  return {
    runId,
    runDir,
    port,
    token: state.TOKEN,
    localToken: runtime.localToken,
    tmuxTmp: state.TMUX_TMPDIR,
    logFile: state.LOG_FILE || resolve(runDir, 'daemon.log'),
  };
}

function cleanupIsolatedDaemon(runId: string) {
  const verifyScript = resolve(ROOT_DIR, '..', '.agents/skills/verify-zterm/scripts/verify-zterm.sh');
  try {
    runText('bash', [verifyScript, 'cleanup', '--run-id', runId], resolve(ROOT_DIR, '..'));
  } catch (error) {
    process.stderr.write(`[terminal-real-device-evidence] isolated daemon cleanup warning: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

async function createDaemonTerminalSession(daemon: IsolatedDaemon, sessionName: string) {
  const url = new URL('/v1/terminal/sessions', `http://127.0.0.1:${daemon.port}`);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${daemon.localToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ sessionName, cols: 100, rows: 30, ttlMs: 1_800_000 }),
  });
  const body = await response.text();
  if (!response.ok) {
    fail(`isolated daemon could not create tmux session ${sessionName}: HTTP ${response.status} ${body}`);
  }
}

function resolveIsolatedTmuxSocket(daemon: IsolatedDaemon): string {
  const entries = readdirSync(daemon.tmuxTmp, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('tmux-')) {
      continue;
    }
    const socket = resolve(daemon.tmuxTmp, entry.name, 'default');
    if (existsSync(socket)) {
      return socket;
    }
  }
  fail(`isolated tmux socket not found under ${daemon.tmuxTmp}`);
}

function tmuxCapture(socket: string, sessionName: string) {
  return runText('tmux', ['-S', socket, 'capture-pane', '-p', '-J', '-t', sessionName, '-S', '-200'], resolve(ROOT_DIR, '..'));
}

function tmuxSendKeys(socket: string, sessionName: string, text: string) {
  runText('tmux', ['-S', socket, 'send-keys', '-t', sessionName, text, 'Enter'], resolve(ROOT_DIR, '..'));
}

function tmuxHasSession(socket: string, sessionName: string) {
  try {
    runText('tmux', ['-S', socket, 'has-session', '-t', sessionName], resolve(ROOT_DIR, '..'));
    return true;
  } catch {
    return false;
  }
}

async function readTerminalDomText(serial: string) {
  const value = await evaluateWebViewExpression(
    serial,
    `(() => {
      const view = document.querySelector('[data-testid^="terminal-view-session-"]');
      const text = view && typeof view.innerText === 'string' && view.innerText.trim().length > 0
        ? view.innerText
        : (document.body.innerText || '');
      return {
        terminalVisible: Boolean(view),
        text: text.slice(0, 20000),
      };
    })()`,
  );
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('could not read Android Terminal DOM text through the current WebView');
  }
  return value as { terminalVisible: boolean; text: string };
}

async function emitDebugInputThroughImeAnchor(serial: string, text: string) {
  const value = await evaluateWebViewExpression(
    serial,
    `(async () => {
      const plugin = window.Capacitor?.Plugins?.ImeAnchor;
      if (!plugin || typeof plugin.debugEmitInput !== 'function') {
        return { emitted: false, reason: 'ImeAnchor.debugEmitInput unavailable' };
      }
      await plugin.debugEmitInput({ text: ${JSON.stringify(text)} });
      return { emitted: true };
    })()`,
  );
  if (!value || typeof value !== 'object' || Array.isArray(value) || (value as Record<string, unknown>).emitted !== true) {
    fail(`could not emit terminal input through ImeAnchor: ${JSON.stringify(value)}`);
  }
}

async function main() {
  const options = parseCli(process.argv.slice(2));
  const serial = resolveSerial(options.serial);
  const apkPath = resolveApkPath(options.apkPath);
  const startedAt = new Date().toISOString();
  const runId = `al5-${Date.now().toString(36)}`;
  const suffix = runId.replace(/[^a-z0-9]/gi, '').slice(-8);
  const sessionName = `l5-${suffix}`;
  const inputSample = `echo l5probe-${suffix}`;
  const readyMarker = `L5_READY_${suffix.toUpperCase()}`;
  const deviceModel = adbText(serial, ['shell', 'getprop', 'ro.product.model']);
  const evidenceDir = resolve(ROOT_DIR, 'evidence', 'real-device', timestamp());
  mkdirSync(evidenceDir, { recursive: true });

  let daemon: IsolatedDaemon | null = null;
  let stage = 'init';
  try {
    if (options.buildMode === 'build') {
      run('pnpm', ['run', 'build:android'], ROOT_DIR, 'utf8');
    }

    stage = 'launch-isolated-daemon';
    daemon = launchIsolatedDaemon(runId);
    await createDaemonTerminalSession(daemon, sessionName);

    stage = 'install-and-start-apk';
    ensureInteractiveDevice(serial);
    adbText(serial, ['logcat', '-c']);
    adbText(serial, ['shell', 'am', 'force-stop', APP_ID]);
    const installOutput = adbText(serial, ['install', '-r', apkPath]);
    if (!installOutput.includes('Success')) {
      fail(`apk install failed\n${installOutput}`);
    }
    adbText(serial, ['shell', 'pm', 'clear', APP_ID]);
    let startOutput = adbText(serial, ['shell', 'am', 'start', '-W', '-n', ACTIVITY]);
    if (/^Error:/m.test(startOutput)) {
      fail(`apk start failed\n${startOutput}`);
    }
    if (!/Status:\s+ok/m.test(startOutput)) {
      sleep(2_000);
      startOutput = adbText(serial, ['shell', 'am', 'start', '-W', '-n', ACTIVITY]);
      if (/^Error:/m.test(startOutput) || !/Status:\s+(ok|timeout)/m.test(startOutput)) {
        fail(`apk start failed\n${startOutput}`);
      }
    }
    ensureInteractiveDevice(serial);
    adbText(serial, ['shell', 'cmd', 'statusbar', 'collapse']);
    const activityDump = waitForForeground(serial, 20_000);

    stage = 'configure-bridge-settings';
    await establishAuthenticatedBridgeSettings(serial, {
      host: '10.0.2.2',
      port: daemon.port,
      token: daemon.token,
    });
    const launchPng = capturePng(serial);

    stage = 'open-terminal-page';
    await ensureWebViewTerminalPage(serial, sessionName, '10.0.2.2', daemon.port);
    const socket = resolveIsolatedTmuxSocket(daemon);
    if (!tmuxHasSession(socket, sessionName)) {
      fail(`isolated tmux session ${sessionName} missing after app navigation`);
    }

    stage = 'verify-daemon-to-device-render';
    tmuxSendKeys(socket, sessionName, `echo ${readyMarker}`);
    const renderDeadline = Date.now() + 30_000;
    let renderedDom = '';
    let captureReady = '';
    while (Date.now() <= renderDeadline) {
      sleep(500);
      captureReady = tmuxCapture(socket, sessionName);
      const dom = await readTerminalDomText(serial);
      renderedDom = dom.text;
      if (captureReady.includes(readyMarker) && renderedDom.includes(readyMarker)) {
        break;
      }
    }
    const readyCaptureOk = captureReady.includes(readyMarker);
    const daemonToDeviceRendered = renderedDom.includes(readyMarker);
    if (!readyCaptureOk || !daemonToDeviceRendered) {
      fail(`daemon-to-device render failed: tmuxMarker=${readyCaptureOk} domMarker=${daemonToDeviceRendered}`);
    }

    stage = 'verify-device-input-to-daemon';
    await emitDebugInputThroughImeAnchor(serial, inputSample);
    sleep(300);
    await emitDebugInputThroughImeAnchor(serial, '\r');
    const inputDeadline = Date.now() + 20_000;
    let captureAfterInput = '';
    let domAfterInput = '';
    const matchesSample = (text: string) =>
      text.includes(inputSample) || text.replace(/\r?\n/g, '').includes(inputSample);
    while (Date.now() <= inputDeadline) {
      sleep(500);
      captureAfterInput = tmuxCapture(socket, sessionName);
      const dom = await readTerminalDomText(serial);
      domAfterInput = dom.text;
      if (matchesSample(captureAfterInput) && matchesSample(domAfterInput)) {
        break;
      }
    }
    const daemonInputWritten = matchesSample(captureAfterInput);
    const renderCommitAfterInput = matchesSample(domAfterInput);
    const afterInputPng = capturePng(serial);
    const daemonAlivePid = adbText(serial, ['shell', 'pidof', APP_ID]);
    const terminalState = await readTerminalDomText(serial);
    const checks = {
      apkInstalled: true,
      appStarted: Boolean(daemonAlivePid),
      bridgeConfigured: true,
      terminalPageVisible: terminalState.terminalVisible,
      daemonTmuxSessionCreated: tmuxHasSession(socket, sessionName),
      daemonToDeviceRendered,
      clientInputSend: true,
      daemonInputWritten,
      renderCommitAfterInput,
      noLocalTruthAnomaly: Boolean(daemonAlivePid) && terminalState.terminalVisible,
    };
    const ok = Object.values(checks).every(Boolean);

    writeFileSync(resolve(evidenceDir, 'apk-version.txt'), `${apkPath}\n`);
    writeFileSync(resolve(evidenceDir, 'install.txt'), `${installOutput}\n`);
    writeFileSync(resolve(evidenceDir, 'start.txt'), `${startOutput}\n`);
    writeFileSync(resolve(evidenceDir, 'activity-dump.txt'), `${activityDump}\n`);
    writeFileSync(resolve(evidenceDir, 'launch.png'), launchPng);
    writeFileSync(resolve(evidenceDir, 'after-input.png'), afterInputPng);
    writeFileSync(resolve(evidenceDir, 'tmux-capture-ready.txt'), `${captureReady}\n`);
    writeFileSync(resolve(evidenceDir, 'tmux-capture-after-input.txt'), `${captureAfterInput}\n`);
    writeFileSync(resolve(evidenceDir, 'terminal-dom-after-input.txt'), `${domAfterInput}\n`);
    writeFileSync(resolve(evidenceDir, 'daemon.log'), existsSync(daemon.logFile) ? readFileSync(daemon.logFile, 'utf8') : '');
    writeFileSync(resolve(evidenceDir, 'device.txt'), `serial=${serial}\nmodel=${deviceModel}\nandroid=${adbText(serial, ['shell', 'getprop', 'ro.build.version.release'])}\napk=${apkPath}\nbridge=10.0.2.2:${daemon.port}\nsession=${sessionName}\n`);
    const summary = {
      schemaVersion: 1,
      platform: 'android',
      ok,
      runId,
      generatedAt: new Date().toISOString(),
      startedAt,
      serial,
      apkPath,
      deviceModel,
      bridgeHost: '10.0.2.2',
      bridgePort: daemon.port,
      sessionName,
      readyMarker,
      inputSample,
      checks,
      evidenceDir,
    };
    writeFileSync(resolve(evidenceDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (!ok) {
      fail(`terminal real-device evidence failed: checks=${JSON.stringify(checks)}`);
    }
  } catch (error) {
    try {
      writeFileSync(
        resolve(evidenceDir, 'failure-summary.json'),
        `${JSON.stringify({ ok: false, stage, error: error instanceof Error ? error.message : String(error), generatedAt: new Date().toISOString() }, null, 2)}\n`,
      );
    } catch {
      // ignore failure summary write errors
    }
    throw error;
  } finally {
    try {
      adbText(serial, ['shell', 'am', 'force-stop', APP_ID]);
    } catch {
      // ignore app stop errors
    }
    if (daemon) {
      cleanupIsolatedDaemon(daemon.runId);
    }
  }
}

main().catch((error) => {
  process.stderr.write(`[terminal-real-device-evidence] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
