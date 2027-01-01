/**
 * Canonical flat, neutral-first UI design tokens honoring `~/.agents/DESIGN.md`.
 *
 * Pure declarative token tables:
 * - Zero gradients, drop shadows, text shadows, glows, blur, or left accent bars.
 * - Neutral selection/hover overlays only (never accent-filled rows).
 * - Full-weight readable typography (>= 11px floor) and balanced icon sizes.
 * - Compact 4px-based spacing scale and unified 6/7/8/10px corner radii.
 */

export const DESIGN_BASELINE_SOURCE = "~/.agents/DESIGN.md";

const DARK_COLORS = Object.freeze({
  primary: "#eceef0",
  onPrimary: "#0d0f11",
  background: "#0d0f11",
  surface: "#14171a",
  surfaceRaised: "#1b1f24",
  outline: "#252a30",
  outlineStrong: "#3b434c",
  text: "#eceef0",
  textMuted: "#9aa1aa",
  selection: "#25282b",
  selectedStrong: "#2c3034",
  accent: "#7fa8cc",
  focus: "#9ec0df",
  success: "#63c79b",
  warning: "#e0b35e",
  danger: "#ee8178",
  info: "#86b8dc",
  waiting: "#c0a2e6",
  neutral: "#858d96",
});

const LIGHT_COLORS = Object.freeze({
  primary: "#1a1c1e",
  onPrimary: "#ffffff",
  background: "#f5f5f2",
  surface: "#ffffff",
  surfaceRaised: "#ffffff",
  outline: "#e2e2dc",
  outlineStrong: "#c8c8c0",
  text: "#1a1c1e",
  textMuted: "#656b72",
  selection: "#e4e4e1",
  selectedStrong: "#dcdcd8",
  accent: "#3f6f95",
  focus: "#3f6f95",
  success: "#2d7f5b",
  warning: "#9a6c16",
  danger: "#b64038",
  info: "#356c96",
  waiting: "#6c4b9e",
  neutral: "#656b72",
});

const SANS_STACK =
  "-apple-system, BlinkMacSystemFont, SF Pro Text, PingFang SC, Segoe UI, sans-serif";
const MONO_STACK = "SF Mono, ui-monospace, Menlo, Consolas, monospace";

export const DESIGN_TYPOGRAPHY = Object.freeze({
  pageTitle: Object.freeze({ fontFamily: SANS_STACK, fontSizePx: 20, fontWeight: 680, lineHeight: 1.25 }),
  sectionTitle: Object.freeze({ fontFamily: SANS_STACK, fontSizePx: 15, fontWeight: 650, lineHeight: 1.3 }),
  rowTitle: Object.freeze({ fontFamily: SANS_STACK, fontSizePx: 13.5, fontWeight: 600, lineHeight: 1.3 }),
  rowMeta: Object.freeze({ fontFamily: SANS_STACK, fontSizePx: 11.5, fontWeight: 500, lineHeight: 1.35 }),
  bodyReading: Object.freeze({ fontFamily: SANS_STACK, fontSizePx: 15, fontWeight: 400, lineHeight: 1.56 }),
  bodyMessage: Object.freeze({ fontFamily: SANS_STACK, fontSizePx: 14.5, fontWeight: 400, lineHeight: 1.5 }),
  micro: Object.freeze({ fontFamily: SANS_STACK, fontSizePx: 11, fontWeight: 500, lineHeight: 1.3 }),
  mono: Object.freeze({ fontFamily: MONO_STACK, fontSizePx: 12.5, fontWeight: 400, lineHeight: 1.45 }),
});

export const DESIGN_SPACING_PX = Object.freeze({
  xxs: 2,
  xs: 4,
  sm: 6,
  md: 8,
  lg: 12,
  xl: 16,
});

export const DESIGN_RADIUS_PX = Object.freeze({
  sm: 6,
  md: 7,
  lg: 8,
  xl: 10,
  sheet: 14,
  pill: 999,
});

export const DESIGN_ICON_PX = Object.freeze({
  nav: 18,
  tool: 16,
  inline: 14,
  touchTargetMin: 32,
});

