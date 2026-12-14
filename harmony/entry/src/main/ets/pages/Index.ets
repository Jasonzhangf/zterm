import { webview } from '@kit.ArkWeb';
import { inputMethod } from '@kit.IMEKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { common, wantAgent } from '@kit.AbilityKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { SystemBarsBridge } from '../theme/SystemBarsBridge';

// ArkWeb gives resource:// documents an opaque origin, so module scripts
// cannot load. Serve only the bundled Vite files under one local origin.
const APP_ORIGIN = 'http://zterm.localhost/';
// ArkWeb compares the canonical URL port. HTTP's default port is empty.
const LOCAL_APP_PERMISSION =
  '{"javascriptProxyPermission":{"urlPermissionList":[{"scheme":"http","host":"zterm.localhost","port":"","path":"/index.html"}]}}';
// Adapt the existing Web notification, after its owner has written the CSS
// palette. This is a production bridge, not a second theme or storage owner.
const SYSTEM_BARS_SCRIPT = `
if (location.origin === 'http://zterm.localhost' && window === window.top) {
  window.ZTermSystemBars = {
    setLight(light) {
      const style = getComputedStyle(document.documentElement);
      window.ZTermHarmonySystemBars.applyTheme(light,
        style.getPropertyValue('--zterm-settings-background').trim(),
        style.getPropertyValue('--zterm-settings-text').trim());
    }
  };
}
`;
const NATIVE_FOREGROUND_RESUME_SCRIPT =
  'window.ZTermNativeLifecycle.notifyForegroundResume()';
const CONTENT_TYPES: Record<string, string> = {
  'html': 'text/html', 'js': 'text/javascript', 'css': 'text/css', 'png': 'image/png',
  'svg': 'image/svg+xml', 'wasm': 'application/wasm', 'woff2': 'font/woff2'
};

function localResource(url: string): WebResourceResponse | null {
  if (!url.startsWith(APP_ORIGIN)) {
    return null;
  }
  const path = url.slice(APP_ORIGIN.length).split(/[?#]/)[0];
  const mime = CONTENT_TYPES[path.slice(path.lastIndexOf('.') + 1)];
  const response = new WebResourceResponse();
  if (!mime || !/^(index\.html|assets\/[\w-]+\.[a-z0-9]+)$/.test(path)) {
    response.setResponseCode(404);
    response.setReasonMessage('Not Found');
    response.setResponseData('');
    return response;
  }
  response.setResponseCode(200);
  response.setReasonMessage('OK');
  response.setResponseMimeType(mime);
  response.setResponseData($rawfile('web/' + path));
  return response;
}

// ArkWeb owns the focused editor, composition and keyboard avoidance. A tap
// on an already focused editor can arrive without another DOM focus event.
class KeyboardBridge {
  hide(): void {
    inputMethod.getController().hideTextInput().catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot hide ArkWeb keyboard: %{public}s', error.message);
    });
  }

  show(): void {
    this.showForEditor().catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot show ArkWeb keyboard: %{public}s', error.message);
    });
  }

  private async showForEditor(): Promise<void> {
    await inputMethod.getController().showTextInput(inputMethod.RequestKeyboardReason.TOUCH);
  }
}

class ConnectionTask {
  private running: boolean = false;
  private pending: Promise<void> = Promise.resolve();
  private context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  setRequired(required: boolean): void {
    if (typeof required !== 'boolean') return;
    this.pending = this.pending.then(async () => {
      if (required === this.running) return;
      if (required) {
        const agent = await wantAgent.getWantAgent({
          wants: [{ bundleName: this.context.abilityInfo.bundleName, abilityName: this.context.abilityInfo.name }],
          operationType: wantAgent.OperationType.START_ABILITY,
          requestCode: 0,
          wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
        });
        await backgroundTaskManager.startBackgroundRunning(this.context,
          backgroundTaskManager.BackgroundMode.MULTI_DEVICE_CONNECTION, agent);
      } else {
        await backgroundTaskManager.stopBackgroundRunning(this.context);
      }
      this.running = required;
      hilog.info(0x0000, 'ZTerm', 'Connection task active=%{public}s', String(required));
    }).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Connection task failed: %{public}s', error.message);
    });
  }
}

