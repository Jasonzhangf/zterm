// @policy-table
import { resolvePaneProfile, type PaneProfile } from '@zterm/shared';
import type { CornerSlotId, OverlayKind } from './module-config';

export type ShellDeviceFormFactor = 'phone' | 'tablet';

export type ShellOrientation = 'portrait' | 'landscape';

export type ShellViewportMode =
  | 'phone-portrait'
  | 'phone-landscape'
  | 'tablet-portrait'
  | 'tablet-landscape';

export type ShellGridLayoutId = '1x1' | '1x2' | '2x1' | '1+2';

export interface ShellSafeAreaInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface ShellViewportInput {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly safeAreaInsets?: Partial<ShellSafeAreaInsets>;
  readonly keyboardHeightPx?: number;
  readonly splitActive?: boolean;
}

export interface CornerOverlayPresentation {
  readonly slot: CornerSlotId;
  readonly effectiveOverlayKind: OverlayKind;
  readonly maxWidthPx: number;
  readonly maxWidthVw: number;
  readonly maxHeightDvh: number;
  readonly anchorOffsetVerticalPx: number;
  readonly anchorOffsetHorizontalPx: number;
}

export interface ShellViewportProfile {
  readonly mode: ShellViewportMode;
  readonly formFactor: ShellDeviceFormFactor;
  readonly orientation: ShellOrientation;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly shortSidePx: number;
  readonly tabletBreakpointPx: number;
  readonly allowedGridLayouts: readonly ShellGridLayoutId[];
  readonly defaultGridLayout: ShellGridLayoutId;
  readonly maxSimultaneousWindows: 1 | 2 | 3;
  readonly triggerPillHeightPx: number;
  readonly idleTriggerOpacity: number;
  readonly safeArea: ShellSafeAreaInsets;
  readonly keyboardHeightPx: number;
  readonly topTriggerOffsetPx: number;
  readonly bottomTriggerLiftPx: number;
  readonly paneProfile: PaneProfile;
  readonly corners: Readonly<Record<CornerSlotId, CornerOverlayPresentation>>;
}

export const SHELL_TABLET_SHORT_SIDE_PX = 600;

function sanitizeDimension(value: number, fallback: number): number {
return (!Number.isFinite(value) || value <= 0) ? (() => {
    return fallback;
  })() : (() => {
return Math.round(value);
})();
}

function sanitizeInset(value: number | undefined): number {
return (typeof value !== 'number' || !Number.isFinite(value) || value < 0) ? (() => {
    return 0;
  })() : (() => {
return Math.round(value);
})();
}

export const SHELL_VIEWPORT_MODE_SPEC_TABLE: Readonly<
  Record<string, { readonly allowedGridLayouts: readonly ShellGridLayoutId[]; readonly maxSimultaneousWindows: 1 | 2 | 3; readonly triggerPillHeightPx: number }>
> = Object.freeze({
  'phone-portrait': { allowedGridLayouts: Object.freeze(['1x1'] as const), maxSimultaneousWindows: 1, triggerPillHeightPx: 36 },
  'phone-landscape': { allowedGridLayouts: Object.freeze(['1x1'] as const), maxSimultaneousWindows: 1, triggerPillHeightPx: 32 },
  'tablet-portrait': { allowedGridLayouts: Object.freeze(['1x1', '1x2'] as const), maxSimultaneousWindows: 2, triggerPillHeightPx: 38 },
  'tablet-landscape': { allowedGridLayouts: Object.freeze(['1x1', '2x1', '1+2'] as const), maxSimultaneousWindows: 3, triggerPillHeightPx: 38 },
});