export const DESIGN_LAYOUT_PX = Object.freeze({
  minViewportWidth: 390,
  sidebarDesktop: 260,
  sidebarThreeCol: 264,
  mainColFoldable: 800,
  mainColDesktop: 860,
  mainColWide: 900,
  contextDrawer: 416,
  rightOverlayDrawerMax: 440,
  topBarHeight: 44,
  sidebarProjectRowHeight: 36,
  sidebarRowGap: 2,
  boardColGap: 8,
  boardCardGap: 5,
  maxSurfaceLayers: 2,
});

export const DESIGN_ELEVATION = Object.freeze({
  boxShadow: "none",
  textShadow: "none",
  backgroundImage: "none",
  backdropFilter: "none",
  hoverFilter: "none",
  leftAccentBar: false,
  gradientAllowed: false,
  glowAllowed: false,
  scaleHoverAllowed: false,
  translateYHoverAllowed: false,
  neutralSelectionOnly: true,
});

export const DESIGN_MOTION = Object.freeze({
  durationMinMs: 120,
  durationMaxMs: 180,
  easing: "cubic-bezier(0.2, 0, 0, 1)",
  springAllowed: false,
  respectReducedMotion: true,
});

export const DESIGN_FLOOR = Object.freeze({
  minVisibleFontPx: 11,
  minInlineCodeFontPx: 12,
  minSessionTitleFontPx: 13,
  minInlineIconPx: 14,
  minTouchTargetPx: 32,
  minViewportWidthPx: 390,
  maxSpacingPx: 16,
  spacingUnitPx: 4,
  allowedWeights: Object.freeze([400, 500, 600, 650, 680]),
});

const THEME_TABLE = new Map([
  ["dark", DARK_COLORS],
  ["light", LIGHT_COLORS],
]);

const DESIGN_TOKEN_ENTRY_KEYS = Object.freeze([
  ["--zt-primary", "primary"],
  ["--zt-on-primary", "onPrimary"],
  ["--zt-bg", "background"],
  ["--zt-surface", "surface"],
  ["--zt-surface-raised", "surfaceRaised"],
  ["--zt-outline", "outline"],
  ["--zt-outline-strong", "outlineStrong"],
  ["--zt-text", "text"],
  ["--zt-text-muted", "textMuted"],
  ["--zt-selection", "selection"],
  ["--zt-selected-strong", "selectedStrong"],
  ["--zt-accent", "accent"],
  ["--zt-focus", "focus"],
  ["--zt-success", "success"],
  ["--zt-warning", "warning"],
  ["--zt-danger", "danger"],
  ["--zt-info", "info"],
  ["--zt-waiting", "waiting"],
  ["--zt-neutral", "neutral"],
]);

/**
 * Resolve a complete immutable token bundle for `"dark"` or `"light"` theme.
 * Fails closed on unknown theme names.
 *
 * @param {"dark" | "light"} [themeName="dark"]
 */
export function resolveThemeTokens(themeName = "dark") {
  const colors = THEME_TABLE.get(themeName);
  if (!colors) {
    throw new RangeError(`UNKNOWN_THEME: unsupported theme "${String(themeName)}"`);
  }
  return Object.freeze({
    theme: themeName,
    source: DESIGN_BASELINE_SOURCE,
    colors,
    typography: DESIGN_TYPOGRAPHY,
    spacingPx: DESIGN_SPACING_PX,
    radiusPx: DESIGN_RADIUS_PX,
    iconPx: DESIGN_ICON_PX,
    layoutPx: DESIGN_LAYOUT_PX,
    elevation: DESIGN_ELEVATION,
    motion: DESIGN_MOTION,
    floor: DESIGN_FLOOR,
  });
}

/**
 * Project a theme's flat colors and spacing into CSS custom properties.
 *
 * @param {"dark" | "light"} [themeName="dark"]
 */
