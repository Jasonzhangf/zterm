import { createStorageSchemaTable } from '@zterm/shared';
import { DESIGN_TOKENS } from '@zterm/shared/react/design-tokens';

export function terminalThemeLabel(theme: { id: string; name: string }) {
  return theme.id === 'classic-dark' ? '跟随外观' : theme.name;
}

export const mobileTheme = {
  colors: {
    shell: 'var(--zterm-settings-background, #f5f5f2)',
    shellMuted: 'var(--zterm-settings-field, #ffffff)',
    canvas: 'var(--zterm-settings-background, #f5f5f2)',
    card: 'var(--zterm-settings-surface, #ffffff)',
    cardBorder: 'var(--zterm-settings-border, #e2e2dc)',
    cardSoft: 'var(--zterm-settings-field, #ffffff)',
    accent: 'var(--zterm-settings-accent, #1a1c1e)',
    accentSoft: 'color-mix(in srgb, var(--zterm-settings-accent, #1a1c1e) 10%, transparent)',
    textPrimary: 'var(--zterm-settings-text, #1a1c1e)',
    textSecondary: 'var(--zterm-settings-muted, #656b72)',
    textMuted: 'var(--zterm-settings-muted, #656b72)',
    danger: 'var(--zterm-settings-danger, #b4233a)',
    lightBg: 'var(--zterm-settings-background, #f5f5f2)',
    lightCard: 'var(--zterm-settings-surface, #ffffff)',
    lightBorder: 'var(--zterm-settings-border, #e2e2dc)',
    lightText: 'var(--zterm-settings-text, #1a1c1e)',
    lightMuted: 'var(--zterm-settings-muted, #656b72)',
    lightAccent: 'var(--zterm-settings-field, #ffffff)' },
  safeArea: {
    top: 'calc(16px + env(safe-area-inset-top, 0px))',
    bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' },
  // DESIGN.md §4 radius scale (control 6 / card 8 / menu 8 / overlay 10).
  radius: {
    page: 10,
    card: 8,
    pill: 8,
    button: 8 },
  // DESIGN.md §2: flat surfaces rely on 1px outlines, never drop shadows.
  shadow: {
    soft: 'none',
    strong: 'none' } };

export interface SettingsTheme {
  background: string;
  surface: string;
  field: string;
  text: string;
  muted: string;
  border: string;
  accent: string;
  accentText: string;
  danger: string;
  shadow: string;
  isDark: boolean;
}

// Single truth: settings theme presets derive from the DESIGN.md baseline tokens.
const SETTINGS_THEME_ROLE_TABLE = [
  ['background', 'background'],
  ['surface', 'surface'],
  ['field', 'surfaceRaised'],
  ['text', 'text'],
  ['muted', 'textMuted'],
  ['border', 'outline'],
  ['accent', 'primary'],
  ['accentText', 'onPrimary'],
  ['danger', 'danger'],
] as const;

function buildSettingsTheme(skin: 'dark' | 'light'): SettingsTheme {
  const tokens = DESIGN_TOKENS[skin];
  return {
    ...Object.fromEntries(SETTINGS_THEME_ROLE_TABLE.map(([key, role]) => [key, tokens[role]])) as Pick<SettingsTheme, 'background' | 'surface' | 'field' | 'text' | 'muted' | 'border' | 'accent' | 'accentText' | 'danger'>,
    shadow: 'none',
    isDark: skin === 'dark' };
}

export const SETTINGS_THEME_PRESET_TABLE: Readonly<Record<'dark' | 'light', SettingsTheme>> = Object.freeze({
  dark: buildSettingsTheme('dark'),
  light: buildSettingsTheme('light') });

const DARK_SHELL_SKIN_SET: ReadonlySet<string> = new Set(['black', 'blue']);

export function resolveSettingsTheme(shellSkin: string | undefined): SettingsTheme {
  return shellSkin && DARK_SHELL_SKIN_SET.has(shellSkin)
    ? SETTINGS_THEME_PRESET_TABLE.dark
    : SETTINGS_THEME_PRESET_TABLE.light;
}

export const REMOTE_WINDOW_NETWORK_POLICY_STORAGE_KEY =
  'zterm:remote-window:network-policy-v1';
export type RemoteWindowNetworkPolicy = 'auto' | 'weak-net-stable' | 'high-quality';

export const MOBILE_UI_STORAGE_SCHEMA_TABLE = createStorageSchemaTable({
  networkPolicy: {
    kind: 'enum',
    key: REMOTE_WINDOW_NETWORK_POLICY_STORAGE_KEY,
    fallback: 'auto' as RemoteWindowNetworkPolicy,
    allowed: ['auto', 'weak-net-stable', 'high-quality'] as const } });

export function readStoredNetworkPolicy(): RemoteWindowNetworkPolicy {
  return MOBILE_UI_STORAGE_SCHEMA_TABLE.networkPolicy.read();
}

export function writeStoredNetworkPolicy(policy: RemoteWindowNetworkPolicy) {
  MOBILE_UI_STORAGE_SCHEMA_TABLE.networkPolicy.write(policy);
}

export type SettingsNavigationCategoryId =
  | 'all'
  | 'connection'
  | 'terminal'
  | 'input'
  | 'remote-window'
  | 'system';

export interface SettingsDiagTargetMachineHandoff {
  label?: string;
  host?: string;
  port?: number;
}

export const SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE = createStorageSchemaTable(
  {
    initialCategory: {
      kind: 'enum',
      key: 'zterm:settings-initial-category',
      fallback: 'all' as SettingsNavigationCategoryId,
      allowed: ['all', 'connection', 'terminal', 'input', 'remote-window', 'system'] as const },
    expandRelayLogin: {
      kind: 'boolean',
      key: 'zterm:settings-expand-relay-login',
      fallback: false,
      trueLiteral: '1',
      falseLiteral: '0' },
    diagAutoRun: {
      kind: 'boolean',
      key: 'zterm:diag-auto-run',
      fallback: false,
      trueLiteral: '1',
      falseLiteral: '0' },
    diagTargetMachine: {
      kind: 'custom',
      key: 'zterm:diag-target-machine',
      fallback: null as SettingsDiagTargetMachineHandoff | null,
      parse: (raw) => (raw ? (JSON.parse(raw) as SettingsDiagTargetMachineHandoff) : null),
      serialize: (val) => (val ? JSON.stringify(val) : null) } },
  { scope: 'session' },
);

const NETWORK_POLICY_TRANSFORM_TABLE: Record<
  RemoteWindowNetworkPolicy,
  <T extends { maxBitrateBps: number; maxFrameRateFps: number; preference?: string }>(profile: T) => T
> = {
  'weak-net-stable': (profile) => ({
    ...profile,
    maxBitrateBps: Math.min(profile.maxBitrateBps, 2_500_000),
    maxFrameRateFps: Math.min(profile.maxFrameRateFps, 15),
    ...(profile.preference !== undefined ? { preference: 'smooth' } : {}) }),
  'high-quality': (profile) => ({
    ...profile,
    ...(profile.preference !== undefined ? { preference: 'quality' } : {}) }),
  auto: (profile) => profile };

export function applyNetworkPolicyToVideoProfile<T extends { maxBitrateBps: number; maxFrameRateFps: number; preference?: string }>(
  profile: T,
  policy: RemoteWindowNetworkPolicy,
): T {
  return (NETWORK_POLICY_TRANSFORM_TABLE[policy] ?? NETWORK_POLICY_TRANSFORM_TABLE.auto)(profile);
}

export interface RemoteWindowFavoriteAppEntry {
  favorite: boolean;
  alias?: string;
}

export type RemoteWindowPasteShortcut = 'cmd+v' | 'ctrl+v';
export const REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY = 'zterm:remote-window-favorite-apps:v1';
export const REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY = 'zterm:remote-window-paste-shortcut:v1';

export const REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE = createStorageSchemaTable({
  favoriteApps: {
    kind: 'custom',
    key: REMOTE_WINDOW_FAVORITE_APPS_STORAGE_KEY,
    fallback: {} as Record<string, RemoteWindowFavoriteAppEntry>,
    parse(raw) {
if ((!raw)) return {};
const parsed = JSON.parse(raw) as unknown;
if ((!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) throw new TypeError('corrupt remote-window favorite apps map');
const result: Record<string, RemoteWindowFavoriteAppEntry> = {};
for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) if ((val && typeof val === 'object' && typeof (val as RemoteWindowFavoriteAppEntry).favorite === 'boolean')) {
          const entry = val as RemoteWindowFavoriteAppEntry;
          result[key] = {
            favorite: entry.favorite,
            ...(typeof entry.alias === 'string' && entry.alias.trim() ? { alias: entry.alias.trim() } : {}) };
        }
return result;
},
    serialize: (favorites) => JSON.stringify(favorites) },
  pasteShortcut: {
    kind: 'enum',
    key: REMOTE_WINDOW_PASTE_SHORTCUT_STORAGE_KEY,
    fallback: 'cmd+v' as RemoteWindowPasteShortcut,
    allowed: ['cmd+v', 'ctrl+v'] as const },
  directIme: {
    kind: 'boolean',
    key: 'zterm:remote-window-direct-ime:v1',
    fallback: false,
    trueLiteral: '1',
    falseLiteral: '0' },
  activeDraft: {
    kind: 'custom',
    key: 'zterm:remote-window-active-draft:v1',
    fallback: '',
    parse: (raw) => raw || '',
    serialize: (val) => (val ? val : null) },
  quickbarDraft: {
    kind: 'custom',
    key: 'zterm:remote-window-quickbar-draft:v1',
    fallback: '',
    parse: (raw) => raw || '',
    serialize: (val) => (val ? val : null) },
  lastSentDraft: {
    kind: 'custom',
    key: 'zterm:remote-window-last-sent-draft:v1',
    fallback: '',
    parse: (raw) => raw || '',
    serialize: (val) => (val ? val : null) },
  workspaceDrafts: {
    kind: 'custom',
    key: 'zterm:remote-window-workspace-drafts:v1',
    fallback: {} as Record<string, string>,
    parse(raw) {
if ((!raw)) return {};
const parsed = JSON.parse(raw) as unknown;
if ((!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) return {};
const result: Record<string, string> = {};
for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if ((typeof v === 'string' && v.length > 0)) result[k] = v;
return result;
},
    serialize(drafts) {
      const entries = Object.entries(drafts).filter(([, v]) => typeof v === 'string' && v.length > 0).slice(-32);
      return entries.length ? JSON.stringify(Object.fromEntries(entries)) : null;
    } },
  autoCollapseAfterSend: {
    kind: 'boolean',
    key: 'zterm:remote-window-auto-collapse-after-send:v1',
    fallback: true,
    trueLiteral: '1',
    falseLiteral: '0' },
  enterPinMigrated: {
    kind: 'boolean',
    key: 'zterm:remote-window-shortcuts:enter-pin-v1',
    fallback: false,
    trueLiteral: '1',
    falseLiteral: '0' } });
