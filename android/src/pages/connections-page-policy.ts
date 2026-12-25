import { WORKSPACE_PICKER_BACK_TABLE, WORKSPACE_CONTENT_TABLE, WORKSPACE_PICKER_SELECTION_MODE_TABLE, STREAM_CATALOG_LAUNCH_RESOLUTION_TABLE, WORKSPACE_VIRTUAL_DISPLAY_ADMISSION_TABLE } from './connections-page-policy.tables.generated';
// @policy-table
import { decideWorkspaceExact, decideWorkspaceRange } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  isDesktopDisplayTarget,
  projectHostStreamCatalog,
  readRememberedStreamTarget,
  resolveStreamTargetSelectionDecision,
  sessionSemanticOwnersMatch,
} from '@zterm/shared';
import type { Host, RemoteWindowStreamTargetManifest } from '../lib/types';
import {
  isWorkspaceVirtualDisplayTarget,
  resolveWorkspaceStreamTarget,
  validateWorkspaceVirtualDisplaySize,
  type WorkspaceStreamTargetKind,
} from './workspace-stream-target';
import {
  resolveActiveStreamTarget,
  resolveHomeStreamTarget,
  resolveStreamCatalogPostLoadLaunchMode,
  resolveStreamMachineActivationAction,
  type LastStreamSessionRecord,
  type StreamCatalogPostLoadLaunchMode,
  type StreamMachineActivationAction,
} from './connections-page-helpers';
import type { RemoteWindowHostAppRecord } from '../components/terminal/remote-window-overlay-storage';

export type WorkspacePickerBackDestination = 'overview' | 'sources' | 'targets';

export type WorkspacePickerBackRow = {
  readonly source: boolean;
  readonly size: boolean | undefined;
  readonly to: WorkspacePickerBackDestination;
};


export type WorkspacePickerContentAction = 'list' | 'open' | 'resume' | 'choose' | 'catalog';

export type WorkspacePickerContentRow = {
  readonly kind: 'tui' | WorkspaceStreamTargetKind;
  readonly list: boolean | undefined;
  readonly min: number;
  readonly max: number;
  readonly action: WorkspacePickerContentAction;
};


export type WorkspacePickerSelectionMode = 'single-replace' | 'multi-fill';


export function decideConnectionsWorkspacePickerSelectionMode(params: {
  readonly multiSelectEnabled: boolean;
}): WorkspacePickerSelectionMode {
  return decideWorkspaceExact(WORKSPACE_PICKER_SELECTION_MODE_TABLE, {
    multiSelectEnabled: params.multiSelectEnabled,
  }).mode;
}

export type StreamCatalogLaunchOutcomeKind =
  | 'launch'
  | 'owner-mismatch-error'
  | 'active-disappeared-error'
  | 'active-missing-id-error'
  | 'saved-app-disappeared-error'
  | 'noop';

export type StreamCatalogLaunchResolutionRow = {
  readonly mode: StreamCatalogPostLoadLaunchMode;
  readonly ownerMatches: boolean | undefined;
  readonly hasMatchedTarget: boolean | undefined;
  readonly hasTargetId: boolean | undefined;
  readonly hasSuccessfulApp: boolean | undefined;
  readonly isDesktopTarget: boolean | undefined;
  readonly outcome: StreamCatalogLaunchOutcomeKind;
  readonly errorMessage: string | null;
};


export type WorkspaceTargetAdmissionAction =
  | 'reject-no-session'
  | 'reject-virtual-size'
  | 'reject-missing-target'
  | 'open-virtual-sizer'
  | 'connect-target';

export type WorkspaceVirtualDisplayAdmissionRow = {
  readonly hasSession: boolean;
  readonly hasVirtualSizeError: boolean | undefined;
  readonly hasResolvedTarget: boolean | undefined;
  readonly resolvedIsVirtual: boolean | undefined;
  readonly action: WorkspaceTargetAdmissionAction;
};


// ---------------------------------------------------------------------------
// 1. Stream Machine Activation Policy
// ---------------------------------------------------------------------------

