import { common, wantAgent, WantAgent } from '@kit.AbilityKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  decideBackgroundConnectionTaskActive,
  decideSuspendDelayFallbackActive,
} from '../policy/HarmonyFileAndShellPolicy';

export const ABILITY_IN_FOREGROUND_KEY = 'ztermAbilityInForeground';
export const CONNECTION_TASK_REQUIRED_KEY = 'ztermConnectionTaskRequired';

const CONTINUOUS_TASK_MODES: string[] = ['dataTransfer', 'multiDeviceConnection'];

class BackgroundConnectionTaskCoordinator {
  private running: boolean = false;
  private listenersRegistered: boolean = false;
  private pending: Promise<void> = Promise.resolve();
  private wantAgentObj: WantAgent | null = null;
  private warmUpPromise: Promise<WantAgent | null> | null = null;
  private suspendDelayId: number | null = null;

  private ensureListeners(): void {
    const alreadyRegistered = this.listenersRegistered;
    alreadyRegistered || (() => {
      this.listenersRegistered = true;
      try {
        backgroundTaskManager.on('continuousTaskCancel', (info: backgroundTaskManager.ContinuousTaskCancelInfo) => {
          this.running = false;
          hilog.warn(0x0000, 'ZTerm', 'Connection task cancelled: id=%{public}d reason=%{public}d',
            info.id, info.reason);
        });
      } catch (error) {
        const bizErr = error as BusinessError;
        hilog.warn(0x0000, 'ZTerm', 'Cannot register continuousTaskCancel listener: code=%{public}s message=%{public}s',
          String(bizErr?.code ?? 'unknown'), bizErr?.message ?? String(error));
      }
      try {
        backgroundTaskManager.on('continuousTaskSuspend', (info: backgroundTaskManager.ContinuousTaskSuspendInfo) => {
          hilog.warn(0x0000, 'ZTerm', 'Connection task suspend state=%{public}s id=%{public}d reason=%{public}d',
            String(info.suspendState), info.continuousTaskId, info.suspendReason);
        });
      } catch (error) {
        const bizErr = error as BusinessError;
        hilog.warn(0x0000, 'ZTerm', 'Cannot register continuousTaskSuspend listener: code=%{public}s message=%{public}s',
          String(bizErr?.code ?? 'unknown'), bizErr?.message ?? String(error));
      }
    })();
  }

  private acquireSuspendDelay(): void {
    const alreadyAcquired = this.suspendDelayId !== null;
    alreadyAcquired || (() => {
      try {
        const info = backgroundTaskManager.requestSuspendDelay('zterm-keep-alive', () => {
          this.releaseSuspendDelay();
        });
        this.suspendDelayId = info.requestId;
        hilog.info(0x0000, 'ZTerm', 'Acquired transient suspend delay id=%{public}d actualDelayMs=%{public}d',
          info.requestId, info.actualDelayTime);
      } catch (error) {
        const bizErr = error as BusinessError;
        hilog.warn(0x0000, 'ZTerm', 'requestSuspendDelay failed: code=%{public}s message=%{public}s',
          String(bizErr?.code ?? 'unknown'), bizErr?.message ?? String(error));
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
        const bizErr = error as BusinessError;
        hilog.warn(0x0000, 'ZTerm', 'cancelSuspendDelay failed: code=%{public}s message=%{public}s',
          String(bizErr?.code ?? 'unknown'), bizErr?.message ?? String(error));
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
          const bizErr = error as BusinessError;
          hilog.warn(0x0000, 'ZTerm', 'wantAgent warmUp failed: code=%{public}s message=%{public}s',
            String(bizErr?.code ?? 'unknown'), bizErr?.message ?? String(error));
          return null;
        })));
  }

  private startContinuousTask(context: common.UIAbilityContext, agent: WantAgent): Promise<string> {
    return backgroundTaskManager.startBackgroundRunning(context, CONTINUOUS_TASK_MODES, agent)
      .then((): string => CONTINUOUS_TASK_MODES.join(','))
      .catch((multiError: Object): Promise<string> => {
        const bizErr = multiError as BusinessError;
        hilog.warn(0x0000, 'ZTerm', 'Multi-mode startBackgroundRunning failed, retrying DATA_TRANSFER: code=%{public}s message=%{public}s',
          String(bizErr?.code ?? 'unknown'), bizErr?.message ?? String(multiError));
        return backgroundTaskManager.startBackgroundRunning(
          context,
          backgroundTaskManager.BackgroundMode.DATA_TRANSFER,
          agent
        ).then((): string => 'dataTransfer');
      });
  }

  warmUp(context: common.UIAbilityContext): void {
    this.ensureListeners();
    void this.ensureWantAgent(context);
  }

  sync(context: common.UIAbilityContext): void {
    this.ensureListeners();
    const initialRequired = Boolean(AppStorage.get<boolean>(CONNECTION_TASK_REQUIRED_KEY) ?? false);
    const initialInForeground = Boolean(AppStorage.get<boolean>(ABILITY_IN_FOREGROUND_KEY) ?? true);
    // Acquire transient suspend delay synchronously only as a fallback when entering
    // background without an active continuous task (avoiding races with SUSPEND_MANAGER).
    const needSuspendDelay = decideSuspendDelayFallbackActive({
      required: initialRequired,
      inForeground: initialInForeground,
      continuousTaskRunning: this.running,
    });
    needSuspendDelay ? this.acquireSuspendDelay() : this.releaseSuspendDelay();
    const actions = new Map<boolean, () => Promise<string>>([
      [true, async (): Promise<string> => {
        const agent = await this.ensureWantAgent(context);
        const grantedModes = await (agent !== null
          ? this.startContinuousTask(context, agent)
          : Promise.reject(new Error('WantAgent unavailable')));
        this.releaseSuspendDelay();
        return grantedModes;
      }],
      [false, async (): Promise<string> => {
        await backgroundTaskManager.stopBackgroundRunning(context);
        this.releaseSuspendDelay();
        return 'stopped';
      }],
    ]);
    this.pending = this.pending.then(async () => {
      const required = Boolean(AppStorage.get<boolean>(CONNECTION_TASK_REQUIRED_KEY) ?? false);
      const inForeground = Boolean(AppStorage.get<boolean>(ABILITY_IN_FOREGROUND_KEY) ?? true);
      const desiredActive = decideBackgroundConnectionTaskActive({ required, inForeground });
      const unchanged = desiredActive === this.running;
      await (unchanged ? Promise.resolve() : (async () => {
        try {
          const action = actions.get(desiredActive);
          const resultLabel = await (action ? action() : Promise.resolve('noop'));
          this.running = desiredActive;
          hilog.info(0x0000, 'ZTerm', 'Connection task active=%{public}s modes=%{public}s (required=%{public}s, foreground=%{public}s)',
            String(desiredActive), resultLabel, String(required), String(inForeground));
        } catch (error) {
          this.running = desiredActive ? this.running : false;
          const bizErr = error as BusinessError;
          hilog.error(0x0000, 'ZTerm', 'Connection task failed: code=%{public}s message=%{public}s (desired=%{public}s, required=%{public}s, foreground=%{public}s)',
            String(bizErr?.code ?? 'unknown'), bizErr?.message ?? String(error),
            String(desiredActive), String(required), String(inForeground));
        }
      })());
    });
  }
}

export const backgroundConnectionTaskCoordinator = new BackgroundConnectionTaskCoordinator();
