import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const require = createRequire(import.meta.url);
const ts = require('../../../android/node_modules/typescript');

function transpileArkTs(code, options = {}) {
  const withoutImports = options.keepImports
    ? code
    : code
      .replace(/^import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
      .replace(/^import\s+.*$/gm, '');
  const { outputText, diagnostics } = ts.transpileModule(withoutImports, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: options.module ?? ts.ModuleKind.None,
    },
    reportDiagnostics: true,
  });
  const errors = (diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length > 0) {
    throw new Error(`ArkTS transpile failed: ${errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, '\n')).join('; ')}`);
  }
  return outputText;
}

const etsCache = new Map();
function loadPolicyModule(filePath) {
  const absPath = resolve(filePath);
  if (etsCache.has(absPath)) return etsCache.get(absPath).exports;
  const sourceText = readFileSync(absPath, 'utf8');
  const transpiled = transpileArkTs(sourceText, {
    module: ts.ModuleKind.CommonJS,
    keepImports: true,
  });
  const mod = { exports: {} };
  etsCache.set(absPath, mod);
  const localRequire = (spec) => {
    if (spec.startsWith('.')) {
      const base = resolve(dirname(absPath), spec);
      const found = [base, base + '.ets', base + '.ts', base + '.js'].find((candidate) => existsSync(candidate));
      if (found) return loadPolicyModule(found);
    }
    return require(spec);
  };
  new Function('exports', 'module', 'require', transpiled)(mod.exports, mod, localRequire);
  return mod.exports;
}

