// @policy-table
import { evalV3ChipCold } from '../chips/v3-chip-wasm.js';

export type ExternalDropChoice = 'open-remote' | 'paste-path-remote' | 'send-hub' | 'cancel';

export type ExternalDropOutcome =
  | 'upload-and-open-remote'
  | 'upload-and-paste-path'
  | 'open-hub-target-picker'
  | 'cancel';

export interface ExternalDropOutcomeRule {
  readonly hasActiveRemotePanel: boolean;
  readonly choice: ExternalDropChoice;
  readonly outcome: ExternalDropOutcome;
}

// @table:decisions id=quick_transfer_policy.external_drop_outcome module=quick_transfer_policy object=FileHubItem
export const EXTERNAL_DROP_OUTCOME_RULES: readonly ExternalDropOutcomeRule[] = Object.freeze([
  { hasActiveRemotePanel: true, choice: 'open-remote', outcome: 'upload-and-open-remote' },
  { hasActiveRemotePanel: true, choice: 'paste-path-remote', outcome: 'upload-and-paste-path' },
  { hasActiveRemotePanel: true, choice: 'send-hub', outcome: 'open-hub-target-picker' },
  { hasActiveRemotePanel: true, choice: 'cancel', outcome: 'cancel' },
  { hasActiveRemotePanel: false, choice: 'open-remote', outcome: 'open-hub-target-picker' },
  { hasActiveRemotePanel: false, choice: 'paste-path-remote', outcome: 'open-hub-target-picker' },
  { hasActiveRemotePanel: false, choice: 'send-hub', outcome: 'open-hub-target-picker' },
  { hasActiveRemotePanel: false, choice: 'cancel', outcome: 'cancel' },
]);

export function decideExternalDropOutcome(
  hasActiveRemotePanel: boolean,
  choice: ExternalDropChoice,
): ExternalDropOutcome {
  return evalV3ChipCold<
    { has_active_remote_panel: boolean; choice: ExternalDropChoice },
    { outcome: ExternalDropOutcome }
  >('external_drop_outcome', {
    has_active_remote_panel: Boolean(hasActiveRemotePanel),
    choice,
  }).outcome;
}

export type RemoteFileOpenDisposition = 'open-default-app' | 'reveal-in-manager';

export const REMOTE_FILE_EXECUTABLE_EXTENSIONS: readonly string[] = Object.freeze([
  'sh',
  'command',
  'bash',
  'zsh',
  'csh',
  'fish',
  'exe',
  'bat',
  'cmd',
  'com',
  'ps1',
  'vbs',
  'msi',
  'dmg',
  'pkg',
  'app',
  'apk',
  'hap',
  'deb',
  'rpm',
  'run',
  'appimage',
  'jar',
  'scr',
  'pif',
]);

export interface RemoteFileOpenDispositionRule {
  readonly isExecutable: boolean;
  readonly disposition: RemoteFileOpenDisposition;
}

// @table:decisions id=quick_transfer_policy.remote_file_open_disposition module=quick_transfer_policy object=FileHubItem
export const REMOTE_FILE_OPEN_DISPOSITION_RULES: readonly RemoteFileOpenDispositionRule[] = Object.freeze([
  { isExecutable: true, disposition: 'reveal-in-manager' },
  { isExecutable: false, disposition: 'open-default-app' },
]);

export function decideRemoteFileOpenDisposition(fileName: string): RemoteFileOpenDisposition {
  return evalV3ChipCold<
    { file_name: string },
    { disposition: RemoteFileOpenDisposition; is_executable: boolean }
  >('remote_file_open_disposition', { file_name: fileName }).disposition;
}

export function resolveCollisionFreeFileName(
  existingNames: ReadonlySet<string> | readonly string[],
  fileName: string,
): string {
  return evalV3ChipCold<
    { existing_names: string[]; file_name: string },
    { file_name: string }
  >('collision_free_file_name', {
    existing_names: Array.from(existingNames),
    file_name: fileName,
  }).file_name;
}

function extractItemTargets(item: { readonly targets?: readonly string[] }): string[] {
  return [...(item.targets ?? [])];
}

export function filterFileHubItemsByAudience<T extends { readonly targets?: readonly string[] }>(
  items: readonly T[],
  currentDeviceKeys: readonly string[],
  showAll: boolean,
): T[] {
  const { indices } = evalV3ChipCold<
    { item_targets: string[][]; current_device_keys: string[]; show_all: boolean },
    { indices: number[] }
  >('file_hub_audience_indices', {
    item_targets: Array.from(items, extractItemTargets),
    current_device_keys: Array.from(currentDeviceKeys),
    show_all: Boolean(showAll),
  });
  function pickItemAt(idx: number): T {
    return items[idx];
  }
  return Array.from(indices, pickItemAt);
}

export type FileHubSortField = 'time' | 'name';

export type FileHubSortDirection = 'asc' | 'desc';

export interface FileHubSortRule {
  readonly field: FileHubSortField;
  readonly direction: FileHubSortDirection;
  readonly primary: 'time' | 'name';
  readonly sign: 1 | -1;
}

// @table:decisions id=quick_transfer_policy.file_hub_sort module=quick_transfer_policy object=FileHubItem
export const FILE_HUB_SORT_RULES: readonly FileHubSortRule[] = Object.freeze([
  { field: 'time', direction: 'asc', primary: 'time', sign: 1 },
  { field: 'time', direction: 'desc', primary: 'time', sign: -1 },
  { field: 'name', direction: 'asc', primary: 'name', sign: 1 },
  { field: 'name', direction: 'desc', primary: 'name', sign: -1 },
]);

