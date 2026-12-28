import { AbilityConstant, UIAbility, Want, wantConstant } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  ABILITY_IN_FOREGROUND_KEY,
  backgroundConnectionTaskCoordinator,
} from '../policy/BackgroundConnectionTaskCoordinator';

const CONTINUATION_STATE_KEY = 'ztermContinuationState';
const PENDING_CONTINUATION_KEY = 'ztermPendingContinuation';
const CONTINUATION_PARAM_KEY = 'ztermContinuation';
const CONTINUATION_EPOCH_KEY = 'ztermContinuationEpoch';
const CONTINUATION_SOURCE_DEVICE_KEY = 'ztermContinuationSourceDevice';
const ABILITY_FOREGROUND_EPOCH_KEY = 'ztermAbilityForegroundEpoch';

function storeIncomingContinuation(want: Want, launchParam: AbilityConstant.LaunchParam): void {
  if (launchParam.launchReason !== AbilityConstant.LaunchReason.CONTINUATION) {
    return;
  }
  const raw = want.parameters?.[CONTINUATION_PARAM_KEY];
  if (typeof raw === 'string' && raw.length > 0) {
    const sourceDevice = want.parameters?.[CONTINUATION_SOURCE_DEVICE_KEY];
    const sourceLabel = typeof sourceDevice === 'string' && sourceDevice.length > 0 ? sourceDevice : 'unknown';
    AppStorage.setOrCreate(CONTINUATION_SOURCE_DEVICE_KEY, sourceLabel);
    AppStorage.setOrCreate(PENDING_CONTINUATION_KEY, raw);
    const prevEpoch = AppStorage.get<number>(CONTINUATION_EPOCH_KEY) ?? 0;
    AppStorage.setOrCreate(CONTINUATION_EPOCH_KEY, prevEpoch + 1);
    hilog.info(0x0000, 'ZTerm', 'Continuation received from %{public}s to %{public}s', sourceLabel, deviceInfo.deviceType);
  }
}

export default class EntryAbility extends UIAbility {
  onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    this.context.setMissionContinueState(AbilityConstant.ContinueState.ACTIVE).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot activate continuation state: %{public}s', error.message);
    });
    storeIncomingContinuation(want, launchParam);
    if (launchParam.launchReason === AbilityConstant.LaunchReason.CONTINUATION) {
      this.context.restoreWindowStage(new LocalStorage());
    }
  }

  onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    this.context.setMissionContinueState(AbilityConstant.ContinueState.ACTIVE).catch((error: Error) => {
      hilog.error(0x0000, 'ZTerm', 'Cannot refresh continuation state: %{public}s', error.message);
    });
    storeIncomingContinuation(want, launchParam);
  }

  onContinue(wantParam: Record<string, Object>): AbilityConstant.OnContinueResult {
    // ArkWeb is a single-page shell whose route/workspace restores from ztermContinuation.
    wantParam[wantConstant.Params.SUPPORT_CONTINUE_PAGE_STACK_KEY] = false;
    wantParam[CONTINUATION_SOURCE_DEVICE_KEY] = deviceInfo.deviceType;
    const snapshot = AppStorage.get<string>(CONTINUATION_STATE_KEY);
    if (typeof snapshot === 'string' && snapshot.length > 0) {
      wantParam[CONTINUATION_PARAM_KEY] = snapshot;
    }
    hilog.info(0x0000, 'ZTerm', 'Continuation requested from source device=%{public}s', deviceInfo.deviceType);
    return AbilityConstant.OnContinueResult.AGREE;
  }

  onWindowStageCreate(windowStage: window.WindowStage): void {
    windowStage.loadContent('pages/Index', (error) => {
      if (error.code) {
        hilog.error(0x0000, 'ZTerm', 'Cannot load ZTerm page: %{public}d %{public}s', error.code, error.message);
        return;
      }
      windowStage.getMainWindow((winErr, mainWindow) => {
        if (winErr.code) {
          hilog.warn(0x0000, 'ZTerm', 'Cannot inspect main window: %{public}d %{public}s', winErr.code, winErr.message);
          return;
        }
        mainWindow.setPreferredOrientation(window.Orientation.FOLLOW_DESKTOP).catch((oriErr: Error) => {
          hilog.warn(0x0000, 'ZTerm', 'Cannot set FOLLOW_DESKTOP orientation: %{public}s', oriErr.message);
        });
        mainWindow.enableLandscapeMultiWindow().catch((mwErr: Error) => {
          hilog.warn(0x0000, 'ZTerm', 'Cannot enable landscape multi-window: %{public}s', mwErr.message);
        });
      });
    });
  }

  onWindowStageRestore(windowStage: window.WindowStage): void {
    this.onWindowStageCreate(windowStage);
  }

  onForeground(): void {
    const previous = AppStorage.get<number>(ABILITY_FOREGROUND_EPOCH_KEY) ?? 0;
    AppStorage.setOrCreate(ABILITY_IN_FOREGROUND_KEY, true);
    AppStorage.setOrCreate(ABILITY_FOREGROUND_EPOCH_KEY, previous + 1);
    backgroundConnectionTaskCoordinator.warmUp(this.context);
    backgroundConnectionTaskCoordinator.sync(this.context);
  }

  onBackground(): void {
    AppStorage.setOrCreate(ABILITY_IN_FOREGROUND_KEY, false);
    backgroundConnectionTaskCoordinator.sync(this.context);
  }
}