const source = await readFile(new URL('../../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const ability = await readFile(new URL('../../entry/src/main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8');
const coordinatorSource = await readFile(new URL('../../entry/src/main/ets/policy/BackgroundConnectionTaskCoordinator.ets', import.meta.url), 'utf8');
const fileAndShellPolicy = loadPolicyModule(
  fileURLToPath(new URL('../../entry/src/main/ets/policy/HarmonyFileAndShellPolicy.ets', import.meta.url)),
);

// ArkUI rendering requires a device. Execute the actual Back handler separately
// to verify forwarding and zero side effects before controller attachment.
function backHandler(controller, attached) {
  const method = source.match(/  onBackPress\(\): boolean \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(method, 'the entry page must handle system Back');
  const js = transpileArkTs(`class Page { ${method} }`);
  const page = vm.runInNewContext(`${js}; new Page()`, {
    decideBackPressAction: fileAndShellPolicy.decideBackPressAction,
  });
  page.controller = controller;
  page.controllerAttached = attached;
  return () => page.onBackPress();
}

for (const { attached, history, consumed, probes, navigations } of [
  { attached: false, history: false, consumed: false, probes: 0, navigations: 0 },
  { attached: false, history: true, consumed: false, probes: 0, navigations: 0 },
  { attached: true, history: false, consumed: false, probes: 1, navigations: 0 },
  { attached: true, history: true, consumed: true, probes: 1, navigations: 1 },
]) {
  test(`system Back: attached=${attached}, history=${history}`, () => {
    let checked = 0;
    let moved = 0;
    const back = backHandler({
      accessBackward() { checked++; return history; },
      backward() { moved++; },
    }, attached);
    assert.equal(back(), consumed);
    assert.equal(checked, probes);
    assert.equal(moved, navigations);
  });
}

test('controller failures remain explicit', () => {
  const error = new Error('controller unavailable');
  const back = backHandler({ accessBackward() { throw error; } }, true);
  assert.throws(back, (value) => value === error);
});

test('local entry keeps keyboard and focus ownership in ArkWeb/Web', () => {
  assert.match(source, /src: APP_ORIGIN \+ 'index\.html'/);
  assert.match(source, /\.onInterceptRequest\(/);
  assert.match(source, /setResponseData\(\$rawfile\('web\/' \+ path\)\)/);
  assert.match(source, /\.onControllerAttached\(\(\) => \{\s*this\.controllerAttached = true;/);
  assert.match(source, /\.keyboardAvoidMode\(WebKeyboardAvoidMode\.RESIZE_CONTENT\)/);
  assert.doesNotMatch(source, /requestFocus|loadUrl|loadData|expandSafeArea|translate\(/);
  assert.match(source, /win\.on\('keyboardHeightChange', this\.onKeyboardHeightChange\)/);
  assert.match(source, /zterm-harmony-keyboard-inset/);
  assert.match(source, /registerJavaScriptProxy\(this.connectionTask, 'ZTermConnectionTask', \['setRequired'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /registerJavaScriptProxy\(this\.network, 'ZTermHarmonyNetwork', \['getLocalAddressesJson'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /registerJavaScriptProxy\(this\.mediaBridge, 'ZTermHarmonyMedia', \['setAudioMuted'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /this\.mediaBridge\.setAudioMuted\(true\)/);
  assert.match(source, /\.enableWebAVSession\(false\)/);
  assert.match(source, /\.mediaOptions\(\{/);
  assert.match(source, /pauseAllMedia\(\)/);
  assert.match(source, /resumeAllMedia\(\)/);
  assert.match(source, /decidePageHideWebSuspendAction\(/);
  assert.match(coordinatorSource, /requestSuspendDelay\(/);
  assert.match(coordinatorSource, /warmUp\(/);
  assert.match(coordinatorSource, /'dataTransfer', 'multiDeviceConnection'/);
  assert.match(coordinatorSource, /continuousTaskCancel/);
  assert.match(coordinatorSource, /decideSuspendDelayFallbackActive/);
  assert.match(source, /registerJavaScriptProxy\(this\.keyboard, 'ZTermHarmonyKeyboard', \['show', 'hide', 'showRemoteIme'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /inputMethod\.getController\(\)\.hideTextInput\(\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermHarmonyKeyboard'\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermConnectionTask'\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermHarmonyNetwork'\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermHarmonyMedia'\)/);
  assert.match(source, /name: 'ZTermHarmonySystemBars'/);
  assert.match(source, /methodList: \['applyTheme', 'setImmersive', 'setRemoteAndroidGestureCapture'\]/);
  const permissions = Array.from(source.matchAll(/'(\{"javascriptProxyPermission":[^']+)'/g), (match) => JSON.parse(match[1]));
  assert.match(source, /permission: LOCAL_APP_PERMISSION/);
  assert.match(source, /const LOCAL_APP_PERMISSION =\s*'\{"javascriptProxyPermission":/);
  assert.equal(permissions.length, 1);
  for (const permission of permissions) assert.deepEqual(permission, { javascriptProxyPermission: { urlPermissionList: [
    { scheme: 'http', host: 'zterm.localhost', port: new URL('http://zterm.localhost/index.html').port, path: '/index.html' },
  ] } });
  assert.match(source, /deleteJavaScriptRegister\('ZTermHarmonySystemBars'\)/);
  assert.match(source, /javaScriptOnDocumentStart\(\[\{ script: SYSTEM_BARS_SCRIPT, scriptRules: \['http:\/\/zterm.localhost'\] \}\]\)/);
  assert.match(source, /\.fileAccess\(false\)/);
  assert.match(source, /\.mixedMode\(MixedMode\.None\)/);
});

function transpileKeyboardBridge(bridge) {
  return bridge
    .replace(/private readonly /g, '')
    .replace(/private async /g, 'async ')
    .replace(/private /g, '')
    .replace(/uiContext\?: UIContext/g, 'uiContext')
    .replace(/uiContext: UIContext \| null = null/g, 'uiContext = null')
    .replace(/: Error \| null/g, '')
    .replace(/runJs: \(\(script: string\) => void\) \| null/g, 'runJs')
    .replace(/runJs: \(script: string\) => void/g, 'runJs')
    .replace(/<void>/g, '')
    .replace(/\(([^)]*)\)/g, (_m, args) => `(${args.replace(/:\s*(?:string|number|boolean|Error|inputMethod\.Range)/g, '')})`)
    .replace(/: (?:Promise<void>|Promise|inputMethod\.InputMethodController|inputMethod\.TextConfig|HarmonyKeyboardShowAction|boolean|number|string|void|Error)/g, '')
    .replace(/ as Error/g, '');
}

async function waitFor(predicate, label, timeoutMs = 800) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('user taps ask the system to show the keyboard for the existing ArkWeb editor on every request', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge, 'the local document needs a native IME request bridge');
  const calls = [];
  const errors = [];
  let keyboard;
  const inputMethod = {
    RequestKeyboardReason: { TOUCH: 2 },
    getController() {
      return {
        async showTextInput(reason) {
          calls.push(reason);
          keyboard.updateKeyboardHeight(320);
        },
      };
    },
  };
  const js = transpileKeyboardBridge(bridge);
  keyboard = vm.runInNewContext('new (' + js + ')()', {
    decideHarmonyKeyboardShowAction: fileAndShellPolicy.decideHarmonyKeyboardShowAction,
    inputMethod,
    hilog: { info() {}, error(...args) { errors.push(args.at(-1)); } },
  });
  assert.deepEqual(calls, []);
  keyboard.show();
  keyboard.show();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [2, 2]);
  assert.deepEqual(errors, []);
  inputMethod.getController = () => { throw new Error('unavailable'); };
  keyboard.show();
  inputMethod.getController = () => ({ async showTextInput() { throw new Error('detached'); } });
  keyboard.show();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(errors.sort(), ['detached', 'unavailable']);
});

test('KeyboardBridge attaches native IMF session when ArkWeb is unbound and forwards text, delete, enter, and hide', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge);
  const js = transpileKeyboardBridge(bridge);
  const scripts = [];
  const events = new Map();
  const calls = [];
  const controller = {
    async showTextInput() {
      if (!calls.includes('attached')) throw new Error('not bound');
      calls.push('showTextInput');
    },
    async attach(showKeyboard, config, reason) {
      calls.push(['attach', showKeyboard, config.inputAttribute.textInputType, config.inputAttribute.enterKeyType, reason]);
      calls.push('attached');
    },
    async hideTextInput() { calls.push('hideTextInput'); },
    async stopInputSession() { calls.push('stopInputSession'); },
    on(name, cb) { events.set(name, cb); },
    off(name, cb) { if (events.get(name) === cb) events.delete(name); },
  };
  const keyboard = vm.runInNewContext('new (' + js + ')()', {
    decideHarmonyKeyboardShowAction: fileAndShellPolicy.decideHarmonyKeyboardShowAction,
    inputMethod: {
      RequestKeyboardReason: { TOUCH: 2 },
      TextInputType: { TEXT: 0 },
      EnterKeyType: { SEND: 4 },
      getController() { return controller; },
    },
    hilog: { error(domain, tag, fmt, msg) { throw new Error(`unexpected hilog ${fmt}: ${msg}`); } },
  });
  keyboard.bind((script) => scripts.push(script));
  keyboard.show();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['attach', true, 0, 4, 2], 'attached', 'showTextInput']);
  events.get('insertText')('hello 鸿蒙');
  events.get('deleteLeft')(2);
  events.get('sendFunctionKey')();
  assert.deepEqual(scripts, [
    'window.ZTermHarmonyIme && window.ZTermHarmonyIme.onText("hello 鸿蒙")',
    'window.ZTermHarmonyIme && window.ZTermHarmonyIme.onDelete(2)',
    'window.ZTermHarmonyIme && window.ZTermHarmonyIme.onEnter()',
  ]);
  keyboard.hide();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.includes('hideTextInput'));
  assert.ok(calls.includes('stopInputSession'));
  assert.equal(events.size, 0);
});

test('KeyboardBridge showRemoteIme re-attaches IMF on every trigger, preferring attachWithUIContext and falling back to attach', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge);
  const js = transpileKeyboardBridge(bridge);
  const calls = [];
  const controller = {
    async showTextInput() { calls.push('showTextInput'); throw new Error('ArkWeb editor unbound'); },
    async attach(showKeyboard, _config, reason) { calls.push(['attach', showKeyboard, reason]); },
    async attachWithUIContext(uiContext, config, options) {
      calls.push(['attachWithUIContext', uiContext.id, config.inputAttribute.textInputType, options.showKeyboard, options.requestKeyboardReason]);
    },
    async hideTextInput() { calls.push('hideTextInput'); },
    async stopInputSession() { calls.push('stopInputSession'); },
    on() {},
    off() {},
  };
  const attachCalls = () => calls.filter((call) => Array.isArray(call));
  const keyboard = vm.runInNewContext('new (' + js + ')()', {
    decideHarmonyKeyboardShowAction: fileAndShellPolicy.decideHarmonyKeyboardShowAction,
    inputMethod: {
      RequestKeyboardReason: { TOUCH: 2 },
      TextInputType: { TEXT: 0 },
      EnterKeyType: { SEND: 4 },
      getController() { return controller; },
    },
    hilog: {
      info() {},
      error(domain, tag, fmt, msg) { throw new Error(`unexpected hilog ${fmt}: ${msg}`); },
    },
    setTimeout,
  });
  keyboard.bind(() => {}, { id: 'ctx-1' });
  keyboard.showRemoteIme();
  await waitFor(() => attachCalls().length === 1, 'first attachWithUIContext');
  keyboard.showRemoteIme();
  await waitFor(() => attachCalls().length === 2, 'second attachWithUIContext');
  assert.deepEqual(attachCalls(), [
    ['attachWithUIContext', 'ctx-1', 0, true, 2],
    ['attachWithUIContext', 'ctx-1', 0, true, 2],
  ]);

  calls.length = 0;
  keyboard.bind(() => {});
  keyboard.showRemoteIme();
  await waitFor(() => attachCalls().length === 1, 'attach fallback without uiContext');
  assert.deepEqual(attachCalls(), [['attach', true, 2]]);

  // When attachWithUIContext throws, attachNativeSession falls back to attach().
  calls.length = 0;
  controller.attachWithUIContext = async () => {
    calls.push('attachWithUIContext-failed');
    throw new Error('uiContext unavailable');
  };
  keyboard.bind(() => {}, { id: 'ctx-fail' });
  keyboard.showRemoteIme();
  await waitFor(() => attachCalls().length === 1, 'attach fallback after uiContext failure');
  assert.deepEqual(attachCalls(), [['attach', true, 2]]);

  // Stale nativeAttached session is detached before show() triggers ArkWeb IMF, and benign detached hide errors are suppressed.
  calls.length = 0;
  controller.showTextInput = async (reason) => { calls.push(['showTextInput', reason]); };
  keyboard.show();
  await waitFor(() => calls.some((call) => Array.isArray(call) && call[0] === 'showTextInput'), 'show() preferred bound editor path');
  assert.equal(calls[0], 'stopInputSession');
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'showTextInput' && call[1] === 2));

  controller.hideTextInput = async () => { throw new Error('input method client detached. need to be attached first!'); };
  calls.length = 0;
  keyboard.hide();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
});

test('KeyboardBridge showRemoteIme prefers ArkWeb showTextInput and retries once without attaching IMF when the editor is bound', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge);
  const js = transpileKeyboardBridge(bridge);
  const calls = [];
  let keyboard;
  const controller = {
    async showTextInput(reason) {
      calls.push(['showTextInput', reason]);
      keyboard.updateKeyboardHeight(320);
    },
    async attach() { calls.push('attach'); },
    async hideTextInput() { calls.push('hideTextInput'); },
    async stopInputSession() { calls.push('stopInputSession'); },
    on() {},
    off() {},
  };
  keyboard = vm.runInNewContext('new (' + js + ')()', {
    decideHarmonyKeyboardShowAction: fileAndShellPolicy.decideHarmonyKeyboardShowAction,
    inputMethod: {
      RequestKeyboardReason: { TOUCH: 2 },
      TextInputType: { TEXT: 0 },
      EnterKeyType: { SEND: 4 },
      getController() { return controller; },
    },
    hilog: { info() {}, error(domain, tag, fmt, msg) { throw new Error(`unexpected hilog ${fmt}: ${msg}`); } },
    setTimeout,
  });
  keyboard.bind(() => {}, { id: 'ctx-1' });
  keyboard.showRemoteIme();
  await waitFor(() => calls.length === 2, 'primary showTextInput + delayed retry');
  assert.deepEqual(calls, [['showTextInput', 2], ['showTextInput', 2]]);
});

test('KeyboardBridge showRemoteIme falls back to native IMF attach when showTextInput resolves silently with zero keyboard height', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge);
  const js = transpileKeyboardBridge(bridge);
  const calls = [];
  const controller = {
    async showTextInput(reason) {
      calls.push(['showTextInput', reason]);
    },
    async attachWithUIContext(uiContext, config, options) {
      calls.push(['attachWithUIContext', uiContext.id, config.inputAttribute.textInputType, options.showKeyboard, options.requestKeyboardReason]);
    },
    async attach(showKeyboard, _config, reason) { calls.push(['attach', showKeyboard, reason]); },
    async hideTextInput() { calls.push('hideTextInput'); },
    async stopInputSession() { calls.push('stopInputSession'); },
    on() {},
    off() {},
  };
  const keyboard = vm.runInNewContext('new (' + js + ')()', {
    decideHarmonyKeyboardShowAction: fileAndShellPolicy.decideHarmonyKeyboardShowAction,
    inputMethod: {
      RequestKeyboardReason: { TOUCH: 2 },
      TextInputType: { TEXT: 0 },
      EnterKeyType: { SEND: 4 },
      getController() { return controller; },
    },
    hilog: { info() {}, error(domain, tag, fmt, msg) { throw new Error(`unexpected hilog ${fmt}: ${msg}`); } },
    setTimeout,
  });
  keyboard.bind(() => {}, { id: 'ctx-silent' });
  keyboard.showRemoteIme();
  await waitFor(() => calls.some((call) => Array.isArray(call) && call[0] === 'attachWithUIContext'), 'fallback attachWithUIContext after silent no-op');
  await waitFor(() => calls.filter((call) => Array.isArray(call) && call[0] === 'showTextInput').length >= 3, 'post-attach showTextInput');
  assert.ok(calls.some((call) => Array.isArray(call) && call[0] === 'attachWithUIContext' && call[1] === 'ctx-silent'));
});

test('KeyboardBridge generation guard cancels stale show() and hide() before they detach a newer showRemoteIme() session', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge);
  const js = transpileKeyboardBridge(bridge);
  const calls = [];
  let resolveSlowAttach;
  let attachCalls = 0;
  const controller = {
    async showTextInput() { calls.push('showTextInput'); throw new Error('ArkWeb editor unbound'); },
    async attach(showKeyboard) {
      attachCalls += 1;
      calls.push(['attach', attachCalls, showKeyboard]);
      if (attachCalls === 1) {
        await new Promise((resolve) => { resolveSlowAttach = resolve; });
      }
    },
    async hideTextInput() { calls.push('hideTextInput'); },
    async stopInputSession() { calls.push('stopInputSession'); },
    on() {},
    off() {},
  };
  const keyboard = vm.runInNewContext('new (' + js + ')()', {
    decideHarmonyKeyboardShowAction: fileAndShellPolicy.decideHarmonyKeyboardShowAction,
    inputMethod: {
      RequestKeyboardReason: { TOUCH: 2 },
      TextInputType: { TEXT: 0 },
      EnterKeyType: { SEND: 4 },
      getController() { return controller; },
    },
    hilog: {
      info() {},
      warn() {},
      error(domain, tag, fmt, msg) { throw new Error(`unexpected hilog ${fmt}: ${msg}`); },
    },
    setTimeout,
  });
  keyboard.bind(() => {});

  // Start a slow showRemoteIme(), wait until native attach is in flight, then hide() before it resolves.
  keyboard.showRemoteIme();
  await waitFor(() => typeof resolveSlowAttach === 'function', 'slow attach start');
  keyboard.hide();
  resolveSlowAttach();
  await waitFor(() => calls.includes('stopInputSession'), 'stale attach cleanup');
  assert.deepEqual(calls, [
    'showTextInput',
    'showTextInput',
    ['attach', 1, true],
    'hideTextInput',
    'stopInputSession',
  ]);

  // Verify the HarmonyOS JS dispatch wrapper warns instead of silently swallowing errors.
  assert.match(source, /Harmony IME JS dispatch failed:/);
});

test('KeyboardBridge commits streaming voice setPreviewText once on finishTextPreview, dedupes insertText, and handles preview deleteLeft and shadow cursor', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge);
  const js = transpileKeyboardBridge(bridge);
  const scripts = [];
  const events = new Map();
  const controller = {
    async showTextInput() { throw new Error('ArkWeb editor unbound'); },
    async attach() {},
    async hideTextInput() {},
    async stopInputSession() {},
    on(name, cb) { events.set(name, cb); },
    off(name, cb) { if (events.get(name) === cb) events.delete(name); },
  };
  const keyboard = vm.runInNewContext('new (' + js + ')()', {
    decideHarmonyKeyboardShowAction: fileAndShellPolicy.decideHarmonyKeyboardShowAction,
    inputMethod: {
      RequestKeyboardReason: { TOUCH: 2 },
      TextInputType: { TEXT: 0 },
      EnterKeyType: { SEND: 4 },
      getController() { return controller; },
    },
    hilog: {
      info() {},
      warn() {},
      error(domain, tag, fmt, msg) { throw new Error(`unexpected hilog ${fmt}: ${msg}`); },
    },
    setTimeout,
  });
  keyboard.bind((script) => scripts.push(script));
  keyboard.showRemoteIme();
  await waitFor(() => events.has('setPreviewText'), 'native preview listeners');

  // Streaming voice dictation updates preview text incrementally without emitting remote onText.
  events.get('setPreviewText')('你', { start: -1, end: -1 });
  events.get('setPreviewText')('你好', { start: -1, end: -1 });
  events.get('setPreviewText')('你好世界', { start: -1, end: -1 });
  assert.equal(events.get('getTextIndexAtCursor')(), 4);
  assert.equal(events.get('getLeftTextOfCursor')(2), '世界');
  assert.equal(events.get('getRightTextOfCursor')(2), '');
  assert.deepEqual(scripts, []);

  // Deleting inside active preview consumes preview characters without remote Backspace.
  events.get('deleteLeft')(2);
  assert.equal(events.get('getTextIndexAtCursor')(), 2);
  assert.equal(events.get('getLeftTextOfCursor')(10), '你好');
  assert.deepEqual(scripts, []);

  // Final preview commits exactly once; immediate duplicate insertText is suppressed.
  events.get('setPreviewText')('你好鸿蒙', { start: -1, end: -1 });
  events.get('finishTextPreview')();
  events.get('insertText')('你好鸿蒙');
  assert.deepEqual(scripts, [
    'window.ZTermHarmonyIme && window.ZTermHarmonyIme.onText("你好鸿蒙")',
  ]);
  assert.equal(events.get('getTextIndexAtCursor')(), 4);
  assert.equal(events.get('getLeftTextOfCursor')(4), '你好鸿蒙');

  // Suffix replacement preview deletes the replaced shadow suffix before committing replacement.
  scripts.length = 0;
  events.get('setPreviewText')('世界', { start: 2, end: 4 });
  events.get('finishTextPreview')();
  assert.deepEqual(scripts, [
    'window.ZTermHarmonyIme && window.ZTermHarmonyIme.onDelete(2)',
    'window.ZTermHarmonyIme && window.ZTermHarmonyIme.onText("世界")',
  ]);
  assert.equal(events.get('getLeftTextOfCursor')(4), '你好世界');

  // Cleanup clears listeners and resets shadow cursor buffer.
  keyboard.hide();
  await waitFor(() => events.size === 0, 'listener cleanup');
});

