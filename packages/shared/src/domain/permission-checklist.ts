export type PermissionCheckStatus =
  | 'checking'
  | 'granted'
  | 'missing'
  | 'denied'
  | 'unsupported';

export interface PermissionItemConfig {
  id: string;
  title: string;
  description: string;
  required?: boolean;
  /** True when the OS opens a system settings page instead of an inline prompt. */
  opensSystemSettings?: boolean;
}

export interface PermissionCheckResult {
  status: PermissionCheckStatus;
  detail?: string;
}

export interface PermissionItemState extends PermissionItemConfig {
  status: PermissionCheckStatus;
  detail?: string;
  requesting: boolean;
}

export interface PermissionChecklistAdapter {
  platform: 'android' | 'mac';
  enabled: boolean;
  storageVersionKey?: string;
  items: readonly PermissionItemConfig[];
  checkAll(): Promise<Record<string, PermissionCheckResult>>;
  requestOne(id: string): Promise<PermissionCheckResult>;
  subscribeAppResume?: (onResume: () => void) => () => void;
  subscribePermissionChange?: (onChange: () => void) => () => void;
}

export interface PermissionChecklistSummary {
  total: number;
  grantedCount: number;
  pendingCount: number;
  allGranted: boolean;
  nextPendingId: string | null;
}

const SATISFIED_PERMISSION_STATUS_SET: ReadonlySet<PermissionCheckStatus> = new Set([
  'granted',
  'unsupported',
]);

export const PERMISSION_STATUS_LABEL_TABLE: Readonly<Record<PermissionCheckStatus, string>> = Object.freeze({
  granted: '已授权',
  denied: '未通过（需前往设置）',
  missing: '未授权',
  unsupported: '当前系统无需授权',
  checking: '检测中…',
});

export function isPermissionSatisfied(status: PermissionCheckStatus): boolean {
  return SATISFIED_PERMISSION_STATUS_SET.has(status);
}

export function buildInitialPermissionItems(
  configs: readonly PermissionItemConfig[],
): PermissionItemState[] {
  return configs.map((item) => ({
    ...item,
    status: 'checking',
    detail: undefined,
    requesting: false,
  }));
}

export function applyPermissionCheckResults(
  items: readonly PermissionItemState[],
  results: Record<string, PermissionCheckResult>,
): PermissionItemState[] {
  return items.map((item) => {
    const next = results[item.id];
    return next ? { ...item, status: next.status, detail: next.detail } : item;
  });
}

export function summarizePermissionChecklist(
  items: readonly PermissionItemState[],
): PermissionChecklistSummary {
  const total = items.length;
  let grantedCount = 0;
  let nextPendingId: string | null = null;
  for (const item of items) if ((isPermissionSatisfied(item.status))) grantedCount += 1;
    else if ((nextPendingId === null && item.status !== 'checking')) nextPendingId = item.id;
  const pendingCount = total - grantedCount;
  return {
    total,
    grantedCount,
    pendingCount,
    allGranted: total > 0 && pendingCount === 0,
    nextPendingId,
  };
}

export function detectLostPermissionIds(
  previouslyGrantedIds: readonly string[],
  items: readonly PermissionItemState[],
): string[] {
  const grantedSet = new Set(previouslyGrantedIds);
  return items
    .filter((item) => grantedSet.has(item.id) && item.status !== 'checking' && !isPermissionSatisfied(item.status))
    .map((item) => item.id);
}

export function mergePersistedGrantedIds(
  previouslyGrantedIds: readonly string[],
  items: readonly PermissionItemState[],
): string[] {
  const merged = new Set(previouslyGrantedIds);
  for (const item of items) {
    if (item.status === 'granted') {
      merged.add(item.id);
    }
  }
  return Array.from(merged).sort();
}

export function buildLostPermissionSignature(lostIds: readonly string[]): string {
  return [...lostIds].sort().join(',');
}

export function shouldAutoOpenPermissionChecklist(input: {
  enabled: boolean;
  hasChecked: boolean;
  allGranted: boolean;
  dismissedForCurrentInstall: boolean;
  lostPermissionCount?: number;
  currentLostSignature?: string;
  dismissedLostSignature?: string | null;
}): boolean {
  const hasUnhandledLoss = (input.lostPermissionCount ?? 0) > 0
    && (input.currentLostSignature ?? '') !== (input.dismissedLostSignature ?? '');
  return input.enabled
    && input.hasChecked
    && !input.allGranted
    && (!input.dismissedForCurrentInstall || hasUnhandledLoss);
}

export function formatPermissionStatusLabel(
  status: PermissionCheckStatus,
  requesting: boolean,
): string {
return (requesting) ? ('申请中…') : (PERMISSION_STATUS_LABEL_TABLE[status] ?? '检测中…');
}
