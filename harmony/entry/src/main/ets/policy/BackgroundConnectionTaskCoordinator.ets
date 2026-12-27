import { common, wantAgent, WantAgent } from '@kit.AbilityKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { decideBackgroundConnectionTaskActive } from '../policy/HarmonyFileAndShellPolicy';

export const ABILITY_IN_FOREGROUND_KEY = 'ztermAbilityInForeground';
export const CONNECTION_TASK_REQUIRED_KEY = 'ztermConnectionTaskRequired';

class BackgroundConnectionTaskCoordinator {
  private running: boolean = false;
  private pending: Promise<void> = Promise.resolve();
  private wantAgentObj: WantAgent | null = null;
  private warmUpPromise: Promise<WantAgent | null> | null = null;
  private suspendDelayId: number | null = null;

  private acquireSuspendDelay(): void {
    const alreadyAcquired = this.suspendDelayId !== null;
    alreadyAcquired || (() => {
      try {
        const info = backgroundTaskManager.requestSuspendDelay('zterm-keep-alive', () => {
          this.releaseSuspendDelay();
        });
        this.suspendDelayId = info.requestId;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        hilog.warn(0x0000, 'ZTerm', 'requestSuspendDelay failed: %{public}s', message);
      }
    })();
  }

  private releaseSuspendDelay(): void {
    const id = this.suspendDelayId;
    this.suspendDelayId = null;
    const hasDelay = id !== null;
    hasDelay && (() => {
      try {
        backgroundTaskManager.cancelSuspendDelay(id as number);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        hilog.warn(0x0000, 'ZTerm', 'cancelSuspendDelay failed: %{public}s', message);
      }
    })();
  }

  private ensureWantAgent(context: common.UIAbilityContext): Promise<WantAgent | null> {
    return this.wantAgentObj !== null
      ? Promise.resolve(this.wantAgentObj)
      : (this.warmUpPromise ?? (this.warmUpPromise = wantAgent.getWantAgent({
          wants: [{ bundleName: context.abilityInfo.bundleName, abilityName: context.abilityInfo.name }],
          operationType: wantAgent.OperationType.START_ABILITY,
          requestCode: 0,
          wantAgentFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
        }).then((agent: WantAgent): WantAgent => {
          this.wantAgentObj = agent;
          this.warmUpPromise = null;
          return agent;
        }).catch((error: Object): WantAgent | null => {
          this.warmUpPromise = null;
          const message = error instanceof Error ? error.message : String(error);
          hilog.warn(0x0000, 'ZTerm', 'wantAgent warmUp failed: %{public}s', message);
          return null;
        })));
  }

  warmUp(context: common.UIAbilityContext): void {
    void this.ensureWantAgent(context);
  }

  sync(context: common.UIAbilityContext): void {
    const required = Boolean(AppStorage.get<boolean>(CONNECTION_TASK_REQUIRED_KEY) ?? false);
    const inForeground = Boolean(AppStorage.get<boolean>(ABILITY_IN_FOREGROUND_KEY) ?? true);
    const desiredActive = decideBackgroundConnectionTaskActive({ required, inForeground });
    // Acquire transient suspend delay synchronously on background transition to avoid
    // racing SUSPEND_MANAGER before async startBackgroundRunning completes.
    desiredActive ? this.acquireSuspendDelay() : this.releaseSuspendDelay();
    const actions = new Map<boolean, () => Promise<void>>([
      [true, async (): Promise<void> => {
        const agent = await this.ensureWantAgent(context);
        await (agent !== null
          ? backgroundTaskManager.startBackgroundRunning(
              context,
              backgroundTaskManager.BackgroundMode.MULTI_DEVICE_CONNECTION,
              agent
            )
          : Promise.reject(new Error('WantAgent unavailable')));
        this.releaseSuspendDelay();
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
