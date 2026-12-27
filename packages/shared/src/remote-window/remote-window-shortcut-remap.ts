// @policy-table
import { decideWorkspaceOrdered } from '../workspace/workspace-policy-wasm';
import type { RemoteWindowInputEventPayload } from '../connection/remote-window-protocol';
import {
  MAC_TO_CTRL_PRIMARY_KEY_REMAP_RULES,
  REMOTE_HOST_SHORTCUT_FAMILY_TOKENS,
} from './remote-window-shortcut-remap.tables.generated';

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

const BARE_META_CODES = new Set(['MetaLeft', 'MetaRight']);
const BARE_META_KEYS = new Set(['Meta']);

export function resolveRemoteHostShortcutFamily(
  hostPlatform?: string | null,
  coordinateSpace?: string | null,
  tokenTable: readonly RemoteHostShortcutFamilyTokenRow[] = REMOTE_HOST_SHORTCUT_FAMILY_TOKENS,
): RemoteHostShortcutFamily {
  const normalizedSpace = (coordinateSpace ?? '').trim().toLowerCase();
  const normalizedPlatform = (hostPlatform ?? '').trim().toLowerCase();
  const matched = tokenTable.find((row) => normalizedPlatform.includes(row.token));
  return matched?.family
    ?? (normalizedSpace === 'x11-root-px' ? 'ctrl-primary' : 'meta-primary');
}

function isBareMetaKeyEvent(event: RemoteWindowKeyInputEvent): boolean {
  return BARE_META_CODES.has(event.code) || BARE_META_KEYS.has(event.key);
}

const KEY_REMAP_APPLIERS: Record<
  MacToCtrlPrimaryKeyRemapAction,
  (event: RemoteWindowKeyInputEvent, rule: MacToCtrlPrimaryKeyRemapRule) => RemoteWindowKeyInputEvent | null
> = {
  passthrough: (event) => event,
  drop: () => null,
  'swap-meta-to-ctrl': (event) => ({
    ...event,
    metaKey: false,
    ctrlKey: true,
  }),
  'remap-key': (event, rule) => ({
    ...event,
    key: rule.nextKey ?? event.key,
    code: rule.nextCode ?? event.code,
    metaKey: rule.nextMetaKey ?? false,
    ctrlKey: rule.nextCtrlKey ?? false,
    altKey: rule.nextAltKey ?? false,
  }),
};

export function translateMacRemoteKeyEvent(
  event: RemoteWindowKeyInputEvent,
  hostPlatform?: string | null,
  coordinateSpace?: string | null,
  rules: readonly MacToCtrlPrimaryKeyRemapRule[] = MAC_TO_CTRL_PRIMARY_KEY_REMAP_RULES,
): RemoteWindowKeyInputEvent | null {
  const targetFamily = resolveRemoteHostShortcutFamily(hostPlatform, coordinateSpace);
  const facts = {
    hardwareKeycode: Boolean(event.hardwareKeycode),
    targetFamily,
    isBareMeta: isBareMetaKeyEvent(event),
    metaKey: Boolean(event.metaKey),
    ctrlKey: Boolean(event.ctrlKey),
    altKey: Boolean(event.altKey),
    code: event.code,
  };
  const rule = decideWorkspaceOrdered(rules, facts);
  return KEY_REMAP_APPLIERS[rule.action](event, rule);
}

export { MAC_TO_CTRL_PRIMARY_KEY_REMAP_RULES, REMOTE_HOST_SHORTCUT_FAMILY_TOKENS };