test('native page show and ability foreground explicitly notify the Web foreground recovery owner with dedupe', () => {
  const notifyMethod = source.match(/  private notifyForegroundResume\(\): void \{[\s\S]*?\n  \}/)?.[0];
  const abilityChangedMethod = source.match(/  private onAbilityForegroundChanged\(\): void \{[\s\S]*?\n  \}/)?.[0];
  const pageShowMethod = source.match(/  onPageShow\(\): void \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(notifyMethod && abilityChangedMethod && pageShowMethod, 'the entry page must handle native foreground resume');
  const js = [
    notifyMethod.replace('private notifyForegroundResume(): void', 'notifyForegroundResume()'),
    abilityChangedMethod.replace('private onAbilityForegroundChanged(): void', 'onAbilityForegroundChanged()'),
    pageShowMethod.replace('onPageShow(): void', 'onPageShow()'),
  ].join('\n').replace(/: Error/g, '');
  let now = 1000;
  const page = vm.runInNewContext(`new (class Page { ${js} })()`, {
    NATIVE_FOREGROUND_RESUME_SCRIPT:
      'window.ZTermNativeLifecycle.notifyForegroundResume()',
    Date: { now: () => now },
  });
  const calls = [];
  page.controllerAttached = true;
  page.abilityInForeground = true;
  page.lastResumeNotifiedAt = 0;
  page.controller = {
    onActive() { calls.push('active'); },
    runJavaScript(script) { calls.push(script); return Promise.resolve(''); },
  };

  page.onPageShow();
  // Immediate duplicate from onForeground should dedupe.
  page.onAbilityForegroundChanged();
  assert.deepEqual(calls, [
    'active',
    'window.ZTermNativeLifecycle.notifyForegroundResume()',
  ]);

  // Later ability foreground triggers a fresh notify.
  now += 500;
  page.onAbilityForegroundChanged();
  assert.deepEqual(calls, [
    'active',
    'window.ZTermNativeLifecycle.notifyForegroundResume()',
    'active',
    'window.ZTermNativeLifecycle.notifyForegroundResume()',
  ]);

  assert.match(source, /@StorageProp\('ztermAbilityForegroundEpoch'\) @Watch\('onAbilityForegroundChanged'\)/);
  assert.match(ability, /onForeground\(\): void[\s\S]*ABILITY_FOREGROUND_EPOCH_KEY/);
  assert.match(ability, /onBackground\(\): void[\s\S]*ABILITY_IN_FOREGROUND_KEY, false/);
  assert.match(source, /NATIVE_FOREGROUND_RESUME_SCRIPT[\s\S]*ZTermNativeLifecycle\.notifyForegroundResume/);
});

test('native window preserves SDK non-immersive layout without duplicate insets', () => {
  assert.match(ability, /loadContent\('pages\/Index'/);
  assert.doesNotMatch(ability, /setWindowLayoutFullScreen\(true\)|setWindowSystemBarEnable|setWindowAvoidArea|runJavaScript/);
});

test('Harmony entry supports App Continuation, desktop orientation, and forwards window resize to ArkWeb', async () => {
  const moduleJson5 = await readFile(new URL('../../entry/src/main/module.json5', import.meta.url), 'utf8');
  const parsedModule = JSON.parse(moduleJson5);
  assert.equal(parsedModule.module.abilities[0].continuable, true);
  assert.equal(parsedModule.module.abilities[0].orientation, 'follow_desktop');
  assert.deepEqual(parsedModule.module.abilities[0].supportWindowMode, ['fullscreen', 'split', 'floating']);
  assert.equal(parsedModule.module.abilities[0].preferMultiWindowOrientation, 'landscape_auto');
  assert.deepEqual(parsedModule.module.abilities[0].backgroundModes, ['dataTransfer', 'multiDeviceConnection']);

  assert.match(ability, /setMissionContinueState\(AbilityConstant\.ContinueState\.ACTIVE\)/);
  assert.match(ability, /onContinue\(wantParam: Record<string, Object>\): AbilityConstant\.OnContinueResult/);
  assert.match(ability, /restoreWindowStage\(new LocalStorage\(\)\)/);
  assert.match(ability, /onWindowStageRestore\(windowStage: window\.WindowStage\)/);
  assert.match(ability, /setPreferredOrientation\(window\.Orientation\.FOLLOW_DESKTOP\)/);
  assert.match(ability, /enableLandscapeMultiWindow\(\)/);

  assert.match(source, /registerJavaScriptProxy\(this\.continuation, 'ZTermHarmonyContinuation', \['publishSnapshot', 'consumePending', 'getDeviceProfileJson'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermHarmonyContinuation'\)/);
  assert.match(source, /registerJavaScriptProxy\(this\.orientation, 'ZTermHarmonyOrientation', \['setOrientation'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermHarmonyOrientation'\)/);
  assert.match(source, /registerJavaScriptProxy\(this\.fileBridge, 'ZTermHarmonyFileBridge', \['saveFileBase64', 'openOrShareFile'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermHarmonyFileBridge'\)/);
  assert.match(source, /window\.Orientation\.LANDSCAPE[\s\S]*window\.Orientation\.PORTRAIT[\s\S]*window\.Orientation\.FOLLOW_DESKTOP/);
  assert.match(source, /win\.on\('windowSizeChange', this\.onWindowSizeChange\)/);
  assert.match(source, /win\.on\('windowStatusChange', this\.onWindowStatusChange\)/);
  assert.match(source, /\.onPageEnd\(\(\) => \{/);
  assert.match(source, /this\.appWindow\?\.off\('windowSizeChange', this\.onWindowSizeChange\)/);
  assert.match(source, /this\.appWindow\?\.off\('windowStatusChange', this\.onWindowStatusChange\)/);
  assert.match(source, /window\.dispatchEvent\(new Event\('resize'\)\)/);
  assert.match(source, /zterm-harmony-device-profile/);
  assert.match(source, /zterm-harmony-continuation/);
  assert.match(source, /\.enableWebAVSession\(false\)/);
  assert.match(source, /\.mediaOptions\(\{ resumeInterval: 0, audioExclusive: false, audioSessionType: AudioSessionType\.AMBIENT \}\)/);
  assert.match(source, /mediaSession\.metadata = null/);
  assert.match(source, /mediaSession\.playbackState = 'none'/);
  assert.match(ability, /wantConstant\.Params\.SUPPORT_CONTINUE_PAGE_STACK_KEY\] = false/);
  assert.match(ability, /deviceInfo\.deviceType/);
});

test('HarmonyFileBridge saves collision-free base64 files and opens/shares with viewData fallback', async () => {
  const fileBridgeSource = await readFile(
    new URL('../../entry/src/main/ets/files/HarmonyFileBridge.ets', import.meta.url),
    'utf8',
  );
  const stripped = transpileArkTs(fileBridgeSource.replace(/export class /g, 'class '));

  const files = new Map();
  const existingDirs = new Set();
  const startedWants = [];
  const shareCalls = [];
  let failShareKit = false;

  const fileIo = {
    OpenMode: { CREATE: 1, READ_WRITE: 2, TRUNC: 4 },
    accessSync(dir) { return existingDirs.has(dir); },
    mkdirSync(dir) { existingDirs.add(dir); },
    listFileSync(dir) {
      const prefix = `${dir}/`;
      return [...files.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
    },
    openSync(path) { files.set(path, new Uint8Array(0)); return { fd: path }; },
    writeSync(fd, buf) { files.set(fd, new Uint8Array(buf)); },
    closeSync() {},
    statSync(path) {
      if (!files.has(path)) throw new Error('ENOENT');
      return { size: files.get(path).byteLength };
    },
  };
  const util = {
    Base64Helper: class {
      decodeSync(b64) { return new Uint8Array(Buffer.from(b64, 'base64')); }
    },
  };
  const fileUri = {
    getUriFromPath(p) { return `file://app${p}`; },
  };
  const uniformTypeDescriptor = {
    UniformDataType: { GENERAL_FILE: 'general.file' },
    getUniformDataTypeByMIMEType() { return 'com.adobe.pdf'; },
    getUniformDataTypeByFilenameExtension() { return 'general.plain-text'; },
  };
  const systemShare = {
    SelectionMode: { SINGLE: 0 },
    SharePreviewMode: { DEFAULT: 0 },
    SharedData: class { constructor(data) { this.data = data; } },
    ShareController: class {
      constructor(sharedData) { this.sharedData = sharedData; }
      show(_ctx, opts) {
        if (failShareKit) throw new Error('ShareKit unavailable');
        shareCalls.push({ data: this.sharedData.data, opts });
        return Promise.resolve();
      }
    },
  };
  const wantConstant = { Flags: { FLAG_AUTH_READ_URI_PERMISSION: 1 } };
  const hilog = { info() {}, warn() {}, error() {} };
  const context = {
    filesDir: '/data/storage/el2/base/haps/entry/files',
    startAbility(want) { startedWants.push(want); return Promise.resolve(); },
  };

  const bridge = vm.runInNewContext(`${stripped}; new HarmonyFileBridge(context);`, {
    ...fileAndShellPolicy,
    context,
    fileIo,
    fileUri,
    util,
    uniformTypeDescriptor,
    systemShare,
    wantConstant,
    hilog,
  });

  const saved1 = JSON.parse(bridge.saveFileBase64('../report.pdf', Buffer.from('one').toString('base64'), 'application/pdf'));
  assert.equal(saved1.ok, true);
  assert.equal(saved1.fileName, 'report.pdf');
  assert.equal(saved1.path, '/data/storage/el2/base/haps/entry/files/downloads/report.pdf');

  const saved2 = JSON.parse(bridge.saveFileBase64('REPORT.pdf', Buffer.from('two').toString('base64'), 'application/pdf'));
  assert.equal(saved2.ok, true);
  assert.equal(saved2.fileName, 'REPORT (2).pdf');
  assert.equal(Buffer.from(files.get(saved1.path)).toString('utf8'), 'one');
  assert.equal(Buffer.from(files.get(saved2.path)).toString('utf8'), 'two');

  const noExt1 = JSON.parse(bridge.saveFileBase64('README', Buffer.from('a').toString('base64'), 'text/plain'));
  const noExt2 = JSON.parse(bridge.saveFileBase64('README', Buffer.from('b').toString('base64'), 'text/plain'));
  assert.equal(noExt1.fileName, 'README');
  assert.equal(noExt2.fileName, 'README (2)');

  // Share mode uses ShareKit when available.
  const shareOk = JSON.parse(bridge.openOrShareFile(saved1.path, 'application/pdf', 'share'));
  assert.equal(shareOk.ok, true);
  assert.equal(shareCalls.length, 1);
  assert.equal(shareCalls[0].data.uri, `file://app${saved1.path}`);
  assert.equal(startedWants.length, 0);

  // Share mode falls back to ohos.want.action.viewData if ShareKit throws.
  failShareKit = true;
  const shareFallback = JSON.parse(bridge.openOrShareFile(saved1.path, 'application/pdf', 'share'));
  assert.equal(shareFallback.ok, true);
  assert.equal(startedWants.length, 1);
  assert.equal(startedWants[0].action, 'ohos.want.action.viewData');
  assert.equal(startedWants[0].uri, `file://app${saved1.path}`);

  // Open mode launches ohos.want.action.viewData directly.
  const openRes = JSON.parse(bridge.openOrShareFile(saved2.path, 'application/pdf', 'open'));
  assert.equal(openRes.ok, true);
  assert.equal(startedWants.length, 2);
  assert.equal(startedWants[1].uri, `file://app${saved2.path}`);

  // Missing file returns explicit error.
  const missingRes = JSON.parse(bridge.openOrShareFile('/does/not/exist.pdf', 'application/pdf', 'open'));
  assert.equal(missingRes.ok, false);
});

test('KeyboardBridge preserves live native IMF session when keyboard is visible and detaches when dismissed', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge);
  const js = transpileKeyboardBridge(bridge);
  const calls = [];
  const events = new Map();
  const controller = {
    async showTextInput(reason) { calls.push(['showTextInput', reason]); },
    async attachWithUIContext() { calls.push('attachWithUIContext'); },
    async attach() { calls.push('attach'); },
    async hideTextInput() { calls.push('hideTextInput'); },
    async stopInputSession() { calls.push('stopInputSession'); },
    on(name, cb) { events.set(name, cb); },
    off(name, cb) { if (events.get(name) === cb) events.delete(name); },
  };
  const keyboard = vm.runInNewContext('new (' + js + ')()', {
    decideHarmonyKeyboardShowAction: fileAndShellPolicy.decideHarmonyKeyboardShowAction,
    inputMethod: {
      RequestKeyboardReason: { TOUCH: 2 },
      TextInputType: { TEXT: 0 },
      EnterKeyType: { SEND: 4 },
      getController() { return controller; },
    },
    hilog: { info() {}, error(domain, tag, fmt, msg) { throw new Error(`unexpected hilog ${fmt}: ${msg}`); } },
    setTimeout,
  });
  keyboard.bind(() => {}, { id: 'ctx-keep' });
  keyboard.showRemoteIme();
  await waitFor(() => calls.includes('attachWithUIContext'), 'initial native attach');
  keyboard.updateKeyboardHeight(320);
  calls.length = 0;
  keyboard.showRemoteIme();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.includes('stopInputSession'), false);
  assert.ok(events.has('insertText'));

  // Dismissing the soft keyboard clears the stale native IMF session.
  keyboard.updateKeyboardHeight(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.includes('stopInputSession'));
  assert.equal(events.size, 0);
});

test('Index wires onRenderExited recovery, cached NetworkBridge IPC, and deferred foreground OTA check', () => {
  assert.match(source, /\.onRenderExited\(/);
  assert.match(source, /decideRenderExitedRecoveryAction\(/);
  assert.match(source, /pendingRenderRecovery/);
  assert.match(source, /cachedAddressesJson/);
  assert.match(source, /foregroundOtaTimerId/);
});