export interface StreamMachineActivationChipInput {
  readonly hasSessionId: boolean;
  readonly shouldReloadBoundCatalog: boolean;
  readonly canPrepareHost: boolean;
  readonly fallbackSelectWhenUnprepared: boolean;
}

export interface StreamMachineActivationChipOutput {
  readonly action: StreamMachineActivationAction;
  readonly shouldSelectTarget: boolean;
  readonly shouldReloadCatalog: boolean;
  readonly shouldPrepareHost: boolean;
}

export function decideConnectionsStreamMachineActivation(
  input: StreamMachineActivationChipInput,
): StreamMachineActivationChipOutput {
  const stage0: StreamMachineActivationAction = ((input: StreamMachineActivationChipInput): StreamMachineActivationAction => resolveStreamMachineActivationAction(input))(input);
  return ((action: StreamMachineActivationAction): StreamMachineActivationChipOutput => ({
        action,
        shouldSelectTarget: action === 'select-and-reload' || action === 'select-only',
        shouldReloadCatalog: action === 'select-and-reload',
        shouldPrepareHost: action === 'prepare-host',
      }))(stage0);
}

// ---------------------------------------------------------------------------
// 2. Stream Catalog Post-Load Resolution Policy
// ---------------------------------------------------------------------------

export interface StreamCatalogPostLoadChipInput {
  readonly sessionAvailable: boolean;
  readonly sessionId: string;
  readonly hostKey: string;
  readonly machineHost: Host | null;
  readonly targets: RemoteWindowStreamTargetManifest[];
  readonly canConnect: boolean;
  readonly pendingActiveTarget: { readonly host: Host; readonly targetId?: string } | null;
  readonly pendingResumeRecord: LastStreamSessionRecord | null;
  readonly hasAutoEnter: boolean;
  readonly successfulApp: RemoteWindowHostAppRecord | null;
}

export interface StreamCatalogPostLoadDecision {
  readonly catalogBlocked: boolean;
  readonly launchMode: StreamCatalogPostLoadLaunchMode;
  readonly outcome: StreamCatalogLaunchOutcomeKind;
  readonly target: RemoteWindowStreamTargetManifest | null;
  readonly errorMessage: string | null;
  readonly consumePendingActiveTarget: boolean;
  readonly consumePendingResume: boolean;
  readonly consumeAutoEnter: boolean;
}

interface CatalogGatedStage {
  readonly input: StreamCatalogPostLoadChipInput;
  readonly catalogBlocked: boolean;
  readonly launchMode: StreamCatalogPostLoadLaunchMode;
}

interface CatalogCandidateStage {
  readonly gated: CatalogGatedStage;
  readonly matchedTarget: RemoteWindowStreamTargetManifest | null;
  readonly ownerMatches: boolean;
  readonly hasTargetId: boolean;
  readonly isDesktopTarget: boolean;
}