export function tokensToCssVariables(themeName = "dark") {
  const bundle = resolveThemeTokens(themeName);
  const vars = {};
  for (const [cssKey, colorKey] of DESIGN_TOKEN_ENTRY_KEYS) {
    vars[cssKey] = bundle.colors[colorKey];
  }
  vars["--zt-radius-sm"] = `${bundle.radiusPx.sm}px`;
  vars["--zt-radius-md"] = `${bundle.radiusPx.md}px`;
  vars["--zt-radius-lg"] = `${bundle.radiusPx.lg}px`;
  vars["--zt-radius-xl"] = `${bundle.radiusPx.xl}px`;
  vars["--zt-shadow"] = bundle.elevation.boxShadow;
  vars["--zt-bg-image"] = bundle.elevation.backgroundImage;
  vars["--zt-space-unit"] = `${bundle.floor.spacingUnitPx}px`;
  return Object.freeze(vars);
}

function isNeutralHex(hex) {
  if (typeof hex !== "string" || !/^#[0-9a-fA-F]{6}$/.test(hex)) {
    return false;
  }
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return Math.max(r, g, b) - Math.min(r, g, b) <= 12;
}

/**
 * Verify a token bundle satisfies all `~/.agents/DESIGN.md` hard floors.
 *
 * @param {ReturnType<typeof resolveThemeTokens>} bundle
 */
export function verifyDesignFloor(bundle) {
  const violations = [];
  const elev = bundle?.elevation;
  const flatChecks = [
    ["elevation.boxShadow", elev?.boxShadow === "none"],
    ["elevation.textShadow", elev?.textShadow === "none"],
    ["elevation.backgroundImage", elev?.backgroundImage === "none"],
    ["elevation.backdropFilter", elev?.backdropFilter === "none"],
    ["elevation.hoverFilter", elev?.hoverFilter === "none"],
    ["elevation.leftAccentBar", elev?.leftAccentBar === false],
    ["elevation.gradientAllowed", elev?.gradientAllowed === false],
    ["elevation.glowAllowed", elev?.glowAllowed === false],
    ["elevation.scaleHoverAllowed", elev?.scaleHoverAllowed === false],
    ["elevation.translateYHoverAllowed", elev?.translateYHoverAllowed === false],
    ["elevation.neutralSelectionOnly", elev?.neutralSelectionOnly === true],
  ];
  for (const [label, ok] of flatChecks) {
    if (!ok) {
      violations.push(`FLAT_FLOOR_VIOLATION:${label}`);
    }
  }

  const colors = bundle?.colors;
  if (!isNeutralHex(colors?.selection) || !isNeutralHex(colors?.selectedStrong)) {
    violations.push("NEUTRAL_SELECTION_VIOLATION:selection_must_be_achromatic");
  }
  if (colors?.selection === colors?.accent || colors?.selectedStrong === colors?.accent) {
    violations.push("NEUTRAL_SELECTION_VIOLATION:selection_matches_accent");
  }

  for (const [role, spec] of Object.entries(bundle?.typography ?? {})) {
    if (spec.fontSizePx < DESIGN_FLOOR.minVisibleFontPx) {
      violations.push(`TYPOGRAPHY_FLOOR_VIOLATION:${role}`);
    }
  }

  for (const [step, px] of Object.entries(bundle?.spacingPx ?? {})) {
    if (px <= 0 || px > DESIGN_FLOOR.maxSpacingPx) {
      violations.push(`SPACING_FLOOR_VIOLATION:${step}`);
    }
  }

  if ((bundle?.iconPx?.inline ?? 0) < DESIGN_FLOOR.minInlineIconPx) {
    violations.push("ICON_FLOOR_VIOLATION:inline");
  }
  if ((bundle?.iconPx?.touchTargetMin ?? 0) < DESIGN_FLOOR.minTouchTargetPx) {
    violations.push("TOUCH_TARGET_FLOOR_VIOLATION:touchTargetMin");
  }

  return Object.freeze({
    ok: violations.length === 0,
    violations: Object.freeze(violations),
  });
}

export const DESIGN_TOKENS = resolveThemeTokens("dark");
