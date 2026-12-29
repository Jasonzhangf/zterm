// @policy-table
import type { RemoteWindowInputEventPayload } from '../connection/remote-window-protocol';

export type RemoteHostShortcutFamily = 'ctrl-primary' | 'meta-primary';

export interface RemoteHostShortcutFamilyTokenRow {
  readonly token: string;
  readonly family: RemoteHostShortcutFamily;
}

export type MacToCtrlPrimaryKeyRemapAction =
  | 'passthrough'
  | 'drop'
  | 'remap-key'
  | 'swap-meta-to-ctrl';

export interface MacToCtrlPrimaryKeyRemapRule {
  readonly hardwareKeycode?: boolean;
  readonly targetFamily?: RemoteHostShortcutFamily;
  readonly isBareMeta?: boolean;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly code?: string;
  readonly action: MacToCtrlPrimaryKeyRemapAction;
  readonly nextKey?: string;
  readonly nextCode?: string;
  readonly nextMetaKey?: boolean;
  readonly nextCtrlKey?: boolean;
  readonly nextAltKey?: boolean;
}

export type RemoteWindowKeyInputEvent = Extract<
  RemoteWindowInputEventPayload['event'],
  { kind: 'key' }
>;

export { MAC_TO_CTRL_PRIMARY_KEY_REMAP_RULES, REMOTE_HOST_SHORTCUT_FAMILY_TOKENS } from './remote-window-shortcut-remap.tables.generated';
export { resolveRemoteHostShortcutFamily, translateMacRemoteKeyEvent } from './remote-window-shortcut-remap-runtime';