export function decideConnectionsStreamCatalogPostLoad(
  input: StreamCatalogPostLoadChipInput,
): StreamCatalogPostLoadDecision {
  const stage0: CatalogGatedStage = ((input: StreamCatalogPostLoadChipInput): CatalogGatedStage => {
        const catalog = projectHostStreamCatalog({
          available: input.sessionAvailable,
          targetCount: input.targets.length,
        });
        const catalogBlocked = !catalog.availableOperations.includes('startStream')
          && !input.pendingActiveTarget;
        return catalogBlocked ? {
          input,
          catalogBlocked: true,
          launchMode: 'none',
        } : {
          input,
          catalogBlocked: false,
          launchMode: resolveStreamCatalogPostLoadLaunchMode({
            canConnect: input.canConnect,
            hasPendingResume: Boolean(input.pendingResumeRecord),
            hasAutoEnter: input.hasAutoEnter,
            hasPendingActiveTarget: Boolean(input.pendingActiveTarget),
          }),
        };
      })(input);
  const stage1: CatalogCandidateStage = ((gated: CatalogGatedStage): CatalogCandidateStage => {
        const { input, launchMode } = gated;
        return launchMode === 'open-active-target' && input.pendingActiveTarget
          ? (() => {
              const matchedTarget = resolveActiveStreamTarget(
                input.targets,
                input.pendingActiveTarget.targetId,
              );
              const ownerMatches = Boolean(
                input.machineHost
                && sessionSemanticOwnersMatch(input.pendingActiveTarget.host, input.machineHost),
              );
              return {
                gated,
                matchedTarget: matchedTarget ?? null,
                ownerMatches,
                hasTargetId: Boolean(input.pendingActiveTarget.targetId?.trim()),
                isDesktopTarget: false,
              };
            })()
          : launchMode === 'resume-saved' && input.pendingResumeRecord
            ? (() => {
                const matchedTarget = resolveHomeStreamTarget(
                  input.targets,
                  input.successfulApp,
                  input.pendingResumeRecord,
                  () => null,
                );
                return {
                  gated,
                  matchedTarget: matchedTarget ?? null,
                  ownerMatches: true,
                  hasTargetId: false,
                  isDesktopTarget: false,
                };
              })()
            : launchMode === 'auto-enter-default'
              ? (() => {
                  const defaultTarget = resolveHomeStreamTarget(
                    input.targets,
                    input.successfulApp,
                    null,
                    () => resolveStreamTargetSelectionDecision({
                      targets: input.targets,
                      remembered: readRememberedStreamTarget(input.hostKey),
                    }),
                  );
                  return {
                    gated,
                    matchedTarget: defaultTarget ?? null,
                    ownerMatches: true,
                    hasTargetId: false,
                    isDesktopTarget: defaultTarget ? isDesktopDisplayTarget(defaultTarget) : false,
                  };
                })()
              : {
                  gated,
                  matchedTarget: null,
                  ownerMatches: true,
                  hasTargetId: false,
                  isDesktopTarget: false,
                };
      })(stage0);
  return ((stage: CatalogCandidateStage): StreamCatalogPostLoadDecision => {
        const { gated, matchedTarget, ownerMatches, hasTargetId, isDesktopTarget } = stage;
        const row = gated.catalogBlocked ? null : decideWorkspaceExact(STREAM_CATALOG_LAUNCH_RESOLUTION_TABLE, {
          mode: gated.launchMode,
          ownerMatches,
          hasMatchedTarget: Boolean(matchedTarget),
          hasTargetId,
          hasSuccessfulApp: Boolean(gated.input.successfulApp),
          isDesktopTarget,
        });
        return gated.catalogBlocked ? {
          catalogBlocked: true,
          launchMode: 'none',
          outcome: 'noop',
          target: null,
          errorMessage: null,
          consumePendingActiveTarget: false,
          consumePendingResume: true,
          consumeAutoEnter: true,
        } : {
          catalogBlocked: false,
          launchMode: gated.launchMode,
          outcome: row!.outcome,
          target: row!.outcome === 'launch' ? matchedTarget : null,
          errorMessage: row!.errorMessage,
          consumePendingActiveTarget: gated.launchMode === 'open-active-target',
          consumePendingResume: gated.launchMode === 'resume-saved',
          consumeAutoEnter: gated.launchMode === 'auto-enter-default',
        };
      })(stage1);
}

// ---------------------------------------------------------------------------
// 3. Workspace Picker Navigation, Content & Virtual Display Admission Chips
// ---------------------------------------------------------------------------

export interface WorkspacePickerBackInput {
  readonly hasSource: boolean;
  readonly hasVirtualCandidate: boolean;
}

export function decideConnectionsWorkspacePickerBack(
  input: WorkspacePickerBackInput,
): WorkspacePickerBackDestination {
  const stage0: WorkspacePickerBackInput = ((input: WorkspacePickerBackInput): WorkspacePickerBackInput => ({
        hasSource: Boolean(input.hasSource),
        hasVirtualCandidate: Boolean(input.hasVirtualCandidate),
      }))(input);
  return ((cursor: WorkspacePickerBackInput): WorkspacePickerBackDestination => decideWorkspaceExact(WORKSPACE_PICKER_BACK_TABLE, {
        source: cursor.hasSource,
        size: cursor.hasVirtualCandidate,
      }).to)(stage0);
}

export interface WorkspacePickerContentInput {
  readonly selectedKind: 'tui' | WorkspaceStreamTargetKind;
  readonly canListWorkspaceSessions: boolean;
  readonly activeSourceSessionCount: number;
}

