/**
 * TerminalSessionDrawer 常量/色调表单化子模块（client.session_drawer_preview）。
 */
import type { TerminalSessionGroupSlotName } from '../../lib/session-group-viewport';
import type { TerminalSessionGroupLayoutAxis } from '../../lib/terminal-layout-profile';

export const DRAWER_WIDTH = '78vw';
export const DRAWER_MAX_WIDTH = '312px';
export const SWIPE_CLOSE_THRESHOLD_PX = 48;
export const SWIPE_CLOSE_VERTICAL_TOLERANCE_PX = 44;
export const UNSCOPED_HOST_GROUP_KEY = '__unscoped__';
export const UNSCOPED_HOST_GROUP_LABEL = '未绑定主机';

/** Minimum tap target for every interactive control in the drawer. */
export const DRAWER_TOUCH_TARGET_PX = 44;

export type DrawerSemanticTone =
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger'
  | 'neutral'
  | 'unclassified';

export interface DrawerRoleDescription {
  label: string;
  tone: DrawerSemanticTone;
}

export const COLLAB_ROLE_DESCRIPTION_TABLE: Readonly<Record<string, DrawerRoleDescription>> = Object.freeze({
  ceo: { label: 'CEO', tone: 'accent' },
  master: { label: 'Master', tone: 'success' },
  worker: { label: 'Worker', tone: 'warning' },
});

const UNCLASSIFIED_ROLE_DESCRIPTION: DrawerRoleDescription = {
  label: '未识别',
  tone: 'unclassified',
};

export function describeCollabRole(role: string | null | undefined): DrawerRoleDescription {
  const entry = role ? COLLAB_ROLE_DESCRIPTION_TABLE[role] : undefined;
  return entry ? { ...entry } : { ...UNCLASSIFIED_ROLE_DESCRIPTION };
}

export interface DrawerAgentStateDescription {
  label: string;
  tone: DrawerSemanticTone;
}

export const AGENT_STATE_DESCRIPTOR_TABLE: Readonly<Record<string, DrawerAgentStateDescription>> = Object.freeze({
  idle: { label: '空闲', tone: 'neutral' },
  working: { label: '工作中', tone: 'accent' },
  busy: { label: '忙碌', tone: 'accent' },
  running: { label: '运行中', tone: 'accent' },
  waiting: { label: '等待', tone: 'warning' },
  blocked: { label: '受阻', tone: 'warning' },
  offline: { label: '离线', tone: 'danger' },
  disconnected: { label: '离线', tone: 'danger' },
  error: { label: '异常', tone: 'danger' },
});

export function describeAgentState(agentState: string | null | undefined): DrawerAgentStateDescription | null {
  const raw = typeof agentState === 'string' ? agentState.trim() : '';
  if (!raw) {
    return null;
  }
  const key = raw.toLowerCase().replace(/[\s-]+/g, '_');
  const entry = AGENT_STATE_DESCRIPTOR_TABLE[key];
  return entry ? { ...entry } : { label: raw, tone: 'neutral' };
}

interface SessionGroupSlotStyleSpec {
  readonly resolveLabel: (axis: TerminalSessionGroupLayoutAxis) => string;
  readonly color: string;
  readonly background: string;
  readonly border: string;
}

export const SESSION_GROUP_SLOT_TONE_TABLE: Readonly<Record<TerminalSessionGroupSlotName, SessionGroupSlotStyleSpec>> = Object.freeze({
  top: {
    resolveLabel: (axis) => (axis === 'horizontal' ? '左侧' : '上方'),
    color: 'var(--zterm-settings-accent)',
    background: 'var(--zterm-skeu-material-active)',
    border: 'var(--zterm-settings-accent-border)',
  },
  center: {
    resolveLabel: () => '中间',
    color: 'var(--zterm-settings-accent)',
    background: 'var(--zterm-skeu-material-active)',
    border: 'var(--zterm-settings-accent-border)',
  },
  bottom: {
    resolveLabel: (axis) => (axis === 'horizontal' ? '右侧' : '下方'),
    color: 'var(--zterm-settings-text)',
    background: 'var(--zterm-settings-field)',
    border: 'var(--zterm-settings-border)',
  },
});

export function resolveSessionGroupSlotTone(
  slot: TerminalSessionGroupSlotName | null | undefined,
  axis: TerminalSessionGroupLayoutAxis = 'vertical',
) {
  const spec = slot ? SESSION_GROUP_SLOT_TONE_TABLE[slot] : undefined;
  if (!spec) {
    return null;
  }
  return {
    label: spec.resolveLabel(axis),
    color: spec.color,
    background: spec.background,
    border: spec.border,
  };
}

export function shortenFolderLabel(cwd: string): string {
  const trimmed = cwd.trim();
  if (!trimmed || trimmed === 'cwd 未知') {
    return trimmed === 'cwd 未知' ? '未知目录' : trimmed;
  }
  const normalized = trimmed.replace(/\/+$/, '');
  const lastSegment = normalized.split('/').filter(Boolean).pop();
  return lastSegment || normalized || '未知目录';
}
