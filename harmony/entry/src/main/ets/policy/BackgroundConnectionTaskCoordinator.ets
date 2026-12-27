import { common, wantAgent } from '@kit.AbilityKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { decideBackgroundConnectionTaskActive } from '../policy/HarmonyFileAndShellPolicy';

export const ABILITY_IN_FOREGROUND_KEY = 'ztermAbilityInForeground';
export const CONNECTION_TASK_REQUIRED_KEY = 'ztermConnectionTaskRequired';

class BackgroundConnectionTaskCoordinator {
  private running: boolean = false;
  private pending: Promise<void> = Promise.resolve();

  sync(context: common.UIAbilityContext): void {
    const required = Boolean(AppStorage.get<boolean>(CONNECTION_TASK_REQUIRED_KEY) ?? false);
    const inForeground = Boolean(AppStorage.get<boolean>(ABILITY_IN_FOREGROUND_KEY) ?? true);
    const desiredActive = decideBackgroundConnectionTaskActive({ required, inForeground });
    const actions = new Map<boolean, () => Promise<void>>([
      [true, async (): Promise<void> => {
        const agent = await wantAgent.getWantAgent({
          wants: [{ bundleName: context.abilityInfo.bundleName, abilityName: context.abilityInfo.name }],
          operationType: wantAgent.OperationType.START_ABILITY,
          requestCode: 0,
          wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
        });
        await backgroundTaskManager.startBackgroundRunning(
          context,
          backgroundTaskManager.BackgroundMode.MULTI_DEVICE_CONNECTION,
          agent
        );
      }],
      [false, async (): Promise<void> => {
        await backgroundTaskManager.stopBackgroundRunning(context);
      }],
    ]);
    this.pending = this.pending.then(async () => {
      const unchanged = desiredActive === this.running;
      await (unchanged ? Promise.resolve() : (async () => {
        try {
          const action = actions.get(desiredActive);
          await (action ? action() : Promise.resolve());
          this.running = desiredActive;
          hilog.info(0x0000, 'ZTerm', 'Connection task active=%{public}s (required=%{public}s, foreground=%{public}s)',
            String(desiredActive), String(required), String(inForeground));
        } catch (error) {
          this.running = desiredActive ? this.running : false;
          const message = error instanceof Error ? error.message : String(error);
          hilog.error(0x0000, 'ZTerm', 'Connection task failed: %{public}s', message);
        }
      })());
    });
  }
}

export const backgroundConnectionTaskCoordinator = new BackgroundConnectionTaskCoordinator();
