// @policy-table
import { makeV3Chip } from '../chips/v3-chip-wasm.js';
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

interface LayoutProfileChipRequest {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly landscape?: boolean;
  readonly rawMode?: string;
  readonly splitVisible?: boolean;
  readonly sessionGroupVisible?: boolean;
}

interface LayoutProfileChipResponse {
  readonly mode: TerminalSessionGroupLayoutMode;
  readonly modeLabel: string;
  readonly axis: TerminalSessionGroupLayoutAxis;
  readonly profileKind: TerminalLayoutProfile['mode'];
}

const evalTerminalLayoutProfileChip = makeV3Chip<
  LayoutProfileChipRequest,
  LayoutProfileChipResponse
>('terminal_layout_profile_resolve');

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

interface ProfileBuilderEntry {
  build(safeTopInsetPx: number): TerminalLayoutProfile;
}

const PROFILE_BUILDERS: Readonly<Record<TerminalLayoutProfile['mode'], ProfileBuilderEntry>> = {
  'single-pane': { build: buildSinglePaneProfile },
  'phone-portrait-vertical-group': { build: buildPhonePortraitVerticalGroupProfile },
  'tablet-portrait-horizontal-group': { build: buildTabletPortraitHorizontalGroupProfile },
  'split-default': { build: buildSplitDefaultProfile },
  'split-landscape': { build: buildSplitLandscapeProfile },
};

const AXIS_TO_VIEWPORT: Readonly<Record<TerminalSessionGroupLayoutAxis, { readonly viewportWidth: number; readonly viewportHeight: number; readonly rawMode: TerminalSessionGroupLayoutMode }>> = {
  horizontal: { viewportWidth: 760, viewportHeight: 1024, rawMode: 'horizontal' },
  vertical: { viewportWidth: 360, viewportHeight: 900, rawMode: 'vertical' },
};

export function normalizeTerminalSessionGroupLayoutMode(input: unknown): TerminalSessionGroupLayoutMode {
  return evalTerminalLayoutProfileChip({
    viewportWidth: 390,
    viewportHeight: 844,
    rawMode: (typeof input === 'string' && input) || '',
  }).mode;
}

export function resolveTerminalSessionGroupLayoutAxis(options: {
  viewportWidth: number;
  viewportHeight: number;
  landscape?: boolean;
  mode?: TerminalSessionGroupLayoutMode | null;
}): TerminalSessionGroupLayoutAxis {
  return evalTerminalLayoutProfileChip({
    viewportWidth: Math.max(0, Math.round(options.viewportWidth || 0)),
    viewportHeight: Math.max(1, Math.round(options.viewportHeight || 1)),
    landscape: options.landscape,
    rawMode: options.mode ?? 'auto',
  }).axis;
}

export function resolveTerminalLayoutProfile(options: {
  splitVisible: boolean;
  topInsetPx?: number;
  landscape?: boolean;
  sessionGroupVisible?: boolean;
  sessionGroupAxis?: TerminalSessionGroupLayoutAxis;
}): TerminalLayoutProfile {
  const safeTopInsetPx = Math.max(0, Math.round(options.topInsetPx || 0));
  const synthetic = AXIS_TO_VIEWPORT[options.sessionGroupAxis ?? 'vertical'];
  const resolved = evalTerminalLayoutProfileChip({
    viewportWidth: synthetic.viewportWidth,
    viewportHeight: synthetic.viewportHeight,
    landscape: Boolean(options.landscape),
    rawMode: synthetic.rawMode,
    splitVisible: Boolean(options.splitVisible),
    sessionGroupVisible: Boolean(options.sessionGroupVisible),
  });
  return PROFILE_BUILDERS[resolved.profileKind].build(safeTopInsetPx);
}
