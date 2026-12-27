import { AbilityConstant, UIAbility, Want } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  ABILITY_IN_FOREGROUND_KEY,
  backgroundConnectionTaskCoordinator,
} from '../policy/BackgroundConnectionTaskCoordinator';

const CONTINUATION_STATE_KEY = 'ztermContinuationState';
const PENDING_CONTINUATION_KEY = 'ztermPendingContinuation';
const CONTINUATION_PARAM_KEY = 'ztermContinuation';
const ABILITY_FOREGROUND_EPOCH_KEY = 'ztermAbilityForegroundEpoch';

function storeIncomingContinuation(want: Want, launchParam: AbilityConstant.LaunchParam): void {
  if (launchParam.launchReason !== AbilityConstant.LaunchReason.CONTINUATION) {
    return;
  }
  const raw = want.parameters?.[CONTINUATION_PARAM_KEY];
  if (typeof raw === 'string' && raw.length > 0) {
    AppStorage.setOrCreate(PENDING_CONTINUATION_KEY, raw);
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
    const snapshot = AppStorage.get<string>(CONTINUATION_STATE_KEY);
    if (typeof snapshot === 'string' && snapshot.length > 0) {
      wantParam[CONTINUATION_PARAM_KEY] = snapshot;
    }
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
    backgroundConnectionTaskCoordinator.sync(this.context);
  }

  onBackground(): void {
    AppStorage.setOrCreate(ABILITY_IN_FOREGROUND_KEY, false);
    backgroundConnectionTaskCoordinator.sync(this.context);
  }
}
