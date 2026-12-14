import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const source = await readFile(new URL('../../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const ability = await readFile(new URL('../../entry/src/main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8');

// ArkUI rendering requires a device. Execute the actual Back handler separately
// to verify forwarding and zero side effects before controller attachment.
function backHandler(controller, attached) {
  const method = source.match(/  onBackPress\(\): boolean \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(method, 'the entry page must handle system Back');
  const js = method.replace('onBackPress(): boolean', 'onBackPress()');
  const page = vm.runInNewContext(`new (class Page { ${js} })()`);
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
  assert.doesNotMatch(source, /requestFocus|loadUrl|loadData|expandSafeArea|keyboardHeight|translate\(/);
  assert.match(source, /registerJavaScriptProxy\(this.connectionTask, 'ZTermConnectionTask', \['setRequired'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /registerJavaScriptProxy\(this.keyboard, 'ZTermHarmonyKeyboard', \['show', 'hide'\], \[\], LOCAL_APP_PERMISSION\)/);
  assert.match(source, /inputMethod\.getController\(\)\.hideTextInput\(\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermHarmonyKeyboard'\)/);
  assert.match(source, /deleteJavaScriptRegister\('ZTermConnectionTask'\)/);
  assert.match(source, /name: 'ZTermHarmonySystemBars'/);
  assert.match(source, /methodList: \['applyTheme'\]/);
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

test('user taps ask the system to show the keyboard for the existing ArkWeb editor on every request', async () => {
  const bridge = source.match(/class KeyboardBridge \{[\s\S]*?\n\}/)?.[0];
  assert.ok(bridge, 'the local document needs a native IME request bridge');
  const calls = [];
  const errors = [];
  const inputMethod = {
    RequestKeyboardReason: { TOUCH: 2 },
    getController() {
      return { async showTextInput(reason) { calls.push(reason); } };
    },
  };
  const js = bridge.replace(/private async/g, 'async').replace(/: (?:Promise<void>|void|Error)/g, '');
  const keyboard = vm.runInNewContext('new (' + js + ')()', {
    inputMethod,
    hilog: { error(...args) { errors.push(args.at(-1)); } },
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

test('native page show explicitly notifies the Web foreground recovery owner', () => {
  const method = source.match(/  onPageShow\(\): void \{[\s\S]*?\n  \}/)?.[0];
  assert.ok(method, 'the entry page must handle native page show');
  const js = method.replace('onPageShow(): void', 'onPageShow()').replace(/: Error/g, '');
  const page = vm.runInNewContext(`new (class Page { ${js} })()`, {
    NATIVE_FOREGROUND_RESUME_SCRIPT:
      'window.ZTermNativeLifecycle.notifyForegroundResume()',
  });
  const calls = [];
  page.controllerAttached = true;
  page.controller = {
    onActive() { calls.push('active'); },
    runJavaScript(script) { calls.push(script); return Promise.resolve(''); },
  };

  page.onPageShow();

  assert.deepEqual(calls, [
    'active',
    'window.ZTermNativeLifecycle.notifyForegroundResume()',
  ]);
  assert.match(source, /NATIVE_FOREGROUND_RESUME_SCRIPT[\s\S]*ZTermNativeLifecycle\.notifyForegroundResume/);
});

test('native window preserves SDK non-immersive layout without duplicate insets', () => {
  assert.match(ability, /loadContent\('pages\/Index'/);
  assert.doesNotMatch(ability, /setWindowLayoutFullScreen\(true\)|setWindowSystemBarEnable|setWindowAvoidArea|runJavaScript/);
});
