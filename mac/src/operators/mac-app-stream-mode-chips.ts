// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

export interface MacAppStreamEnabledOpRow {
  op: string;
  allowedStates: '*' | readonly string[];
  disabledReason?: string;
}

export interface MacAppStreamEnabledOp {
  op: string;
  enabled: boolean;
  reason?: string;
}

// @table:decisions object=MacAppStreamMode module=mac.app-stream-mode
export const MAC_APP_STREAM_MODE_ENABLED_OPS_RULES = Object.freeze([
  {
    when: {
      $or: [
        { $eq: [{ $get: 'row.allowedStates' }, '*'] },
        { $contains: [{ $get: 'row.allowedStates' }, { $get: 'mode' }] },
      ],
    },
    result: { enabled: true },
  },
  {
    result: { enabled: false, reason: { $get: 'row.disabledReason' } },
  },
] as const);

// @table:transitions object=MacAppStreamModeTransition module=mac.app-stream-mode
export const MAC_APP_STREAM_MODE_TRANSITION_TABLE = Object.freeze({
  eventPath: 'action.type',
  statePath: 'state.mode',
  rows: [
    {
      on: 'OPEN_PICKER',
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            mode: 'AppPickerOpen',
            returnState: {
              $if: [
                { $eq: [{ $get: 'state.mode' }, 'LayoutPreview'] },
                { $get: 'state.returnState' },
                {
                  mode: { $get: 'action.currentMode' },
                  slots: {
                    $if: [
                      { $eq: [{ $get: 'action.currentSlots' }, null] },
                      [],
                      { $get: 'action.currentSlots' },
                    ],
                  },
                },
              ],
            },
            draftAppIds: {
              $if: [
                {
                  $and: [
                    { $eq: [{ $get: 'state.mode' }, 'LayoutPreview'] },
                    { $notEmpty: { $get: 'state.previewTargets' } },
                  ],
                },
                { $mapField: [{ $get: 'state.previewTargets' }, 'streamTargetId'] },
                { $take: [{ $get: 'action.currentSelectedIds' }, 8] },
              ],
            },
          },
        },
      ],
    },
    {
      on: 'TOGGLE_DRAFT_APP',
      from: 'AppPickerOpen',
      effects: [
        { op: 'arrayToggle', path: 'state.draftAppIds', value: { $get: 'action.targetId' }, limit: 8 },
      ],
    },
    {
      on: 'CANCEL_PICKER',
      from: 'AppPickerOpen',
      effects: [
        {
          op: 'set',
          path: 'state',
          value: {
            mode: {
              $if: [
                { $eq: [{ $get: 'state.returnState.mode' }, null] },
                'DesktopStreaming',
                { $get: 'state.returnState.mode' },
              ],
            },
            draftAppIds: [],
            previewTargets: [],
            previewSlots: [],
            returnState: { $get: 'state.returnState' },
          },
        },
      ],
    },
    {
      on: 'EXIT_LAYOUT_PREVIEW',
      from: 'LayoutPreview',
      effects: [
        {
          op: 'set',
          path: 'state',
          value: {
            mode: {
              $if: [
                { $eq: [{ $get: 'state.returnState.mode' }, null] },
                'DesktopStreaming',
                { $get: 'state.returnState.mode' },
              ],
            },
            draftAppIds: [],
            previewTargets: [],
            previewSlots: [],
            returnState: { $get: 'state.returnState' },
          },
        },
      ],
    },
    {
      on: 'ENTER_LAYOUT_PREVIEW',
      matched: { $notEmpty: { $get: 'action.targets' } },
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            mode: 'LayoutPreview',
            draftAppIds: { $mapField: [{ $get: 'action.targets' }, 'streamTargetId'] },
            previewTargets: {
              $if: [{ $eq: [{ $get: 'action.targets' }, null] }, [], { $get: 'action.targets' }],
            },
            previewSlots: {
              $if: [{ $eq: [{ $get: 'action.slots' }, null] }, [], { $get: 'action.slots' }],
            },
          },
        },
      ],
    },
    {
      on: 'COMMIT_APP_STREAM',
      effects: [
        {
          op: 'set',
          path: 'state',
          value: {
            mode: 'AppStreaming',
            draftAppIds: [],
            previewTargets: [],
            previewSlots: [],
            returnState: { mode: 'AppStreaming', slots: [] },
          },
        },
      ],
    },
    {
      on: 'SWITCH_TO_DESKTOP',
      effects: [
        {
          op: 'set',
          path: 'state',
          value: {
            mode: 'DesktopStreaming',
            draftAppIds: [],
            previewTargets: [],
            previewSlots: [],
            returnState: { mode: 'DesktopStreaming', slots: [] },
          },
        },
      ],
    },
    {
      on: 'ENTER_PANEL_ADJUST',
      from: 'AppStreaming',
      effects: [{ op: 'merge', path: 'state', value: { mode: 'PanelAdjust' } }],
    },
    {
      on: 'EXIT_PANEL_ADJUST',
      from: 'PanelAdjust',
      effects: [{ op: 'merge', path: 'state', value: { mode: 'AppStreaming' } }],
    },
    {
      on: 'SYNC_EXTERNAL_MODE',
      from: ['DesktopStreaming', 'AppStreaming'],
      when: {
        $ne: [
          { $if: [{ $get: 'action.isAppMode' }, 'AppStreaming', 'DesktopStreaming'] },
          { $get: 'state.mode' },
        ],
      },
      effects: [
        {
          op: 'merge',
          path: 'state',
          value: {
            mode: { $if: [{ $get: 'action.isAppMode' }, 'AppStreaming', 'DesktopStreaming'] },
            returnState: {
              mode: { $if: [{ $get: 'action.isAppMode' }, 'AppStreaming', 'DesktopStreaming'] },
              slots: [],
            },
          },
        },
      ],
    },
  ],
} as const);

export function runMacAppStreamModeEnabledOpsChip(
  table: readonly MacAppStreamEnabledOpRow[],
  state: { mode: string },
): MacAppStreamEnabledOp[] {
  return evalNetworkWasm<
    {
      table: { ops: readonly MacAppStreamEnabledOpRow[]; rules: typeof MAC_APP_STREAM_MODE_ENABLED_OPS_RULES };
      input: { state: { mode: string } };
    },
    MacAppStreamEnabledOp[]
  >('mac_app_stream_mode_enabled_ops', {
    table: { ops: table, rules: MAC_APP_STREAM_MODE_ENABLED_OPS_RULES },
    input: { state },
  });
}

export function runMacAppStreamModeTransitionChip<S extends { mode: string }, A>(
  state: S,
  action: A,
): { matched: boolean; next: S } {
  return evalNetworkWasm<
    { table: typeof MAC_APP_STREAM_MODE_TRANSITION_TABLE; input: { state: S; action: A } },
    { matched: boolean; next: S }
  >('mac_app_stream_mode_transition', {
    table: MAC_APP_STREAM_MODE_TRANSITION_TABLE,
    input: { state, action },
  });
}
