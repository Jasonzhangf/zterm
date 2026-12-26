// @policy-table
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';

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

// @table:decisions id=quick_transfer_policy.external_drop_outcome module=quick_transfer_policy object=TransferHubItemDeliveryPolicy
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
  return decideWorkspaceExact(EXTERNAL_DROP_OUTCOME_RULES, {
    hasActiveRemotePanel: Boolean(hasActiveRemotePanel),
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

const REMOTE_FILE_EXECUTABLE_EXTENSION_SET: ReadonlySet<string> = new Set(
  REMOTE_FILE_EXECUTABLE_EXTENSIONS,
);

const COMPOUND_ARCHIVE_EXTENSIONS: readonly string[] = Object.freeze([
  '.tar.gz',
  '.tar.bz2',
  '.tar.xz',
  '.tar.zst',
  '.tar.lz',
  '.tar.lzma',
]);

export interface RemoteFileOpenDispositionRule {
  readonly isExecutable: boolean;
  readonly disposition: RemoteFileOpenDisposition;
}

// @table:decisions id=quick_transfer_policy.remote_file_open_disposition module=quick_transfer_policy object=TransferHubItemDeliveryPolicy
export const REMOTE_FILE_OPEN_DISPOSITION_RULES: readonly RemoteFileOpenDispositionRule[] = Object.freeze([
  { isExecutable: true, disposition: 'reveal-in-manager' },
  { isExecutable: false, disposition: 'open-default-app' },
]);

function extractBaseName(fileName: string): string {
  const stripped = fileName.trim().replace(/[/\\]+$/, '');
  const parts = stripped.split(/[/\\]/);
  return parts[parts.length - 1] ?? '';
}

function extractLowerExtension(fileName: string): string {
  const baseName = extractBaseName(fileName);
  const lastDot = baseName.lastIndexOf('.');
  return lastDot > 0 && lastDot < baseName.length - 1
    ? baseName.slice(lastDot + 1).toLowerCase()
    : '';
}

export function decideRemoteFileOpenDisposition(fileName: string): RemoteFileOpenDisposition {
  const ext = extractLowerExtension(fileName);
  const isExecutable = REMOTE_FILE_EXECUTABLE_EXTENSION_SET.has(ext);
  return decideWorkspaceExact(REMOTE_FILE_OPEN_DISPOSITION_RULES, { isExecutable }).disposition;
}

function splitStemAndExtension(baseName: string): { readonly stem: string; readonly ext: string } {
  const lower = baseName.toLowerCase();
  const matchedCompound = COMPOUND_ARCHIVE_EXTENSIONS.find(
    (suffix) => lower.endsWith(suffix) && baseName.length > suffix.length,
  );
  const lastDot = baseName.lastIndexOf('.');
  return matchedCompound
    ? {
        stem: baseName.slice(0, baseName.length - matchedCompound.length),
        ext: baseName.slice(baseName.length - matchedCompound.length),
      }
    : lastDot > 0 && lastDot < baseName.length - 1
      ? {
          stem: baseName.slice(0, lastDot),
          ext: baseName.slice(lastDot),
        }
      : {
          stem: baseName,
          ext: '',
        };
}

export function resolveCollisionFreeFileName(
  existingNames: ReadonlySet<string> | readonly string[],
  fileName: string,
): string {
  const baseName = extractBaseName(fileName) || 'file';
  const existingLower = new Set(
    Array.from(existingNames, (name) => name.trim().toLowerCase()),
  );
  const hasBaseCollision = existingLower.has(baseName.toLowerCase());
  const { stem, ext } = splitStemAndExtension(baseName);
  const candidateNumbers = Array.from(
    { length: existingLower.size + 1 },
    (_, idx) => idx + 2,
  );
  const resolved = candidateNumbers
    .map((n) => `${stem} (${n})${ext}`)
    .find((candidate) => !existingLower.has(candidate.toLowerCase()));
  return hasBaseCollision ? (resolved ?? `${stem} (2)${ext}`) : baseName;
}

export function filterFileHubItemsByAudience<T extends { readonly targets?: readonly string[] }>(
  items: readonly T[],
  currentDeviceKeys: readonly string[],
  showAll: boolean,
): T[] {
  const normalizedKeys = new Set(
    currentDeviceKeys.map((key) => key.trim().toLowerCase()).filter(Boolean),
  );
  return items.filter((item) => {
    const normalizedTargets = (item.targets ?? [])
      .map((target) => target.trim().toLowerCase())
      .filter(Boolean);
    const matchesAllOrEmpty =
      normalizedTargets.length === 0
      || normalizedTargets.includes('all')
      || normalizedTargets.includes('*');
    const matchesCurrentDevice = normalizedTargets.some((target) => normalizedKeys.has(target));
    return showAll || matchesAllOrEmpty || matchesCurrentDevice;
  });
}

export type FileHubSortField = 'time' | 'name';

export type FileHubSortDirection = 'asc' | 'desc';

export interface FileHubSortRule {
  readonly field: FileHubSortField;
  readonly direction: FileHubSortDirection;
  readonly primary: 'time' | 'name';
  readonly sign: 1 | -1;
}

// @table:decisions id=quick_transfer_policy.file_hub_sort module=quick_transfer_policy object=TransferHubItemDeliveryPolicy
export const FILE_HUB_SORT_RULES: readonly FileHubSortRule[] = Object.freeze([
  { field: 'time', direction: 'asc', primary: 'time', sign: 1 },
  { field: 'time', direction: 'desc', primary: 'time', sign: -1 },
  { field: 'name', direction: 'asc', primary: 'name', sign: 1 },
  { field: 'name', direction: 'desc', primary: 'name', sign: -1 },
]);

function parseHubItemTimestamp(item: { readonly createdAt?: string; readonly updatedAt?: string }): number {
  const raw = item.updatedAt || item.createdAt || '';
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function compareHubItemNames(leftName: string, rightName: string): number {
  return leftName.localeCompare(rightName, undefined, { numeric: true, sensitivity: 'base' });
}

export function sortFileHubItems<
  T extends {
    readonly fileName: string;
    readonly createdAt?: string;
    readonly updatedAt?: string;
    readonly itemId?: string;
  },
>(
  items: readonly T[],
  field: FileHubSortField,
  direction: FileHubSortDirection,
): T[] {
  const rule = decideWorkspaceExact(FILE_HUB_SORT_RULES, { field, direction });
  return [...items].sort((a, b) => {
    const timeA = parseHubItemTimestamp(a);
    const timeB = parseHubItemTimestamp(b);
    const timeDiff = timeA - timeB;
    const nameDiff = compareHubItemNames(a.fileName, b.fileName);
    const primaryDiff = rule.primary === 'time' ? timeDiff : nameDiff;
    const signedPrimary = primaryDiff * rule.sign;
    const tieBreak = rule.primary === 'time' ? nameDiff : -timeDiff;
    const idDiff = (a.itemId ?? '').localeCompare(b.itemId ?? '');
    return signedPrimary !== 0 ? signedPrimary : (tieBreak !== 0 ? tieBreak : idDiff);
  });
}

export function formatFileHubShortTime(iso?: string): string {
  const raw = iso?.trim() ?? '';
  const parsed = raw ? Date.parse(raw) : Number.NaN;
  const date = Number.isFinite(parsed) ? new Date(parsed) : null;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return date
    ? `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    : '';
}