function parseHubItemTimestamp(item: { readonly createdAt?: string; readonly updatedAt?: string }): number {
  const parsed = Date.parse(item.updatedAt || item.createdAt || '');
  return (Number.isFinite(parsed) && parsed) || 0;
}

function compareHubItemNames(leftName: string, rightName: string): number {
  return leftName.localeCompare(rightName, undefined, { numeric: true, sensitivity: 'base' });
}

interface SortableHubItem {
  readonly fileName: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly itemId?: string;
}

export function sortFileHubItems<T extends SortableHubItem>(
  items: readonly T[],
  field: FileHubSortField,
  direction: FileHubSortDirection,
): T[] {
  const rule = evalV3ChipCold<
    { field: FileHubSortField; direction: FileHubSortDirection },
    { primary: 'time' | 'name'; sign: 1 | -1 }
  >('file_hub_sort_rule', { field, direction });
  function compareHubItems(a: SortableHubItem, b: SortableHubItem): number {
    const timeDiff = parseHubItemTimestamp(a) - parseHubItemTimestamp(b);
    const nameDiff = compareHubItemNames(a.fileName, b.fileName);
    const primaryByKey: Record<'time' | 'name', number> = {
      time: timeDiff,
      name: nameDiff,
    };
    const tieByKey: Record<'time' | 'name', number> = {
      time: nameDiff,
      name: -timeDiff,
    };
    const idDiff = (a.itemId ?? '').localeCompare(b.itemId ?? '');
    return (primaryByKey[rule.primary] * rule.sign) || tieByKey[rule.primary] || idDiff;
  }
  return [...items].sort(compareHubItems);
}

function padTwoDigits(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatFileHubShortTime(iso?: string): string {
  const raw = iso?.trim() ?? '';
  const parsed = Date.parse(raw);
  const date = (raw && Number.isFinite(parsed) && new Date(parsed)) || null;
  return (
    (date && `${padTwoDigits(date.getMonth() + 1)}-${padTwoDigits(date.getDate())} ${padTwoDigits(date.getHours())}:${padTwoDigits(date.getMinutes())}`)
    || ''
  );
}

export const DEFAULT_DIRECT_INBOX_DIR = '~/Downloads/zterm-inbox';

export type HubTargetSendMode =
  | 'hub-shared'
  | 'direct-peer-host'
  | 'hub-targeted-push'
  | 'hub-offline-stage';

export interface HubTargetSendModeInput {
  readonly isHubTarget: boolean;
  readonly targetOnline: boolean;
  readonly hasDirectHost: boolean;
}

export interface HubTargetSendModeDecision {
  readonly mode: HubTargetSendMode;
  readonly route: 't2s-shared-hub' | 'direct-lan-p2p';
  readonly fallbackFromOffline: boolean;
}

// @table:decisions id=quick_transfer_policy.hub_target_send_mode module=quick_transfer_policy object=FileHubItem
export const HUB_TARGET_SEND_MODE_TABLE: Readonly<Record<string, HubTargetSendModeDecision>> = Object.freeze({
  'hub:online:host': { mode: 'hub-shared', route: 't2s-shared-hub', fallbackFromOffline: false },
  'hub:online:client': { mode: 'hub-shared', route: 't2s-shared-hub', fallbackFromOffline: false },
  'hub:offline:host': { mode: 'hub-shared', route: 't2s-shared-hub', fallbackFromOffline: false },
  'hub:offline:client': { mode: 'hub-shared', route: 't2s-shared-hub', fallbackFromOffline: false },
  'peer:online:host': { mode: 'direct-peer-host', route: 'direct-lan-p2p', fallbackFromOffline: false },
  'peer:online:client': { mode: 'hub-targeted-push', route: 't2s-shared-hub', fallbackFromOffline: false },
  'peer:offline:host': { mode: 'hub-offline-stage', route: 't2s-shared-hub', fallbackFromOffline: true },
  'peer:offline:client': { mode: 'hub-offline-stage', route: 't2s-shared-hub', fallbackFromOffline: true },
});

const HUB_KIND_LABEL: Readonly<Record<'true' | 'false', 'hub' | 'peer'>> = Object.freeze({
  true: 'hub',
  false: 'peer',
});
const ONLINE_LABEL: Readonly<Record<'true' | 'false', 'online' | 'offline'>> = Object.freeze({
  true: 'online',
  false: 'offline',
});
const HOST_KIND_LABEL: Readonly<Record<'true' | 'false', 'host' | 'client'>> = Object.freeze({
  true: 'host',
  false: 'client',
});

export function decideHubTargetSendMode(
  input: HubTargetSendModeInput,
  table: Readonly<Record<string, HubTargetSendModeDecision>> = HUB_TARGET_SEND_MODE_TABLE,
): HubTargetSendModeDecision {
  const key = `${HUB_KIND_LABEL[String(Boolean(input.isHubTarget)) as 'true' | 'false']}:${ONLINE_LABEL[String(Boolean(input.targetOnline)) as 'true' | 'false']}:${HOST_KIND_LABEL[String(Boolean(input.hasDirectHost)) as 'true' | 'false']}`;
  return table[key] ?? HUB_TARGET_SEND_MODE_TABLE['hub:online:host'];
}
