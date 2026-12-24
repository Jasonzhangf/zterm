#!/usr/bin/env node
/**
 * Windows packaged GUI L5 evidence gate.
 *
 * Runs on a real Windows host and drives the packaged ZTerm.exe through CDP:
 * - launches the packaged Electron app with an isolated user-data dir
 * - verifies the sandboxed preload bridge and absence of the Mac bridge
 * - connects the UI to the local real daemon + dedicated session
 * - proves daemon -> DOM marker rendering and GUI input -> daemon side effect -> DOM output
 * - opens a real fixture directory through the packaged file browser, compares Markdown
 *   source-to-DOM, proves binary preview stays disabled and large text asks for confirmation
 * - closes the app and proves the daemon session truth survives, then cleans up the session
 *
 * Evidence is written to win/evidence/<UTC timestamp>/summary.json only when every check passes.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_APP = join(WIN_ROOT, 'out', 'win-unpacked', 'ZTerm.exe');
const DEFAULT_PORT = 9372;

function parseArgs(argv) {
  const out = {
    appPath: DEFAULT_APP,
    port: DEFAULT_PORT,
    evidenceDir: null,
    keepSession: false,
  };
  for (const arg of argv) {
    if (arg === '--') continue;
    if (arg.startsWith('--app=')) out.appPath = resolve(arg.slice('--app='.length));
    else if (arg.startsWith('--port=')) out.port = Number.parseInt(arg.slice('--port='.length), 10);
    else if (arg.startsWith('--evidence=')) out.evidenceDir = resolve(arg.slice('--evidence='.length));
    else if (arg === '--keep-session') out.keepSession = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node win/scripts/windows-packaged-gui-evidence.mjs [--app=<ZTerm.exe>] [--port=9372] [--evidence=<dir>] [--keep-session]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!Number.isFinite(out.port) || out.port <= 0) throw new Error(`Invalid --port=${out.port}`);
  if (!out.evidenceDir) {
    const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
    out.evidenceDir = join(WIN_ROOT, 'evidence', stamp);
  }
  return out;
}

const options = parseArgs(process.argv.slice(2));
const evidenceDir = options.evidenceDir;
mkdirSync(evidenceDir, { recursive: true });

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function writeSnapshot(name, data) {
  writeFileSync(join(evidenceDir, name), `${JSON.stringify(data, null, 2)}\n`);
}

function loadDaemonRuntime() {
  const runtimePath = join(homedir(), '.zterm', 'daemon-runtime.json');
  if (!existsSync(runtimePath)) throw new Error(`missing daemon runtime: ${runtimePath}`);
  const runtime = JSON.parse(readFileSync(runtimePath, 'utf8'));
  if (!runtime.baseUrl || !runtime.localToken) throw new Error(`daemon runtime missing baseUrl/localToken: ${runtimePath}`);
  return runtime;
}

async function daemonRequest(runtime, method, path, body) {
  const response = await fetch(`${runtime.baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${runtime.localToken}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`daemon ${method} ${path} failed (${response.status}): ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}

async function listDaemonSessions(runtime) {
  const payload = await daemonRequest(runtime, 'GET', '/v1/terminal/sessions');
  const sessions = Array.isArray(payload?.sessions) ? payload.sessions : [];
  return sessions.map((session) => String(session.name));
}

async function sendDaemonInput(runtime, sessionName, data) {
  return daemonRequest(runtime, 'POST', `/v1/terminal/sessions/${encodeURIComponent(sessionName)}/input`, { data });
}

async function waitFor(label, timeoutMs, probe) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${label}${lastError ? `: ${lastError instanceof Error ? lastError.message : String(lastError)}` : ''}`);
}

function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let nextId = 1;
  let closed = false;
  const opened = new Promise((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', () => resolveOpen(), { once: true });
    ws.addEventListener('error', (event) => rejectOpen(new Error(`CDP websocket error: ${event?.message ?? 'unknown'}`)), { once: true });
  });
  ws.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (typeof message.id !== 'number') return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(`CDP ${entry.method} failed: ${message.error.message}`));
    else entry.resolve(message.result);
  });
  ws.addEventListener('close', () => {
    closed = true;
    for (const entry of pending.values()) entry.reject(new Error(`CDP closed before ${entry.method} responded`));
    pending.clear();
  });
  return {
    async open() {
      await opened;
    },
    send(method, params = {}) {
      if (closed) return Promise.reject(new Error(`CDP closed before ${method}`));
      const id = nextId++;
      return new Promise((resolveSend, rejectSend) => {
        pending.set(id, { method, resolve: resolveSend, reject: rejectSend });
        ws.send(JSON.stringify({ id, method, params }));
      });
    },
    close() {
      if (!closed) ws.close();
    },
  };
}

async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(`renderer evaluate failed: ${result.exceptionDetails.text ?? 'unknown exception'}`);
  }
  return result.result?.value;
}

async function waitForRenderer(cdp, label, expression, timeoutMs = 15_000) {
  return waitFor(label, timeoutMs, async () => {
    const value = await evaluate(cdp, expression);
    return value || null;
  });
}

async function clickButtonByText(cdp, text) {
  const clicked = await evaluate(cdp, `(() => {
    const button = Array.from(document.querySelectorAll('button')).find((candidate) => candidate.textContent.trim() === ${JSON.stringify(text)});
    if (!button) return false;
    button.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`button not found: ${text}`);
}

async function terminalRowsText(cdp) {
  return evaluate(cdp, `Array.from(document.querySelectorAll('.terminal-stage [data-terminal-row="true"]')).map((row) => row.textContent || '').join('\\n')`);
}

async function waitForTerminalText(cdp, label, marker, timeoutMs = 20_000) {
  return waitFor(label, timeoutMs, async () => {
    const text = await terminalRowsText(cdp);
    return typeof text === 'string' && text.includes(marker) ? text : null;
  });
}

async function clickElementCenter(cdp, selectorExpression) {
  const rect = await evaluate(cdp, `(() => {
    const element = ${selectorExpression};
    if (!element) return null;
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return null;
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`);
  if (!rect) throw new Error(`element not visible for click: ${selectorExpression}`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
}

async function typeTextViaCdp(cdp, text) {
  for (const ch of text) {
    if (ch === '\r') {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      continue;
    }
    if (ch === ' ') {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', unmodifiedText: ' ', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
      continue;
    }
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
  }
}

async function captureScreenshot(cdp, fileName) {
  const result = await cdp.send('Page.captureScreenshot', { format: 'png' });
  if (result?.data) writeFileSync(join(evidenceDir, fileName), Buffer.from(result.data, 'base64'));
}

async function discoverPageTarget(port, timeoutMs = 30_000) {
  return waitFor('CDP page target', timeoutMs, async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) return null;
    const targets = await response.json();
    const page = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
    return page?.webSocketDebuggerUrl ?? null;
  });
}

function stopOwnedProcessTree(pid) {
  if (!pid) return;
  try {
    process.kill(pid, 0);
  } catch {
    return;
  }
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    process.kill(pid, 'SIGTERM');
  }
}

function readJsonIfExists(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

const runtime = loadDaemonRuntime();
const daemonPort = Number.parseInt(new URL(runtime.baseUrl).port || '3333', 10);
if (!existsSync(options.appPath)) {
  throw new Error(`packaged Windows app not found: ${options.appPath} (run pnpm --dir win run package first)`);
}

const runId = Date.now().toString(36);
const sessionName = `zterm-win-gui-gate-${runId}`;
const fixtureDir = mkdtempSync(join(tmpdir(), 'zterm-win-gui-fixture-'));
const userDataDir = mkdtempSync(join(tmpdir(), 'zterm-win-gui-profile-'));
const outputDir = mkdtempSync(join(tmpdir(), 'zterm-win-gui-output-'));
const markdownMarker = `win-l5-markdown-${runId}`;
const markdownSource = `# Windows packaged GUI evidence\n\nsource-marker: ${markdownMarker}\n\n- item-a\n- item-b\n`;
const markdownPath = join(fixtureDir, 'notes.md');
const binaryPath = join(fixtureDir, 'payload.bin');
const largePath = join(fixtureDir, 'large.txt');
const guiOutputPath = join(outputDir, 'gui-output.txt');
const initialMarker = `win-l5-source-${runId}`;
const guiInputMarker = `win-l5-input-${runId}`;
const guiOutputMarker = `win-l5-output-${runId}`;
const largeLineCount = 36_000;
const largeFirstLine = 'large-line-0000-evidence';
let largeText = '';
for (let index = 0; index < largeLineCount; index += 1) {
  largeText += `${index === 0 ? largeFirstLine : `large-line-${String(index).padStart(4, '0')}`}\n`;
}

writeFileSync(markdownPath, markdownSource, 'utf8');
writeFileSync(binaryPath, Buffer.from([0, 1, 2, 3, 255, 254, 0, 16, 32, 64, 128, 200, 13, 10, 0, 7]));
writeFileSync(largePath, largeText, 'utf8');

const startedAt = new Date().toISOString();
const stepLog = [];
const checks = {
  packagedAppStarted: false,
  preloadBridgeLoaded: false,
  macBridgeAbsent: false,
  profileListed: false,
  profileConnected: false,
  connectionErrorAbsent: false,
  sourceMarkerRenderedInDom: false,
  guiInputExecutedOnDaemon: false,
  guiOutputRenderedInDom: false,
  fileBrowserListedFixture: false,
  markdownSourceMatchedDom: false,
  binaryPreviewDisabled: true,
  largeTextRequiresConfirmation: false,
  largeTextPreviewRendered: false,
  closePanelPreservedConnection: false,
  daemonSessionCountUnchanged: false,
  appClosePreservedDaemonSession: false,
};

let appProcess = null;
let cdp = null;
let createdSession = false;
let baselineSessions = [];
let preCloseSessionCount = 0;
let failure = null;
let appCloseMethod = 'unset';

try {
  const created = await daemonRequest(runtime, 'POST', '/v1/terminal/sessions', {
    sessionName,
    cwd: fixtureDir,
    cols: 100,
    rows: 30,
  });
  if (!created?.ok) throw new Error(`daemon refused session create: ${JSON.stringify(created)}`);
  createdSession = true;
  stepLog.push({ at: new Date().toISOString(), step: 'daemon-session-created', sessionName });
  baselineSessions = await listDaemonSessions(runtime);
  if (!baselineSessions.includes(sessionName)) throw new Error(`created session missing from daemon listing: ${baselineSessions.join(', ')}`);

  // Wait for the PowerShell/PTY prompt, then seed daemon truth before the app connects.
  await sleep(1_500);
  await sendDaemonInput(runtime, sessionName, `write-output '${initialMarker}'\r`);
  stepLog.push({ at: new Date().toISOString(), step: 'daemon-source-marker-sent' });

  appProcess = spawn(options.appPath, [
    `--remote-debugging-port=${options.port}`,
    '--remote-allow-origins=*',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
  ], {
    cwd: dirname(options.appPath),
    detached: false,
    stdio: 'ignore',
    windowsHide: false,
  });
  appProcess.on('error', () => undefined);
  const appPid = appProcess.pid;
  stepLog.push({ at: new Date().toISOString(), step: 'packaged-app-spawned', pid: appPid });
  checks.packagedAppStarted = Boolean(appPid);

  const wsUrl = await discoverPageTarget(options.port, 30_000);
  cdp = createCdpClient(wsUrl);
  await cdp.open();
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await waitForRenderer(cdp, 'Windows shell mount', `document.readyState === 'complete' && Boolean(document.querySelector('.windows-shell'))`, 20_000);

  const bridge = await evaluate(cdp, `({
    hasWindowsBridge: Boolean(window.ztermWindows && window.ztermWindows.platform === 'windows'),
    hasFileSystem: Boolean(window.ztermWindows?.fileSystem?.readdir),
    macBridgeType: typeof window.ztermMac,
    versions: window.ztermWindows?.versions || null,
    platform: window.ztermWindows?.platform || null,
  })`);
  checks.preloadBridgeLoaded = Boolean(bridge?.hasWindowsBridge && bridge?.hasFileSystem && bridge?.versions?.electron);
  checks.macBridgeAbsent = bridge?.macBridgeType === 'undefined';
  stepLog.push({ at: new Date().toISOString(), step: 'preload-bridge-verified', bridge });

  const profile = {
    id: 'local',
    name: 'evidence-local',
    bridgeHost: '127.0.0.1',
    bridgePort: daemonPort,
    authToken: runtime.localToken,
    sessionName,
  };
  await evaluate(cdp, `(() => {
    localStorage.setItem('zterm:windows:profiles.v1', ${JSON.stringify(JSON.stringify([profile]))});
    localStorage.setItem('zterm:windows:active-profile.v1', 'local');
    return true;
  })()`);
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(400);
  await waitForRenderer(cdp, 'Windows shell reload', `document.readyState === 'complete' && Boolean(document.querySelector('.windows-shell'))`, 20_000);
  // Compact windows (for example a 1024x768 desktop) hide the sidebar behind the targets button.
  const sidebarVisible = await evaluate(cdp, `Boolean(document.querySelector('.windows-sidebar'))`);
  if (!sidebarVisible) {
    const opened = await evaluate(cdp, `(() => {
      const button = document.querySelector('button[aria-label="窗口与会话"]');
      if (!button) return false;
      button.click();
      return true;
    })()`);
    if (!opened) throw new Error('compact shell targets button not found');
    await waitForRenderer(cdp, 'compact sidebar targets panel', `Boolean(document.querySelector('.windows-sidebar'))`, 10_000);
  }
  checks.profileListed = Boolean(await waitForRenderer(cdp, 'evidence profile listed', `document.querySelector('.windows-sidebar')?.textContent.includes(${JSON.stringify(`127.0.0.1:${daemonPort}`)})`, 10_000));

  await clickButtonByText(cdp, '刷新');
  await waitForRenderer(cdp, 'daemon session listed in sidebar', `Array.from(document.querySelectorAll('.session-list .session-name')).some((node) => node.textContent.trim() === ${JSON.stringify(sessionName)})`, 15_000);
  await evaluate(cdp, `(() => {
    const button = Array.from(document.querySelectorAll('.session-list .session-name')).find((node) => node.textContent.trim() === ${JSON.stringify(sessionName)});
    if (!button) return false;
    button.click();
    return true;
  })()`);
  await waitForRenderer(cdp, 'statusbar connected', `document.querySelector('[data-testid="windows-statusbar"]')?.dataset.status === 'connected'`, 20_000);
  checks.profileConnected = true;

  const initialDom = await waitForTerminalText(cdp, 'source marker rendered in terminal DOM', initialMarker, 25_000);
  checks.sourceMarkerRenderedInDom = initialDom.includes(initialMarker);
  const errorState = await evaluate(cdp, `({
    statusbarError: Boolean(document.querySelector('[data-testid="windows-statusbar"] .statusbar-error')),
    visibleErrorBanner: Boolean(document.querySelector('.terminal-stage .error-banner')),
  })`);
  checks.connectionErrorAbsent = !errorState.statusbarError && !errorState.visibleErrorBanner;
  stepLog.push({ at: new Date().toISOString(), step: 'source-to-dom-marker-verified', marker: initialMarker });
  await captureScreenshot(cdp, 'terminal-connected.png');

  // GUI input -> daemon side effect -> DOM output.
  await clickElementCenter(cdp, `document.querySelector('.terminal-stage [data-mac-terminal-input="visible-dom"]')`);
  await sleep(200);
  const guiCommand = `new-item -path '${guiOutputPath.toLowerCase()}' -value '${guiInputMarker}'; write-output '${guiOutputMarker}'\r`;
  await typeTextViaCdp(cdp, guiCommand);
  await waitFor('GUI input file side effect on daemon', 25_000, () => {
    if (!existsSync(guiOutputPath)) return false;
    return readFileSync(guiOutputPath, 'utf8').includes(guiInputMarker);
  });
  checks.guiInputExecutedOnDaemon = true;
  const guiDom = await waitForTerminalText(cdp, 'GUI command output rendered in DOM', guiOutputMarker, 20_000);
  checks.guiOutputRenderedInDom = guiDom.includes(guiOutputMarker);
  stepLog.push({ at: new Date().toISOString(), step: 'dom-to-source-and-back-verified', guiInputMarker, guiOutputMarker });

  // Packaged local file browser against a real Windows fixture directory.
  await clickButtonByText(cdp, 'Files');
  await waitForRenderer(cdp, 'file browser panel', `Boolean(document.querySelector('[aria-label="Local file browser"]'))`, 10_000);
  await evaluate(cdp, `(() => {
    const input = document.querySelector('input[aria-label="Local path"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(fixtureDir)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return input.value;
  })()`);
  const pathInputValue = await evaluate(cdp, `document.querySelector('input[aria-label="Local path"]')?.value || ''`);
  if (pathInputValue !== fixtureDir) throw new Error(`file browser path input mismatch: ${pathInputValue}`);
  await clickButtonByText(cdp, 'Open');
  await waitForRenderer(cdp, 'fixture directory entries', `Array.from(document.querySelectorAll('.file-browser-entry .file-browser-name')).map((node) => node.textContent.trim()).sort().join('|') === ${JSON.stringify(['large.txt', 'notes.md', 'payload.bin'].join('|'))}`, 15_000);
  checks.fileBrowserListedFixture = true;

  await evaluate(cdp, `(() => {
    const entry = Array.from(document.querySelectorAll('.file-browser-entry')).find((node) => node.querySelector('.file-browser-name')?.textContent.trim() === 'notes.md');
    if (!entry) return false;
    entry.click();
    return true;
  })()`);
  const markdownText = await waitForRenderer(cdp, 'Markdown source-to-DOM preview', `(() => {
    const node = document.querySelector('[data-testid="windows-file-preview-text"]');
    const text = node ? node.textContent : '';
    return text && text.includes(${JSON.stringify(markdownMarker)}) ? text : null;
  })()`, 15_000);
  checks.markdownSourceMatchedDom = String(markdownText).replace(/\r\n/gu, '\n').trim() === markdownSource.trim();

  await evaluate(cdp, `(() => {
    const entry = Array.from(document.querySelectorAll('.file-browser-entry')).find((node) => node.querySelector('.file-browser-name')?.textContent.trim() === 'payload.bin');
    if (!entry) return false;
    entry.click();
    return true;
  })()`);
  const binaryDisabledText = await waitForRenderer(cdp, 'binary preview disabled', `document.querySelector('[data-testid="windows-file-preview-disabled"]')?.textContent || ''`, 10_000);
  const binaryPreviewGone = await evaluate(cdp, `!document.querySelector('[data-testid="windows-file-preview-text"]')`);
  checks.binaryPreviewDisabled = Boolean(binaryDisabledText) && binaryPreviewGone === true;

  await evaluate(cdp, `(() => {
    const entry = Array.from(document.querySelectorAll('.file-browser-entry')).find((node) => node.querySelector('.file-browser-name')?.textContent.trim() === 'large.txt');
    if (!entry) return false;
    entry.click();
    return true;
  })()`);
  await waitForRenderer(cdp, 'large text confirmation', `Boolean(document.querySelector('[data-testid="windows-file-preview-confirm"]'))`, 10_000);
  checks.largeTextRequiresConfirmation = true;
  await clickElementCenter(cdp, `document.querySelector('[data-testid="windows-file-preview-confirm"]')`);
  const largePreview = await waitForRenderer(cdp, 'large text preview rendered', `(() => {
    const node = document.querySelector('[data-testid="windows-file-preview-text"]');
    const text = node ? node.textContent : '';
    return text && text.includes(${JSON.stringify(largeFirstLine)}) && text.includes('large-line-35999') ? true : null;
  })()`, 20_000);
  checks.largeTextPreviewRendered = largePreview === true;
  await captureScreenshot(cdp, 'file-browser-preview.png');
  stepLog.push({ at: new Date().toISOString(), step: 'file-browser-fixture-verified' });

  await clickElementCenter(cdp, `document.querySelector('button[aria-label="Close file browser"]')`);
  await waitForRenderer(cdp, 'file browser closed', `!document.querySelector('[aria-label="Local file browser"]')`, 10_000);
  await waitForRenderer(cdp, 'statusbar still connected after files panel', `document.querySelector('[data-testid="windows-statusbar"]')?.dataset.status === 'connected'`, 10_000);
  checks.closePanelPreservedConnection = true;

  preCloseSessionCount = baselineSessions.length;
  const sessionsBeforeClose = await listDaemonSessions(runtime);
  checks.daemonSessionCountUnchanged = sessionsBeforeClose.length === baselineSessions.length
    && sessionsBeforeClose.includes(sessionName);

  // Close the packaged app and prove daemon session truth remains.
  try {
    appCloseMethod = 'cdp-browser-close';
    await cdp.send('Browser.close').catch(() => undefined);
  } catch {
    appCloseMethod = 'process-terminate';
  }
  await waitFor('packaged app exit', 15_000, () => {
    try {
      process.kill(appPid, 0);
      return false;
    } catch {
      return true;
    }
  });
  await sleep(500);
  const sessionsAfterClose = await listDaemonSessions(runtime);
  checks.appClosePreservedDaemonSession = sessionsAfterClose.includes(sessionName)
    && sessionsAfterClose.length === baselineSessions.length;
  stepLog.push({ at: new Date().toISOString(), step: 'app-closed-daemon-session-verified', appCloseMethod });
} catch (error) {
  failure = error;
  stepLog.push({ at: new Date().toISOString(), step: 'failure', message: error instanceof Error ? error.message : String(error) });
} finally {
  try {
    cdp?.close();
  } catch {
    // best effort
  }
  if (appProcess?.pid) stopOwnedProcessTree(appProcess.pid);
  if (createdSession && !options.keepSession) {
    try {
      await daemonRequest(runtime, 'DELETE', `/v1/terminal/sessions/${encodeURIComponent(sessionName)}`);
      stepLog.push({ at: new Date().toISOString(), step: 'daemon-session-deleted' });
    } catch (error) {
      stepLog.push({ at: new Date().toISOString(), step: 'cleanup-warning', message: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const dir of [fixtureDir, userDataDir, outputDir]) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // temp cleanup best effort
    }
  }
}

const finishedAt = new Date().toISOString();
const winPackage = readJsonIfExists(join(WIN_ROOT, 'package.json'));
const packageVerification = {
  unpackedAppPresent: existsSync(options.appPath),
  installerPresent: existsSync(join(WIN_ROOT, 'out', `ZTerm-${winPackage?.version ?? 'unknown'}-x64.exe`)),
  updateManifestPresent: existsSync(join(WIN_ROOT, 'out', 'alpha.yml')),
};

if (failure) {
  writeSnapshot('failure.json', {
    schemaVersion: 1,
    platform: 'win',
    proofKind: 'windows-packaged-gui',
    ok: false,
    startedAt,
    finishedAt,
    error: failure instanceof Error ? failure.message : String(failure),
    checks,
    steps: stepLog,
    entrypoint: {
      appPath: options.appPath,
      daemonUrl: runtime.baseUrl,
      daemonHostId: runtime.daemonHostId,
      sessionName,
      appCloseMethod,
      evidenceNote: 'Temporary verification run only; not a release artifact or OTA deliverable.',
    },
    packageVerification,
  });
  console.error(`[win-gui-evidence] FAIL: ${failure instanceof Error ? failure.message : String(failure)}`);
  process.exit(1);
}

const allChecksPassed = Object.values(checks).every(Boolean);
const summary = {
  schemaVersion: 1,
  platform: 'win',
  proofKind: 'windows-packaged-gui',
  ok: allChecksPassed,
  generatedAt: finishedAt,
  evidenceDir,
  checks,
  entrypoint: {
    appPath: options.appPath,
    daemonUrl: runtime.baseUrl,
    daemonHostId: runtime.daemonHostId,
    sessionName,
    appCloseMethod,
    baselineSessionCount: baselineSessions.length,
    preCloseSessionCount,
    evidenceNote: 'Temporary packaged verification run only; not a release artifact or OTA deliverable.',
  },
  packageVerification,
  screenshots: ['terminal-connected.png', 'file-browser-preview.png'].filter((name) => existsSync(join(evidenceDir, name))),
  steps: stepLog,
};
writeSnapshot('summary.json', summary);
writeSnapshot('checks.json', { checks, steps: stepLog });
if (!allChecksPassed) {
  console.error(`[win-gui-evidence] FAIL: checks not all true: ${JSON.stringify(checks)}`);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, evidenceDir, checks }, null, 2));