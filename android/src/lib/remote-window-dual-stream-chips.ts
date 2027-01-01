// @policy-table
import { evalNetworkWasm } from '@zterm/shared';
import type {
  RemoteWindowDualStreamState,
  RemoteWindowFocusReadyResult,
} from './remote-window-dual-stream-runtime';

export interface WorkspaceStreamAcceptance {
  slotId: string; sessionId: string; streamId: string; targetId: string;
  returnedStreamId: string; returnedTargetId?: string; returnedOfferStreamId?: string;
  atlas: boolean; receiverAttached: boolean;
}

export type RemoteWindowDualStreamEvent =
  | { type: 'WORKSPACE_STREAM_ACCEPTED'; result: WorkspaceStreamAcceptance }
  | { type: 'BEGIN_SWITCH'; targetId: string }
  | { type: 'SHOW_OVERVIEW_CROP'; targetId: string; cropTargetId: string }
  | { type: 'MARK_FOCUS_UPDATING' }
  | { type: 'ACCEPT_FOCUS_READY'; result: RemoteWindowFocusReadyResult }
  | { type: 'COMMIT_FOCUS_PROJECTION' }
  | { type: 'FAIL_SWITCH'; message: string }
  | { type: 'RESET_SWITCH' };


export const REMOTE_WINDOW_DUAL_STREAM_TRANSITION_TABLE = Object.freeze({
  eventPath: 'event.type',
  statePath: 'state.phase',
  rows: [
    {
      on: 'WORKSPACE_STREAM_ACCEPTED',
      when: {
        $and: [
          { $notEmpty: { $get: 'event.result.slotId' } },
          { $notEmpty: { $get: 'event.result.sessionId' } },
          { $notEmpty: { $get: 'event.result.targetId' } },
          { $notEmpty: { $get: 'event.result.streamId' } },
          { $eq: [{ $get: 'event.result.streamId' }, { $get: 'event.result.returnedStreamId' }] },
          {
            $or: [
              {
                $and: [
                  { $ne: [{ $get: 'event.result.returnedTargetId' }, null] },
                  { $eq: [{ $get: 'event.result.returnedTargetId' }, { $get: 'event.result.targetId' }] },
                  { $ne: [{ $get: 'event.result.returnedOfferStreamId' }, null] },
                  { $eq: [{ $get: 'event.result.returnedOfferStreamId' }, { $get: 'event.result.streamId' }] },
                ],
              },
              {
                $and: [
                  { $not: { $get: 'event.result.atlas' } },
                  { $get: 'event.result.receiverAttached' },
                  { $eq: [{ $get: 'event.result.returnedTargetId' }, null] },
                  { $eq: [{ $get: 'event.result.returnedOfferStreamId' }, null] },
                ],
              },
            ],
          },
        ],
      },
      effects: [
        { op: 'set', path: 'state.revision', value: { $add: [{ $get: 'state.revision' }, 1] } },
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'focus-committed',
            activeTargetId: { $get: 'event.result.targetId' },
            pendingTargetId: null,
            focusStreamId: { $get: 'event.result.streamId' },
            overviewCropTargetId: null,
            error: null,
            unresolvedAcceptance: false,
            workspaceReceipt: {
              slotId: { $get: 'event.result.slotId' },
              sessionId: { $get: 'event.result.sessionId' },
              streamId: { $get: 'event.result.streamId' },
              revision: { $get: 'state.revision' },
            },
          },
        },
      ],
    },
    {
      on: 'WORKSPACE_STREAM_ACCEPTED',
      effects: [
        { op: 'set', path: 'state.revision', value: { $add: [{ $get: 'state.revision' }, 1] } },
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'error',
            activeTargetId: null,
            pendingTargetId: null,
            focusStreamId: null,
            overviewCropTargetId: null,
            error: {
              code: 'workspace-stream-mismatch',
              message: '串流确认与工作区目标不一致',
            },
          },
        },
        { op: 'delete', path: 'state.workspaceReceipt' },
      ],
    },
    {
      on: 'BEGIN_SWITCH',
      when: { $notEmpty: { $get: 'event.targetId' } },
      effects: [
        { op: 'set', path: 'state.revision', value: { $add: [{ $get: 'state.revision' }, 1] } },
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'switch-requested',
            unresolvedAcceptance: {
              $or: [
                { $eq: [{ $get: 'state.phase' }, 'focus-updating'] },
                { $get: 'state.unresolvedAcceptance' },
              ],
            },
            pendingTargetId: { $get: 'event.targetId' },
            overviewCropTargetId: null,
            error: null,
          },
        },
      ],
    },
    {
      on: 'BEGIN_SWITCH',
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'error',
            error: {
              code: 'invalid-focus-result',
              message: 'remote window switch target is empty',
            },
          },
        },
      ],
    },
    {
      on: 'SHOW_OVERVIEW_CROP',
      when: {
        $and: [
          { $notEmpty: { $get: 'event.targetId' } },
          { $eq: [{ $get: 'state.pendingTargetId' }, { $get: 'event.targetId' }] },
        ],
      },
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'overview-crop-visible',
            overviewCropTargetId: { $get: 'event.cropTargetId' },
          },
        },
      ],
    },
    {
      on: 'MARK_FOCUS_UPDATING',
      from: ['switch-requested', 'overview-crop-visible'],
      effects: [{ op: 'merge', path: 'state', value: { phase: 'focus-updating' } }],
    },
    {
      on: 'ACCEPT_FOCUS_READY',
      when: {
        $or: [
          { $ne: [{ $get: 'event.result.revision' }, { $get: 'state.revision' }] },
          { $ne: [{ $get: 'event.result.targetId' }, { $get: 'state.pendingTargetId' }] },
          { $ne: [{ $get: 'event.result.streamId' }, { $get: 'state.focusStreamId' }] },
        ],
      },
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            error: {
              code: 'stale-focus-result',
              message: {
                $concat: [
                  'ignored focus-ready revision=',
                  { $get: 'event.result.revision' },
                  ' target=',
                  { $get: 'event.result.targetId' },
                  ' stream=',
                  { $get: 'event.result.streamId' },
                ],
              },
            },
          },
        },
      ],
    },
    {
      on: 'ACCEPT_FOCUS_READY',
      effects: [{ op: 'merge', path: 'state', value: { phase: 'focus-ready', error: null } }],
    },
    {
      on: 'COMMIT_FOCUS_PROJECTION',
      when: {
        $and: [
          { $eq: [{ $get: 'state.phase' }, 'focus-ready'] },
          { $notEmpty: { $get: 'state.pendingTargetId' } },
        ],
      },
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'focus-committed',
            activeTargetId: { $get: 'state.pendingTargetId' },
            unresolvedAcceptance: false,
            pendingTargetId: null,
            overviewCropTargetId: null,
          },
        },
        {
          op: 'when',
          cond: { $get: 'state.workspaceReceipt' },
          then: [
            {
              op: 'merge',
              path: 'state.workspaceReceipt',
              value: { revision: { $get: 'state.revision' } },
            },
          ],
        },
      ],
    },
    {
      on: 'FAIL_SWITCH',
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'error',
            error: { code: 'focus-update-error', message: { $get: 'event.message' } },
          },
        },
      ],
    },
    {
      on: 'RESET_SWITCH',
      from: ['switch-requested', 'overview-crop-visible', 'focus-updating', 'focus-ready', 'error'],
      when: { $not: { $get: 'state.unresolvedAcceptance' } },
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            phase: 'focus-committed',
            pendingTargetId: null,
            overviewCropTargetId: null,
            error: null,
          },
        },
      ],
    },
  ],
} as const);

export interface RemoteWindowDualStreamTransitionOutput {
  matched: boolean;
  next: RemoteWindowDualStreamState;
}

export function runRemoteWindowDualStreamTransitionChip(
  state: RemoteWindowDualStreamState,
  event: RemoteWindowDualStreamEvent,
): RemoteWindowDualStreamState {
  const out = evalNetworkWasm<
    {
      table: typeof REMOTE_WINDOW_DUAL_STREAM_TRANSITION_TABLE;
      state: RemoteWindowDualStreamState;
      event: RemoteWindowDualStreamEvent;
    },
    RemoteWindowDualStreamTransitionOutput
  >('android_remote_window_dual_stream_transition', {
    table: REMOTE_WINDOW_DUAL_STREAM_TRANSITION_TABLE,
    state,
    event,
  });
  const pick: Record<'true' | 'false', RemoteWindowDualStreamState> = {
    true: out.next,
    false: state,
  };
  return pick[String(out.matched) as 'true' | 'false'];
}