export function decideConnectionsWorkspacePickerContent(
  input: WorkspacePickerContentInput,
): WorkspacePickerContentAction {
  const stage0: WorkspacePickerContentInput = ((input: WorkspacePickerContentInput): WorkspacePickerContentInput => ({
        ...input,
        activeSourceSessionCount: Math.max(0, Math.floor(input.activeSourceSessionCount)),
      }))(input);
  return ((req: WorkspacePickerContentInput): WorkspacePickerContentAction => decideWorkspaceRange(
        WORKSPACE_CONTENT_TABLE,
        { kind: req.selectedKind, list: req.canListWorkspaceSessions },
        req.activeSourceSessionCount,
        'min',
        'max',
      ).action)(stage0);
}

export interface WorkspaceTargetAdmissionInput {
  readonly sessionId: string | null;
  readonly selectedKind: WorkspaceStreamTargetKind;
  readonly target: RemoteWindowStreamTargetManifest;
  readonly availableTargets: readonly RemoteWindowStreamTargetManifest[];
}

export interface WorkspaceTargetAdmissionOutput {
  readonly action: WorkspaceTargetAdmissionAction;
  readonly resolvedTarget: RemoteWindowStreamTargetManifest | null;
  readonly errorMessage: string | null;
}

interface WorkspaceTargetValidationStage {
  readonly input: WorkspaceTargetAdmissionInput;
  readonly virtualSizeError: string | null;
  readonly resolvedTarget: RemoteWindowStreamTargetManifest | null;
}

export function decideConnectionsWorkspaceTargetAdmission(
  input: WorkspaceTargetAdmissionInput,
): WorkspaceTargetAdmissionOutput {
  const stage0: WorkspaceTargetValidationStage = ((input: WorkspaceTargetAdmissionInput): WorkspaceTargetValidationStage => {
        const hasSession = Boolean(input.sessionId);
        const virtualSizeError = hasSession && isWorkspaceVirtualDisplayTarget(input.target)
          ? (validateWorkspaceVirtualDisplaySize(input.target.videoTarget.windowBoundsTopLeftPx) ?? null)
          : null;
        const resolvedTarget = hasSession && !virtualSizeError ? (resolveWorkspaceStreamTarget(
          [...input.availableTargets],
          input.target.streamTargetId,
          input.selectedKind,
        ) ?? null) : null;
        return { input, virtualSizeError, resolvedTarget };
      })(input);
  return ((stage: WorkspaceTargetValidationStage): WorkspaceTargetAdmissionOutput => {
        const row = decideWorkspaceExact(WORKSPACE_VIRTUAL_DISPLAY_ADMISSION_TABLE, {
          hasSession: Boolean(stage.input.sessionId),
          hasVirtualSizeError: Boolean(stage.virtualSizeError),
          hasResolvedTarget: Boolean(stage.resolvedTarget),
          resolvedIsVirtual: Boolean(stage.resolvedTarget && isWorkspaceVirtualDisplayTarget(stage.resolvedTarget)),
        });
        return row.action === 'reject-no-session'
          ? {
              action: row.action,
              resolvedTarget: null,
              errorMessage: '主机连接已变化，请重新选择主机。',
            }
          : row.action === 'reject-virtual-size'
            ? {
                action: row.action,
                resolvedTarget: null,
                errorMessage: stage.virtualSizeError,
              }
            : row.action === 'reject-missing-target'
              ? {
                  action: row.action,
                  resolvedTarget: null,
                  errorMessage: '目标已消失或身份不唯一，请刷新目录后重新选择。',
                }
              : {
                  action: row.action,
                  resolvedTarget: stage.resolvedTarget,
                  errorMessage: null,
                };
      })(stage0);
}

export { WORKSPACE_PICKER_BACK_TABLE, WORKSPACE_CONTENT_TABLE, WORKSPACE_PICKER_SELECTION_MODE_TABLE, STREAM_CATALOG_LAUNCH_RESOLUTION_TABLE, WORKSPACE_VIRTUAL_DISPLAY_ADMISSION_TABLE };