export function resolveShellViewportProfile(
  input: ShellViewportInput,
): ShellViewportProfile {
  const widthPx = sanitizeDimension(input.widthPx, 390);
  const heightPx = sanitizeDimension(input.heightPx, 844);
  const shortSidePx = Math.min(widthPx, heightPx);
  const formFactor: ShellDeviceFormFactor =
    shortSidePx >= SHELL_TABLET_SHORT_SIDE_PX ? 'tablet' : 'phone';

  const orientation: ShellOrientation =
    formFactor === 'tablet'
      ? widthPx >= heightPx
        ? 'landscape'
        : 'portrait'
      : widthPx > heightPx
        ? 'landscape'
        : 'portrait';

  const mode: ShellViewportMode = `${formFactor}-${orientation}`;

  const safeArea: ShellSafeAreaInsets = Object.freeze({
    top: sanitizeInset(input.safeAreaInsets?.top),
    right: sanitizeInset(input.safeAreaInsets?.right),
    bottom: sanitizeInset(input.safeAreaInsets?.bottom),
    left: sanitizeInset(input.safeAreaInsets?.left),
  });

  const keyboardHeightPx = sanitizeInset(input.keyboardHeightPx);
  const edgeMarginPx = formFactor === 'tablet' ? 14 : orientation === 'landscape' ? 10 : 12;
  const topAnchorPx = safeArea.top + edgeMarginPx;
  const bottomTriggerLiftPx = safeArea.bottom + keyboardHeightPx + edgeMarginPx;

  const modeSpec = SHELL_VIEWPORT_MODE_SPEC_TABLE[mode] ?? SHELL_VIEWPORT_MODE_SPEC_TABLE['tablet-landscape']!;
  const { allowedGridLayouts, maxSimultaneousWindows, triggerPillHeightPx } = modeSpec;

  const paneProfile = resolvePaneProfile({
    platform: formFactor,
    splitVisible: Boolean(input.splitActive) && maxSimultaneousWindows > 1,
    landscape: orientation === 'landscape',
    topInsetPx: safeArea.top,
  });

  const buildCornerPresentation = (slot: CornerSlotId): CornerOverlayPresentation => {
const isTop = slot === 'tl' || slot === 'tr';
const isLeft = slot === 'tl' || slot === 'bl';
const horizontalInset = isLeft ? safeArea.left : safeArea.right;
const verticalAnchorPx = (isTop ? topAnchorPx : bottomTriggerLiftPx) + triggerPillHeightPx;
return (mode === 'phone-portrait') ? (() => {
      return Object.freeze({
        slot,
        effectiveOverlayKind: isTop ? 'popover' : 'sheet-bottom',
        maxWidthPx: Math.max(280, widthPx - 24),
        maxWidthVw: 94,
        maxHeightDvh: isTop ? 62 : 55,
        anchorOffsetVerticalPx: verticalAnchorPx + 8,
        anchorOffsetHorizontalPx: horizontalInset + edgeMarginPx,
      });
    })() : (mode === 'phone-landscape') ? (() => {
      return Object.freeze({
        slot,
        effectiveOverlayKind: 'popover',
        maxWidthPx: 320,
        maxWidthVw: 48,
        maxHeightDvh: 78,
        anchorOffsetVerticalPx: verticalAnchorPx + 6,
        anchorOffsetHorizontalPx: horizontalInset + edgeMarginPx,
      });
    })() : (() => {
const tabletCardWidthPx = mode === 'tablet-landscape' ? 360 : 340;
return Object.freeze({
      slot,
      effectiveOverlayKind: 'popover',
      maxWidthPx: tabletCardWidthPx,
      maxWidthVw: mode === 'tablet-landscape' ? 40 : 52,
      maxHeightDvh: 68,
      anchorOffsetVerticalPx: verticalAnchorPx + 10,
      anchorOffsetHorizontalPx: horizontalInset + edgeMarginPx,
    });
})();
};

  return Object.freeze({
    mode,
    formFactor,
    orientation,
    widthPx,
    heightPx,
    shortSidePx,
    tabletBreakpointPx: SHELL_TABLET_SHORT_SIDE_PX,
    allowedGridLayouts,
    defaultGridLayout: '1x1',
    maxSimultaneousWindows,
    triggerPillHeightPx,
    idleTriggerOpacity: 0.78,
    safeArea,
    keyboardHeightPx,
    topTriggerOffsetPx: topAnchorPx,
    bottomTriggerLiftPx,
    paneProfile,
    corners: Object.freeze({
      tl: buildCornerPresentation('tl'),
      tr: buildCornerPresentation('tr'),
      bl: buildCornerPresentation('bl'),
      br: buildCornerPresentation('br'),
    }),
  });
}

export function coerceGridLayoutForViewport(
  requestedLayout: ShellGridLayoutId,
  profile: ShellViewportProfile,
): ShellGridLayoutId {
return (profile.allowedGridLayouts.includes(requestedLayout)) ? (() => {
    return requestedLayout;
  })() : (profile.mode === 'tablet-portrait' && (requestedLayout === '2x1' || requestedLayout === '1+2')) ? (() => {
    return '1x2' as const;
  })() : (() => {
return profile.defaultGridLayout;
})();
}