@Entry
@Component
struct Index {
  private controller: webview.WebviewController = new webview.WebviewController();
  private controllerAttached: boolean = false;
  private keyboard: KeyboardBridge = new KeyboardBridge();
  private connectionTask: ConnectionTask = new ConnectionTask(this.getUIContext().getHostContext() as common.UIAbilityContext);
  @State private themeBackground: string = 'transparent';
  private systemBars: SystemBarsBridge = new SystemBarsBridge(async (light: boolean, background: string, foreground: string) => {
    const name = this.getUIContext().getWindowName();
    if (!name) {
      throw new Error('Theme update requires the current ArkUI window');
    }
    const target = window.findWindow(name);
    // Non-immersive layout keeps the system's insets. Apply the system bars
    // first, then paint the window behind the bottom navigation indicator.
    await target.setWindowSystemBarProperties({
      statusBarColor: background,
      navigationBarColor: background,
      statusBarContentColor: foreground,
      navigationBarContentColor: foreground,
      isStatusBarLightIcon: !light,
      isNavigationBarLightIcon: !light,
      enableStatusBarAnimation: false,
      enableNavigationBarAnimation: false
    });
    target.setWindowBackgroundColor(background);
    this.themeBackground = background;
  }, (message: string) => {
    hilog.error(0x0000, 'ZTerm', 'Cannot apply system bar theme: %{public}s', message);
  });

  onPageShow(): void {
    if (!this.controllerAttached) return;
    this.controller.onActive();
    this.controller.runJavaScript(NATIVE_FOREGROUND_RESUME_SCRIPT).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot notify Web foreground recovery: %{public}s', error.message);
    });
  }

  onPageHide(): void {
    if (this.controllerAttached) this.controller.onInactive();
  }

  aboutToDisappear(): void {
    if (this.controllerAttached) {
      this.connectionTask.setRequired(false);
      this.controller.deleteJavaScriptRegister('ZTermConnectionTask');
      this.controller.deleteJavaScriptRegister('ZTermHarmonyKeyboard');
      this.controller.deleteJavaScriptRegister('ZTermHarmonySystemBars');
      this.controllerAttached = false;
    }
  }

  // Controller history is the only history owner. Before attachment or at the
  // root, let the system perform its normal Back action.
  onBackPress(): boolean {
    if (!this.controllerAttached || !this.controller.accessBackward()) {
      return false;
    }
    this.controller.backward();
    return true;
  }

  build() {
    Column() {
      Web({ src: APP_ORIGIN + 'index.html', controller: this.controller })
        // The SDK documents null for pass-through but omits it from the callback type.
        .onInterceptRequest((event) => localResource(event.request.getRequestUrl())!)
        .onControllerAttached(() => {
          this.controllerAttached = true;
          this.controller.registerJavaScriptProxy(this.connectionTask, 'ZTermConnectionTask', ['setRequired'], [], LOCAL_APP_PERMISSION);
          this.controller.registerJavaScriptProxy(this.keyboard, 'ZTermHarmonyKeyboard', ['show', 'hide'], [], LOCAL_APP_PERMISSION);
        })
        .javaScriptProxy({
          object: this.systemBars,
          name: 'ZTermHarmonySystemBars',
          methodList: ['applyTheme'],
          controller: this.controller,
          permission: LOCAL_APP_PERMISSION
        })
        .javaScriptOnDocumentStart([{ script: SYSTEM_BARS_SCRIPT, scriptRules: ['http://zterm.localhost'] }])
        // This is ArkWeb's default: resize both viewports. The existing Web
        // viewport owner handles layout; do not add native IME offsets/focus.
        .keyboardAvoidMode(WebKeyboardAvoidMode.RESIZE_CONTENT)
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .fileAccess(false)
        .onlineImageAccess(true)
        .mixedMode(MixedMode.None)
        .backgroundColor(this.themeBackground)
        .width('100%')
        .height('100%')
    }
    .width('100%')
    .height('100%')
    .backgroundColor(this.themeBackground)
  }
}
