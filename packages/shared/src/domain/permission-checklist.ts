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
}

export interface PermissionChecklistSummary {
  total: number;
  grantedCount: number;
  pendingCount: number;
  allGranted: boolean;
  nextPendingId: string | null;
}

export function isPermissionSatisfied(status: PermissionCheckStatus): boolean {
  return status === 'granted' || status === 'unsupported';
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
    if (!next) {
      return item;
    }
    return {
      ...item,
      status: next.status,
      detail: next.detail,
    };
  });
}

export function summarizePermissionChecklist(
  items: readonly PermissionItemState[],
): PermissionChecklistSummary {
  const total = items.length;
  let grantedCount = 0;
  let nextPendingId: string | null = null;
  for (const item of items) {
    if (isPermissionSatisfied(item.status)) {
      grantedCount += 1;
    } else if (nextPendingId === null && item.status !== 'checking') {
      nextPendingId = item.id;
    }
  }
  const pendingCount = total - grantedCount;
  return {
    total,
    grantedCount,
    pendingCount,
    allGranted: total > 0 && pendingCount === 0,
    nextPendingId,
  };
}

export function shouldAutoOpenPermissionChecklist(input: {
  enabled: boolean;
  hasChecked: boolean;
  allGranted: boolean;
  dismissedForCurrentInstall: boolean;
}): boolean {
  return input.enabled
    && input.hasChecked
    && !input.allGranted
    && !input.dismissedForCurrentInstall;
}

export function formatPermissionStatusLabel(
  status: PermissionCheckStatus,
  requesting: boolean,
): string {
  if (requesting) return '申请中…';
  switch (status) {
    case 'granted':
      return '已授权';
    case 'denied':
      return '未通过（需前往设置）';
    case 'missing':
      return '未授权';
    case 'unsupported':
      return '当前系统无需授权';
    case 'checking':
    default:
      return '检测中…';
  }
}
