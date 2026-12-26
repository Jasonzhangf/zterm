// @policy-table
import { resolvePaneProfileHeader } from '../react/pane-profile';
export interface TerminalLayoutProfile {
  mode: 'single-pane' | 'phone-portrait-vertical-group' | 'tablet-portrait-horizontal-group' | 'split-default' | 'split-landscape';
  header: {
    outerPadding: string;
    rowGap: string;
    paneGap: string;
    backButtonSize: string;
    backButtonRadius: string;
    backButtonFontSize: string;
    panePadding: string;
    paneRadius: string;
    paneBadgeMinWidth: string;
    paneBadgeHeight: string;
    paneScrollerMinHeight: string;
    tabMinWidthActive: string;
    tabMaxWidthActive: string;
    tabMinWidthIdle: string;
    tabMaxWidthIdle: string;
    tabMinHeight: string;
    tabRadius: string;
    tabFontSize: string;
    tabActivePadding: string;
    tabIdlePadding: string;
    closeButtonRight: string;
    plusButtonSize: string;
    plusButtonRadius: string;
    plusButtonFontSize: string;
  };
  stage: {
    outerMargin: string;
    containerRadius: string;
    paneGap: string;
    rowBottomPadding: string;
    paneRadius: string;
  };
  quickBar: {
    touchSafeOffsetPx: number;
    shellMode: 'inline' | 'floating-collapsed';
  };
}

export type TerminalSessionGroupLayoutMode = 'auto' | 'horizontal' | 'vertical';
export type TerminalSessionGroupLayoutAxis = 'horizontal' | 'vertical';

export const TERMINAL_SESSION_GROUP_WIDE_ASPECT_RATIO = 0.4;

export const TERMINAL_SESSION_GROUP_LAYOUT_OPTIONS: readonly {
  id: TerminalSessionGroupLayoutMode;
  label: string;
  description: string;
}[] = [
  {
    id: 'auto',
    label: 'Auto',
    description: '按屏幕宽高比自动选择：窄屏上下，宽屏左右。',
  },
  {
    id: 'horizontal',
    label: 'Horizontal',
    description: '宽屏竖屏优先左右滚动；窄屏仍保持上下滚动。',
  },
  {
    id: 'vertical',
    label: 'Vertical',
    description: '宽屏竖屏也使用上下滚动；横屏仍保持左右滚动。',
  },
] as const;

function buildSplitLandscapeProfile(safeTopInsetPx: number): TerminalLayoutProfile {
  return {
    mode: 'split-landscape',
    header: resolvePaneProfileHeader('phoneSplitLandscape', safeTopInsetPx),
    stage: {
      outerMargin: '0 3px',
      containerRadius: '0',
      paneGap: '6px',
      rowBottomPadding: '0 0 2px',
      paneRadius: '12px',
    },
    quickBar: {
      touchSafeOffsetPx: 0,
      shellMode: 'inline',
    },
  };
}

function buildSplitDefaultProfile(safeTopInsetPx: number): TerminalLayoutProfile {
  return {
    mode: 'split-default',
    header: resolvePaneProfileHeader('phoneSplitDefault', safeTopInsetPx),
    stage: {
      outerMargin: '0 4px',
      containerRadius: '0',
      paneGap: '8px',
      rowBottomPadding: '0 0 2px',
      paneRadius: '14px',
    },
    quickBar: {
      touchSafeOffsetPx: 0,
      shellMode: 'inline',
    },
  };
}

function buildSinglePaneProfile(safeTopInsetPx: number): TerminalLayoutProfile {
  return {
    mode: 'single-pane',
    header: resolvePaneProfileHeader('phoneSingle', safeTopInsetPx),
    stage: {
      outerMargin: '0 4px',
      containerRadius: '14px',
      paneGap: '8px',
      rowBottomPadding: '0',
      paneRadius: '14px',
    },
    quickBar: {
      touchSafeOffsetPx: 0,
      shellMode: 'inline',
    },
  };
}

function buildPhonePortraitVerticalGroupProfile(safeTopInsetPx: number): TerminalLayoutProfile {
  return {
    ...buildSinglePaneProfile(safeTopInsetPx),
    mode: 'phone-portrait-vertical-group',
  };
}

function buildTabletPortraitHorizontalGroupProfile(safeTopInsetPx: number): TerminalLayoutProfile {
  return {
    ...buildSinglePaneProfile(safeTopInsetPx),
    mode: 'tablet-portrait-horizontal-group',
  };
}

export function normalizeTerminalSessionGroupLayoutMode(input: unknown): TerminalSessionGroupLayoutMode {
  return input === 'horizontal' || input === 'vertical' ? input : 'auto';
}

export function resolveTerminalSessionGroupLayoutAxis(options: {
  viewportWidth: number;
  viewportHeight: number;
  landscape?: boolean;
  mode?: TerminalSessionGroupLayoutMode | null;
}): TerminalSessionGroupLayoutAxis {
  const safeWidth = Math.max(0, Math.round(options.viewportWidth || 0));
  const safeHeight = Math.max(1, Math.round(options.viewportHeight || 1));
  return (options.landscape ?? safeWidth >= safeHeight)
    ? 'horizontal'
    : safeWidth / safeHeight <= TERMINAL_SESSION_GROUP_WIDE_ASPECT_RATIO
      ? 'vertical'
      : normalizeTerminalSessionGroupLayoutMode(options.mode) === 'vertical' ? 'vertical' : 'horizontal';
}

export function resolveTerminalLayoutProfile(options: {
  splitVisible: boolean;
  topInsetPx?: number;
  landscape?: boolean;
  sessionGroupVisible?: boolean;
  sessionGroupAxis?: TerminalSessionGroupLayoutAxis;
}): TerminalLayoutProfile {
  const safeTopInsetPx = Math.max(0, Math.round(options.topInsetPx || 0));
  return options.splitVisible
    ? (options.landscape
        ? buildSplitLandscapeProfile(safeTopInsetPx)
        : buildSplitDefaultProfile(safeTopInsetPx))
    : options.sessionGroupVisible && !options.landscape
      ? (options.sessionGroupAxis === 'horizontal'
          ? buildTabletPortraitHorizontalGroupProfile(safeTopInsetPx)
          : buildPhonePortraitVerticalGroupProfile(safeTopInsetPx))
      : buildSinglePaneProfile(safeTopInsetPx);
}
