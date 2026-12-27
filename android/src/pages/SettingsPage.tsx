import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import type { OtaButtonView } from '@zterm/shared';
import { MinimalIcon } from '../components/ambient';
import {
  getDefaultBridgeServer,
  removeBridgeServer,
  sortBridgeServers,
  TERMINAL_FONT_SIZE_OPTIONS,
  TERMINAL_SHELL_SKIN_OPTIONS,
  type BridgeSettings,
} from '../lib/bridge-settings';
import { type AppUpdateManifest, type AppUpdatePreferences, type AppUpdateRollbackBackup } from '../lib/app-update';
import { isRuntimeDebugEnabled, setRuntimeDebugEnabled } from '../lib/runtime-debug';
import { SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE, mobileTheme, resolveSettingsTheme } from '../lib/mobile-ui';
import {
  TERMINAL_WIDTH_MODE_OPTIONS,
  updateBridgeSettingsTerminalWidthMode,
} from '../lib/terminal-width-mode-manager';
import {
  TERMINAL_SESSION_GROUP_LAYOUT_OPTIONS,
  getTerminalSessionGroupLayoutLabel,
  normalizeTerminalSessionGroupLayoutMode,
} from '../lib/terminal-layout-profile';
import type {
  AppUpdateManifestCandidate,
  SettingsUpdateUiSlot,
} from '../lib/plugin-settings-update/settings-update-contract';
import { ConnectionConfigSection } from '../components/settings/ConnectionConfigSection';
import { AndroidHostSettingsSection } from '../components/settings/AndroidHostSettingsSection';
import { FileHubSettingsSection } from '../components/settings/FileHubSettingsSection';
import type { VirtualMicPttKey } from '@zterm/shared/protocol';
import {
  VIRTUAL_MIC_PTT_KEY_OPTIONS,
  readStoredVirtualMicPttKey,
  writeStoredVirtualMicPttKey,
} from '../lib/virtual-mic/virtual-mic-ptt-config';
import {
  AmbientButton,
  AmbientInput,
  AmbientSelect,
} from '../components/ambient';
import {
  settingsCardGrid,
  settingsViewportPadding,
  SettingsSectionTitle,
  settingsSectionStyle,
} from '../components/settings/SettingsSection';
import { TerminalThemeSection } from '../components/settings/TerminalThemeSection';
import { CONTROL_DEPTH_OPTIONS, resolveTerminalRendererThemeForSkin, useEffectiveTerminalShellSkin } from '../lib/terminal-shell-skin';
import {
  REMOTE_WINDOW_VIDEO_PREFERENCES,
  readRemoteWindowVideoPreferenceGlobalDefault,
  writeRemoteWindowVideoPreferenceGlobalDefault,
} from '../lib/remote-window-video-quality';
import {
  REMOTE_WINDOW_TOUCH_SCROLL_FRACTION_OPTIONS,
  readRemoteWindowTouchScrollFraction,
  readRemoteWindowTouchScrollInverted,
  resolveTouchScrollFractionPreset,
  writeRemoteWindowTouchScrollFraction,
  writeRemoteWindowTouchScrollInverted,
} from '../components/terminal/remote-window-overlay-storage';
import type { Host, RemoteWindowVideoPreference, TraversalRelayDeviceSnapshot } from '../lib/types';
import { buildAppUpdateManifestCandidates, pickPreferredTailscaleManifestCandidate } from '../lib/app-update-relay-manifest';
import {
  clampConfigFormNumber,
  MIN_TERMINAL_CACHE_LINES,
  evaluateVisibleFormSections,
  readAutoRemoteAudioEnabled,
  readRemoteAudioRouteMode,
  subscribeAutoRemoteAudioEnabled,
  subscribeRemoteAudioRouteMode,
  runFourLayerNetworkDiagnostics,
  uploadFourLayerDiagnosticsReport,
  writeAutoRemoteAudioEnabled,
  writeRemoteAudioRouteMode,
  type BridgeSettingsWriteResult,
  type ConfigFormFieldRow,
  type ConfigFormSectionRow,
  type DiagnosticsUploadResult,
  type FourLayerDiagnosticsReport,
  type RemoteAudioRouteMode,
} from '@zterm/shared';
import type { AppUpdatePreferencesWriteResult } from '../lib/app-update-runtime';
import {
  normalizeSessionDrawerFilterConfig,
} from '../lib/plugin-session-drawer/session-drawer-visibility';
import { APP_PACKAGE_NAME } from '../lib/app-version';
import {
  decideSettingsDiagUploadTarget,
  decideSettingsLivePreviewReconcile,
  decideSettingsPlatformCapabilities,
  decideSettingsSaveCommitResult,
  decideSettingsUpdateManifestSync,
  detectSettingsPlatform,
} from './settings-page-policy';

interface SettingsPageProps {
  settings: BridgeSettings;
  savedConnections?: readonly Host[];
  relayDevices?: TraversalRelayDeviceSnapshot[];
  currentVersionName: string;
  currentVersionCode: number;
  updatePreferences: AppUpdatePreferences;
  latestManifest: AppUpdateManifest | null;
  updateChecking: boolean;
  updateInstalling: boolean;
  updateError: string | null;
  hasNewVersion: boolean;
  otaButtonView?: OtaButtonView;
  hasUpdateIgnorePolicy: boolean;
  permissionPendingCount?: number;
  onOpenPermissionChecklist?: () => void;
  onSave: (settings: BridgeSettings) => BridgeSettingsWriteResult;
  onRelaySettingsChange?: (settings: BridgeSettings['traversalRelay']) => void;
  onUpdatePreferencesChange: (next: AppUpdatePreferences) => AppUpdatePreferencesWriteResult;
  onCheckForUpdate: (
    next: AppUpdatePreferences,
    manifestCandidates: AppUpdateManifestCandidate[],
  ) => void;
  onInstallUpdate: () => void;
  onResetUpdateIgnorePolicy: () => void;
  rollbackBackup?: AppUpdateRollbackBackup | null;
  isRollingBack?: boolean;
  onRollback?: () => void;
  rollbackToPreviousEntry?: import('../lib/app-update').AppUpdateRollbackEntry | null;
  onRollbackToPrevious?: () => void;
  onExportConfig?: () => void;
  onImportConfig?: () => void;
  configExporting?: boolean;
  configImporting?: boolean;
  onTerminalThemeChange?: (themeId: BridgeSettings['terminalThemeId']) => void;
  onTerminalShellSkinChange?: (skin: BridgeSettings['terminalShellSkin']) => void;
  onRaisedControlsChange?: (raised: boolean) => void;
  renderSettingsUpdate?: SettingsUpdateUiSlot['render'];
  onBack: () => void;
}

function ToggleGlyph({ checked }: { checked: boolean }) {
  return <MinimalIcon name={checked ? 'check' : 'circle'} size={18} />;
}

type SettingsCategoryId = 'all' | 'connection' | 'terminal' | 'input' | 'remote-window' | 'system';

const SETTINGS_CATEGORIES: Array<{ id: SettingsCategoryId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'connection', label: '连接' },
  { id: 'terminal', label: '终端外观' },
  { id: 'input', label: '输入语音' },
  { id: 'remote-window', label: '远程窗口' },
  { id: 'system', label: '系统诊断' },
];

interface SettingsFormCtx {
  draft: BridgeSettings;
  setDraft: React.Dispatch<React.SetStateAction<BridgeSettings>>;
  livePreviewPatchRef: React.MutableRefObject<Partial<Pick<BridgeSettings, 'terminalThemeId' | 'terminalShellSkin' | 'raisedControls'>> | null>;
  onTerminalShellSkinChange?: (skin: BridgeSettings['terminalShellSkin']) => void;
  onRaisedControlsChange?: (raised: boolean) => void;
  remoteWindowVideoPreference: RemoteWindowVideoPreference;
  setRemoteWindowVideoPreference: React.Dispatch<React.SetStateAction<RemoteWindowVideoPreference>>;
  remoteScrollFraction: number;
  setRemoteScrollFraction: React.Dispatch<React.SetStateAction<number>>;
  remoteScrollInverted: boolean;
  setRemoteScrollInverted: React.Dispatch<React.SetStateAction<boolean>>;
  autoRemoteAudio: boolean;
  setAutoRemoteAudio: React.Dispatch<React.SetStateAction<boolean>>;
  audioRouteMode: RemoteAudioRouteMode;
  setAudioRouteMode: React.Dispatch<React.SetStateAction<RemoteAudioRouteMode>>;
  runtimeDebugEnabled: boolean;
  setRuntimeDebugEnabledState: React.Dispatch<React.SetStateAction<boolean>>;
}

const SKIN_FORM_OPTS = TERMINAL_SHELL_SKIN_OPTIONS.filter((o) => o.id !== 'blue');
const GROUP_LAYOUT_OPTS = TERMINAL_SESSION_GROUP_LAYOUT_OPTIONS.map((o) => ({ id: o.id, label: getTerminalSessionGroupLayoutLabel(o.id), description: o.description }));
const VIDEO_PREF_OPTS = REMOTE_WINDOW_VIDEO_PREFERENCES.map((p) => ({ id: p, label: p === 'smooth' ? '流畅优先' : '清晰优先' }));
const SCROLL_FRAC_OPTS = REMOTE_WINDOW_TOUCH_SCROLL_FRACTION_OPTIONS.map((f) => ({ id: String(f), label: f === 1 ? '整屏' : `${Math.round(f * 100)}%` }));
const AUDIO_ROUTE_OPTS = [
  { id: 'remote-mute-host', label: '远端播放（静音宿主）' },
  { id: 'both', label: '双端同时播放' },
  { id: 'host-only', label: '仅宿主播放' },
];

const SETTINGS_FORM_SCHEMA_TABLE: readonly ConfigFormSectionRow<SettingsCategoryId, SettingsFormCtx>[] = [
  { id: 'terminal-font-size', category: 'terminal', title: '终端字号', descriptionLines: ['选择终端正文显示字号，当前默认字号为最小。'],
    fields: [{ kind: 'select', id: 'terminalFontSize', ariaLabel: '终端字号', testId: 'settings-terminal-font-size', options: TERMINAL_FONT_SIZE_OPTIONS,
      getValue: (c) => c.draft.terminalFontSize ?? TERMINAL_FONT_SIZE_OPTIONS[0].id, onChange: (v, c) => c.setDraft((cur) => ({ ...cur, terminalFontSize: v as BridgeSettings['terminalFontSize'] })) }] },
  { id: 'control-depth', category: 'terminal', title: '界面风格',
    descriptionLines: ['首页、设置、终端和串流共用，切换后立即生效。'],
    fields: [{ kind: 'segment', id: 'raisedControls',
      options: CONTROL_DEPTH_OPTIONS,
      getValue: (c) => c.draft.raisedControls ? 'raised' : 'flat',
      onChange: (value, c) => {
        const raisedControls = value === 'raised';
                if ((c.onRaisedControlsChange)) c.livePreviewPatchRef.current = { raisedControls };
        c.setDraft((cur) => ({ ...cur, raisedControls }));
        c.onRaisedControlsChange?.(raisedControls);
      } }] },
  { id: 'terminal-shell-skin', category: 'terminal', title: '终端外壳外观', descriptionLines: ['控制界面明暗，保留终端 ANSI 颜色。'],
    fields: [{ kind: 'skin-cards', id: 'terminalShellSkin', options: SKIN_FORM_OPTS, getValue: (c) => c.draft.terminalShellSkin ?? SKIN_FORM_OPTS[0].id,
      onChange: (v, c) => {
        const skin = v as BridgeSettings['terminalShellSkin'];
                if ((c.onTerminalShellSkinChange)) c.livePreviewPatchRef.current = { terminalShellSkin: skin };
        c.setDraft((cur) => ({ ...cur, terminalShellSkin: skin }));
        c.onTerminalShellSkinChange?.(skin);
      } }] },
  { id: 'terminal-width-mode', category: 'terminal', title: '终端宽度模式', descriptionTestId: 'settings-terminal-width-details',
    descriptionLines: ['适应手机屏宽（adaptive-phone）会请求 tmux / daemon 按手机屏宽重新排版，仅调整 cols，不调整 rows。', '保持远端宽度（mirror-fixed）会保留 tmux / daemon 镜像宽度，只做本地裁切。'],
    fields: [{ kind: 'segment', id: 'terminalWidthMode', options: TERMINAL_WIDTH_MODE_OPTIONS, getValue: (c) => c.draft.terminalWidthMode,
      onChange: (v, c) => c.setDraft((cur) => updateBridgeSettingsTerminalWidthMode(cur, v as BridgeSettings['terminalWidthMode'])) }] },
  { id: 'terminal-session-group-layout', category: 'terminal', title: '会话组布局', descriptionLines: ['默认按宽高比决定：手机窄屏保持上下滚动；宽竖屏默认左右滚动。横屏始终左右滚动。'],
    fields: [{ kind: 'segment', id: 'terminalSessionGroupLayoutMode', options: GROUP_LAYOUT_OPTS,
      getValue: (c) => normalizeTerminalSessionGroupLayoutMode(c.draft.terminalSessionGroupLayoutMode),
      onChange: (v, c) => c.setDraft((cur) => ({ ...cur, terminalSessionGroupLayoutMode: v as BridgeSettings['terminalSessionGroupLayoutMode'] })) }] },
  { id: 'terminal-cache', category: 'terminal', title: '终端缓存',
    fields: [{ kind: 'number', id: 'terminalCacheLines', inputId: 'settings-terminal-cache-lines', label: '缓存行数', min: MIN_TERMINAL_CACHE_LINES,
      getValue: (c) => c.draft.terminalCacheLines, onChange: (clamped, c) => c.setDraft((cur) => ({ ...cur, terminalCacheLines: clamped })) }] },
  { id: 'voice-ptt-key', category: 'input', title: '语音输入快捷键', descriptionLines: ['长按快捷栏上方的「按住语音输入」按钮时，在远端电脑同时按住该快捷键以触发系统/输入法语音听写。'],
    fields: [{ kind: 'select', id: 'virtualMicPttKey', ariaLabel: '语音输入快捷键', options: VIRTUAL_MIC_PTT_KEY_OPTIONS,
      getDefaultValue: () => readStoredVirtualMicPttKey(), onChange: (v) => writeStoredVirtualMicPttKey(v as VirtualMicPttKey) }] },
  { id: 'shortcut-smart-sort', category: 'input', title: '快捷键智能排序', descriptionLines: ['开启后，高频使用的快捷键会自动排到前面（历史使用占 80%，最近 10 分钟占 20%），减少滚动查找。'],
    fields: [{ kind: 'toggle', id: 'shortcutSmartSort', showToggleGlyph: true, getChecked: (c) => Boolean(c.draft.shortcutSmartSort),
      formatLabel: (chk) => `智能排序 ${chk ? '已开启' : '已关闭'}`, onToggle: (next, c) => c.setDraft((cur) => ({ ...cur, shortcutSmartSort: next })) }] },
  { id: 'remote-window-prefs', category: 'remote-window', descriptionLines: ['串流画质与触控滚动偏好，作用于后续远程窗口会话。'],
    fields: [
      { kind: 'select', id: 'remoteWindowVideoPreference', fieldHeading: '默认串流偏好', options: VIDEO_PREF_OPTS, getValue: (c) => c.remoteWindowVideoPreference,
        onChange: (v, c) => { const next = v as RemoteWindowVideoPreference; c.setRemoteWindowVideoPreference(next); writeRemoteWindowVideoPreferenceGlobalDefault(next); } },
      { kind: 'select', id: 'remoteScrollFraction', fieldHeading: '滚动幅度', options: SCROLL_FRAC_OPTS, getValue: (c) => String(c.remoteScrollFraction),
        onChange: (v, c) => { const next = resolveTouchScrollFractionPreset(v); c.setRemoteScrollFraction(next); writeRemoteWindowTouchScrollFraction(next); } },
      { kind: 'toggle', id: 'remoteScrollInverted', fieldHeading: '滚动方向', getChecked: (c) => c.remoteScrollInverted,
        formatLabel: (chk) => (chk ? '反向滚动（已开启）' : '正向滚动'),
        onToggle: (next, c) => { c.setRemoteScrollInverted(next); writeRemoteWindowTouchScrollInverted(next); } },
      { kind: 'toggle', id: 'autoRemoteAudio', fieldHeading: '默认串流宿主端声音', showToggleGlyph: true,
        getChecked: (c) => c.autoRemoteAudio,
        formatLabel: (chk) => (chk ? '默认开启远端声音' : '默认关闭远端声音'),
        onToggle: (next, c) => { c.setAutoRemoteAudio(next); writeAutoRemoteAudioEnabled(next); } },
      { kind: 'select', id: 'audioRouteMode', fieldHeading: '声音路由策略', options: AUDIO_ROUTE_OPTS,
        getValue: (c) => c.audioRouteMode,
        onChange: (v, c) => { const next = v as RemoteAudioRouteMode; c.setAudioRouteMode(next); writeRemoteAudioRouteMode(next); } },
    ] },
  { id: 'system-runtime-debug', category: 'system', title: '调试日志（daemon）',
    descriptionLines: ['打开后，客户端会临时通过当前已连接的会话 WebSocket 上送 runtime debug 日志到 daemon，默认 10 分钟后自动停止。关闭后立即停止上送。'],
    fields: [{ kind: 'toggle', id: 'runtimeDebugEnabled', showToggleGlyph: true, getChecked: (c) => c.runtimeDebugEnabled,
      formatLabel: (chk) => `调试日志（daemon）${chk ? '已开启' : '已关闭'}`,
      onToggle: (next, c) => { setRuntimeDebugEnabled(next); c.setRuntimeDebugEnabledState(next); } }] },
];

function SettingsNumberInput({ field, ctx }: {
  field: Extract<ConfigFormFieldRow<SettingsFormCtx>, { kind: 'number' }>;
  ctx: SettingsFormCtx;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const current = field.getValue(ctx);
  return <AmbientInput id={field.inputId} type="number" min={field.min} max={field.max}
    value={editing ?? current}
    onChange={(event) => {
      const raw = event.currentTarget.value;
      setEditing(raw);
      field.onChange(clampConfigFormNumber(raw, current, field.min, field.max), ctx);
    }}
    onBlur={() => setEditing(null)} />;
}

function renderFormField(field: ConfigFormFieldRow<SettingsFormCtx>, ctx: SettingsFormCtx, muted: string) {
const heading = 'fieldHeading' in field && field.fieldHeading
    ? <div style={{ marginTop: '12px', marginBottom: '8px', fontSize: '14px', fontWeight: 700 }}>{field.fieldHeading}</div> : null;
if ((field.kind === 'select')) return <div key={field.id} style={field.getDefaultValue ? { marginTop: '12px' } : undefined}>
        {heading}
        <AmbientSelect aria-label={field.ariaLabel} data-testid={field.testId}
          {...(field.getValue ? { value: field.getValue(ctx) } : { defaultValue: field.getDefaultValue?.(ctx) })}
          onChange={(e) => field.onChange(e.currentTarget.value, ctx)}>
          {field.options.map((o) => <option key={o.id} value={o.id} style={{ background: '#182230', color: '#f3f6fb' }}>{o.label}</option>)}
        </AmbientSelect>
      </div>;
if ((field.kind === 'skin-cards')) {
const cur = field.getValue(ctx);
const swatchBySkin: Record<string, { bg: string; accent: string; border: string }> = {
  auto: { bg: 'linear-gradient(135deg, #f0f2f4 50%, #16191f 50%)', accent: '#64748b', border: 'rgba(148,163,184,0.45)' },
  light: { bg: '#f0f2f4', accent: '#111315', border: 'rgba(17,19,21,0.22)' },
  black: { bg: '#16191f', accent: '#f2f5fa', border: 'rgba(255,255,255,0.24)' },
};
return (
  <div key={field.id} style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
    {field.options.map((o) => {
      const swatch = swatchBySkin[o.id] ?? swatchBySkin.black;
      return (
        <AmbientButton key={o.id} variant="settings-skin-option" selected={cur === o.id} aria-pressed={cur === o.id} onClick={() => field.onChange(o.id, ctx)} style={{ minWidth: 0, padding: '10px 8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span aria-hidden="true" style={{ width: '16px', height: '16px', borderRadius: '999px', background: swatch.bg, border: `1px solid ${swatch.border}`, flexShrink: 0 }} />
            <span style={{ fontSize: '14px', fontWeight: 850, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{o.label}</span>
          </div>
          <div style={{ marginTop: '5px', fontSize: '11px', lineHeight: 1.35, color: muted }}>{o.description}</div>
        </AmbientButton>
      );
    })}
  </div>
);
}
if ((field.kind === 'segment')) {
const cur = field.getValue(ctx);
return (
  <div key={field.id} style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
    {field.options.map((o) => (
      <AmbientButton
        key={o.id}
        variant="settings-segment"
        selected={cur === o.id}
        aria-pressed={cur === o.id}
        title={o.description}
        onClick={() => field.onChange(o.id, ctx)}
        style={{ flex: '1 1 max-content', minHeight: '44px', padding: '6px 10px', maxWidth: '100%' }}
      >
        {o.label}
      </AmbientButton>
    ))}
  </div>
);
}
if ((field.kind === 'number')) return <div key={field.id}>
        <label htmlFor={field.inputId} style={{ display: 'block', marginBottom: '8px', fontSize: '14px', fontWeight: 700 }}>{field.label}</label>
        <SettingsNumberInput field={field} ctx={ctx} />
      </div>;
const checked = field.getChecked(ctx);
return (
    <div key={field.id}>
      {heading}
      <AmbientButton variant="settings-toggle" selected={checked} onClick={() => field.onToggle(!checked, ctx)}>
        {field.showToggleGlyph ? <ToggleGlyph checked={checked} /> : null}
        {field.formatLabel(checked, ctx)}
      </AmbientButton>
    </div>
  );
}

function DeclarativeFormSections({ activeCategory, groupCategory, ctx, muted, excludedIds }: {
  activeCategory: SettingsCategoryId; groupCategory: SettingsCategoryId; ctx: SettingsFormCtx; muted: string; excludedIds?: ReadonlySet<string>;
}) {
  return (
    <>
      {evaluateVisibleFormSections(SETTINGS_FORM_SCHEMA_TABLE, activeCategory, groupCategory, ctx)
        .filter((row) => !excludedIds?.has(row.id))
        .map((row) => (
        <div key={row.id} style={settingsSectionStyle()}>
          {row.title ? <SettingsSectionTitle>{row.title}</SettingsSectionTitle> : null}
          {row.descriptionLines?.length ? (
            <div data-testid={row.descriptionTestId} style={{ fontSize: '13px', lineHeight: 1.6, color: muted }}>
              {row.descriptionLines.length === 1 ? row.descriptionLines[0] : row.descriptionLines.map((l) => <div key={l}>{l}</div>)}
            </div>
          ) : null}
          {row.fields.map((f) => renderFormField(f, ctx, muted))}
        </div>
      ))}
    </>
  );
}

function SettingsGroup({
  title,
  subtitle,
  badge,
  defaultOpen = false,
  forceOpen,
  children,
}: {
  title: string;
  subtitle?: string;
  badge?: string;
  defaultOpen?: boolean;
  forceOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const isOpen = forceOpen ? true : open;

  return (
    <details
      className="zterm-settings-group"
      data-testid="settings-group"
      data-state={isOpen ? 'open' : 'closed'}
      style={{ minWidth: 0, gridTemplateColumns: 'minmax(0, 1fr)', gap: '6px' }}
      open={isOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary style={{ minWidth: 0, width: '100%', boxSizing: 'border-box' }}>
        <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 }}>
          <span style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px', fontSize: '16px', fontWeight: 750, overflowWrap: 'anywhere' }}>
            {title}
            {badge ? (
              <span style={{ fontSize: '12px', padding: '2px 8px', borderRadius: '999px', background: 'color-mix(in srgb, var(--zterm-settings-accent) 18%, transparent)', color: 'var(--zterm-settings-accent)' }}>
                {badge}
              </span>
            ) : null}
          </span>
          {subtitle ? (
            <span style={{ fontSize: '12px', fontWeight: 400, opacity: 0.72, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
              {subtitle}
            </span>
          ) : null}
        </span>
        <MinimalIcon name="chevron-right" size={18} className="zterm-settings-chevron" />
      </summary>
      <div data-settings-group-content style={{ ...settingsCardGrid, padding: 'clamp(6px, 1.5cqi, 12px)' }}>{children}</div>
    </details>
  );
}

const EMPTY_RELAY_DEVICES: TraversalRelayDeviceSnapshot[] = [];

export function SettingsPage({
  settings,
  savedConnections = [],
  relayDevices = EMPTY_RELAY_DEVICES,
  currentVersionName,
  currentVersionCode,
  updatePreferences,
  latestManifest,
  updateChecking,
  updateInstalling,
  updateError,
  hasNewVersion,
  otaButtonView,
  hasUpdateIgnorePolicy,
  permissionPendingCount = 0,
  onOpenPermissionChecklist,
  onSave,
  onRelaySettingsChange,
  onUpdatePreferencesChange,
  onCheckForUpdate,
  onInstallUpdate,
  onResetUpdateIgnorePolicy,
  rollbackBackup,
  isRollingBack = false,
  onRollback,
  rollbackToPreviousEntry,
  onRollbackToPrevious,
  onExportConfig,
  onImportConfig,
  configExporting = false,
  configImporting = false,
  onTerminalThemeChange,
  onTerminalShellSkinChange,
  onRaisedControlsChange,
  renderSettingsUpdate,
  onBack,
}: SettingsPageProps) {
  const [draft, setDraft] = useState({ ...settings, servers: sortBridgeServers(settings.servers) });
  const [updateDraft, setUpdateDraft] = useState(updatePreferences);
  const [runtimeDebugEnabled, setRuntimeDebugEnabledState] = useState(() => isRuntimeDebugEnabled());
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagReport, setDiagReport] = useState<FourLayerDiagnosticsReport | null>(null);
  const [diagUploading, setDiagUploading] = useState(false);
  const [diagUploadResult, setDiagUploadResult] = useState<DiagnosticsUploadResult | null>(null);
  const [diagTargetOverride] = useState(() =>
    SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.diagTargetMachine.consume(),
  );
  const diagAutoRunRef = useRef<boolean>(
    SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.diagAutoRun.consume(),
  );

  const resolveDaemonCandidates = useCallback(() => {
    const candidates: Array<{ id: string; label: string; url: string }> = [];
    const seen = new Set<string>();
    const add = (id: string, label: string, rawHost: string | undefined, rawPort: number | undefined) => {
const host = (rawHost || '').trim();
if ((!host)) return undefined;
const url = /^https?:\/\//i.test(host)
        ? host.replace(/\/+$/, '')
        : `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${rawPort || 3333}`;
if ((seen.has(url))) return undefined;
seen.add(url);
candidates.push({ id, label, url });
return undefined;
};
        if ((diagTargetOverride?.host)) add('selected', `Daemon (${diagTargetOverride.label || diagTargetOverride.host})`, diagTargetOverride.host, diagTargetOverride.port);
    const defaultServer = getDefaultBridgeServer(draft);
        if ((defaultServer)) add('default', `Daemon (${defaultServer.name || defaultServer.targetHost})`, defaultServer.targetHost, defaultServer.targetPort);
    add('target', 'Daemon (配置直连)', draft.targetHost, draft.targetPort);
    for (const srv of draft.servers ?? []) add(`srv-${srv.id}`, `Daemon (${srv.name || srv.targetHost})`, srv.targetHost, srv.targetPort);
    return candidates;
  }, [diagTargetOverride, draft]);

  const handleRunFourLayerDiagnostics = useCallback(async () => (diagRunning) ? undefined : (async () => {
setDiagRunning(true);
setDiagUploadResult(null);
try {
      const daemonCandidates = resolveDaemonCandidates();
      const daemonBaseUrl = daemonCandidates[0]?.url || '';
      const relayBaseUrl = draft.traversalRelay?.relayBaseUrl?.trim() || '';
      const turnUrl = draft.traversalRelay?.turnUrl?.trim() || draft.turnServerUrl?.trim() || '';
      const turnUsername = draft.traversalRelay?.turnUsername?.trim() || draft.turnUsername?.trim() || '';
      const turnCredential = draft.traversalRelay?.turnCredential?.trim() || draft.turnCredential?.trim() || '';
      const relayIceServers: RTCIceServer[] = turnUrl
        ? [{ urls: turnUrl, ...(turnUsername ? { username: turnUsername } : {}), ...(turnCredential ? { credential: turnCredential } : {}) }]
        : [];
      const defaultServer = getDefaultBridgeServer(draft);
      const hasRelayAccount = Boolean(draft.traversalRelay?.accessToken);
      const rawReport = await runFourLayerNetworkDiagnostics({
        clientPlatform: 'android',
        targetLabel: diagTargetOverride?.label || defaultServer?.name || daemonBaseUrl || relayBaseUrl || '手机客户端',
        relayBaseUrl,
        daemonBaseUrl,
        daemonCandidates,
        authToken: defaultServer?.authToken || draft.targetAuthToken || draft.traversalRelay?.accessToken || null,
        relayAccessToken: draft.traversalRelay?.accessToken || null,
        targetDaemonHostId: defaultServer?.relayHostId || null,
        hasRelayAccount,
        hasTurnCredentials: Boolean(turnUrl && turnUsername && turnCredential),
        relayIceServers,
      });
      // Do not show a green pass checkmark on Relay auth when the user has not signed in to Relay.
      const report: FourLayerDiagnosticsReport = hasRelayAccount
        ? rawReport
        : {
            ...rawReport,
            layers: rawReport.layers.map((layer) => {
              if (layer.layer !== 'application') return layer;
              const checks = layer.checks.map((chk) =>
                chk.id === 'app-auth' && chk.ok
                  ? { ...chk, ok: false, status: 'warn' as const, detail: '未登录 Relay（仅本地直连模式）' }
                  : chk,
              );
              const passedCount = checks.filter((c) => c.ok).length;
              return {
                ...layer,
                checks,
                passedCount,
                status: passedCount === checks.length ? 'pass' : layer.status === 'fail' ? 'fail' : 'warn',
              };
            }),
          };
      setDiagReport(report);
    } finally {
      setDiagRunning(false);
    }
})(), [diagRunning, diagTargetOverride, draft, resolveDaemonCandidates]);

  useEffect(() => {
        if ((diagAutoRunRef.current)) {
      diagAutoRunRef.current = false;
      void handleRunFourLayerDiagnostics();
    }
  }, [handleRunFourLayerDiagnostics]);

  const handleUploadFourLayerDiagnostics = useCallback(async () => (!diagReport || diagUploading) ? undefined : (async () => {
setDiagUploading(true);
try {
      const daemonCandidates = resolveDaemonCandidates();
      const uploadPlan = decideSettingsDiagUploadTarget({
        reportServerUploadUrl: diagReport.serverUploadUrl,
        primaryDaemonCandidateUrl: daemonCandidates[0]?.url,
        defaultServerAuthToken: getDefaultBridgeServer(draft)?.authToken,
        targetAuthToken: draft.targetAuthToken,
        traversalRelay: draft.traversalRelay,
      });
      const result = await uploadFourLayerDiagnosticsReport(diagReport, {
        serverBaseUrl: uploadPlan.serverBaseUrl,
        authToken: uploadPlan.authToken,
        relayWs: uploadPlan.relayWs,
      });
      setDiagUploadResult(result);
    } finally {
      setDiagUploading(false);
    }
})(), [diagReport, diagUploading, draft, resolveDaemonCandidates]);
  const [remoteWindowVideoPreference, setRemoteWindowVideoPreference] = useState<RemoteWindowVideoPreference>(() => (
    readRemoteWindowVideoPreferenceGlobalDefault() || 'smooth'
  ));
  const [remoteScrollFraction, setRemoteScrollFraction] = useState<number>(() => readRemoteWindowTouchScrollFraction());
  const [remoteScrollInverted, setRemoteScrollInverted] = useState<boolean>(() => readRemoteWindowTouchScrollInverted());
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [audioRouteMode, setAudioRouteMode] = useState<RemoteAudioRouteMode>(() => readRemoteAudioRouteMode());
  useEffect(() => subscribeAutoRemoteAudioEnabled(setAutoRemoteAudio), []);
  useEffect(() => subscribeRemoteAudioRouteMode(setAudioRouteMode), []);
  const livePreviewPatchRef = useRef<Partial<Pick<BridgeSettings, 'terminalThemeId' | 'terminalShellSkin' | 'raisedControls'>> | null>(null);
  const updateDraftEditedRef = useRef(false);
  const [activeCategory, setActiveCategory] = useState<SettingsCategoryId>(() =>
    SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.initialCategory.consume(),
  );
  const expandRelayLoginRef = useRef<boolean>(
    SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.expandRelayLogin.consume(),
  );
  const isNativeAndroid = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  const platformCapabilities = useMemo(
    () => decideSettingsPlatformCapabilities(detectSettingsPlatform({
      isNativeAndroid,
      appPackageName: APP_PACKAGE_NAME,
    })),
    [isNativeAndroid],
  );
  const excludedFormIds = useMemo(
    () => (platformCapabilities.showVoicePttKey ? undefined : new Set(['voice-ptt-key'])),
    [platformCapabilities.showVoicePttKey],
  );
  const visibleCategories = useMemo(
    () => SETTINGS_CATEGORIES.map((category) => (
      category.id === 'input'
        ? { ...category, label: platformCapabilities.inputCategoryLabel }
        : category
    )),
    [platformCapabilities.inputCategoryLabel],
  );
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const effectiveSkin = useEffectiveTerminalShellSkin(draft.terminalShellSkin);
  const settingsTheme = resolveSettingsTheme(effectiveSkin);
  const saveResetTimerRef = useRef<number | null>(null);
  useEffect(() => {
if ((saveState !== 'saved')) return undefined;
saveResetTimerRef.current = window.setTimeout(() => setSaveState('idle'), 3000);
return () => {
            if ((saveResetTimerRef.current !== null)) {
        window.clearTimeout(saveResetTimerRef.current);
        saveResetTimerRef.current = null;
      }
    };
}, [saveState]);
  const defaultServer = useMemo(() => getDefaultBridgeServer(draft), [draft]);
  const manifestCandidates = useMemo(
    () => buildAppUpdateManifestCandidates(draft, relayDevices),
    [draft, relayDevices],
  );
  useEffect(() => {
    setUpdateDraft((current) => {
      const tailscaleManifest = pickPreferredTailscaleManifestCandidate(manifestCandidates) ?? null;
      const relayManifest =
        manifestCandidates.find((candidate) => candidate.manifestSource === 'relay-injected')
        ?? null;
      return decideSettingsUpdateManifestSync({
        currentDraft: current,
        propsPreferences: updatePreferences,
        userEditedInSession: updateDraftEditedRef.current,
        tailscaleCandidate: tailscaleManifest,
        relayCandidate: relayManifest,
      }).nextDraft;
    });
  }, [manifestCandidates, updatePreferences]);

  useEffect(() => {
const reconcilePlan = decideSettingsLivePreviewReconcile({
      hasLivePreviewPatch: livePreviewPatchRef.current !== null,
    });
if ((reconcilePlan.action === 'patch-appearance-fields-only')) {
livePreviewPatchRef.current = null;
setDraft((current) => ({
  ...current,
  terminalThemeId: settings.terminalThemeId,
  terminalShellSkin: settings.terminalShellSkin,
  raisedControls: settings.raisedControls,
}));
return;
}
setDraft({ ...settings, servers: sortBridgeServers(settings.servers) });
return undefined;
}, [settings]);

  const handleRelaySettingsChange = useCallback((nextRelay: BridgeSettings['traversalRelay']) => {
    setDraft((current) => ({
      ...current,
      traversalRelay: nextRelay,
    }));
    onRelaySettingsChange?.(nextRelay);
  }, [onRelaySettingsChange]);

  const handleSave = () => {
    setSaveState('saving');
    const bridgeResult = onSave({
      ...draft,
      sessionDrawerFilter: normalizeSessionDrawerFilterConfig(draft.sessionDrawerFilter),
    });
    const updateResult = bridgeResult.ok ? onUpdatePreferencesChange(updateDraft) : null;
    const saveCommit = decideSettingsSaveCommitResult({
      bridgeSaveOk: bridgeResult.ok,
      updateSaveOk: updateResult?.ok ?? false,
    });
    setSaveState(saveCommit.nextSaveState);
  };

  const formCtx: SettingsFormCtx = {
    draft, setDraft, livePreviewPatchRef, onTerminalShellSkinChange, onRaisedControlsChange,
    remoteWindowVideoPreference, setRemoteWindowVideoPreference,
    remoteScrollFraction, setRemoteScrollFraction, remoteScrollInverted, setRemoteScrollInverted,
    autoRemoteAudio, setAutoRemoteAudio, audioRouteMode, setAudioRouteMode,
    runtimeDebugEnabled, setRuntimeDebugEnabledState,
  };

  return (
    <div
      data-testid="settings-scroll"
      style={{
        containerType: 'inline-size',
        minWidth: 0,
        overflowWrap: 'anywhere',
        minHeight: '100dvh',
        maxHeight: '100dvh',
        overflowY: 'auto',
        WebkitOverflowScrolling: 'touch',
        scrollPaddingTop: '96px',
        backgroundColor: settingsTheme.background,
        color: settingsTheme.text,
        ['--zterm-settings-background' as string]: settingsTheme.background,
        ['--zterm-settings-surface' as string]: settingsTheme.surface,
        ['--zterm-settings-field' as string]: settingsTheme.field,
        ['--zterm-settings-text' as string]: settingsTheme.text,
        ['--zterm-settings-muted' as string]: settingsTheme.muted,
        ['--zterm-settings-border' as string]: settingsTheme.border,
        ['--zterm-settings-accent' as string]: settingsTheme.accent,
        ['--zterm-settings-accent-text' as string]: settingsTheme.accentText,
        ['--zterm-settings-danger' as string]: settingsTheme.danger,
        ['--zterm-settings-shadow' as string]: settingsTheme.shadow,
      }}
    >
      <div
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          padding: `max(${mobileTheme.safeArea.top}, 36px) ${settingsViewportPadding} 16px`,
          backgroundColor: `color-mix(in srgb, ${settingsTheme.background} 94%, transparent)`,
          backdropFilter: 'blur(14px)',
          display: 'flex',
          alignItems: 'center',
          gap: '12px',
          borderBottom: `1px solid ${settingsTheme.border}`,
        }}
      >
        <AmbientButton
          variant="settings-back"
          aria-label="返回连接列表"
          title="返回"
          onClick={onBack}
        >
          ‹
        </AmbientButton>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: '20px', fontWeight: 800 }}>设置</div>
          <span
            data-settings-save-status
            data-state={saveState}
            role="status"
            aria-live="polite"
            style={{ fontSize: '13px' }}
          >
            {saveState === 'saved' ? '已保存' : saveState === 'error' ? '保存失败，请重试' : ''}
          </span>
        </div>
        <AmbientButton
          variant="settings-save"
          aria-label="保存"
          title="保存设置"
          style={{ height: 'auto', minHeight: '44px', minWidth: '5em', padding: '6px 12px' }}
          onClick={handleSave}
          disabled={saveState === 'saving'}
        >
          {saveState === 'error' ? '重试保存' : '保存'}
        </AmbientButton>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', padding: `12px ${settingsViewportPadding} calc(max(32px, ${mobileTheme.safeArea.bottom}) + max(var(--zterm-native-ime-bottom, 0px), env(keyboard-inset-height, 0px)) + 24px)`, width: '100%', maxWidth: '72rem', margin: '0 auto', boxSizing: 'border-box', minWidth: 0 }}>
        <nav aria-label="设置分类" className="zterm-settings-category-nav">
          {visibleCategories.map((category) => {
            const selected = activeCategory === category.id;
            return (
              <AmbientButton
                key={category.id}
                type="button"
                variant="settings-segment"
                selected={selected}
                aria-pressed={selected}
                onClick={() => setActiveCategory(category.id)}
                style={{ flex: '0 0 auto', minHeight: '44px', padding: '6px 14px', fontSize: '13px', fontWeight: 700, borderRadius: '999px', whiteSpace: 'nowrap' }}
              >
                {category.label}
              </AmbientButton>
            );
          })}
        </nav>

        {(activeCategory === 'all' || activeCategory === 'connection') ? (
        <SettingsGroup
          title="连接与升级"
          subtitle={`${draft.servers.length} 台服务器 · 版本 ${currentVersionName}`}
          badge={hasNewVersion ? '有新版本' : undefined}
          defaultOpen={expandRelayLoginRef.current}
          forceOpen={activeCategory === 'connection'}
        >
          {renderSettingsUpdate ? renderSettingsUpdate({
            currentVersionName,
            currentVersionCode,
            updateDraft,
            latestManifest,
            updateChecking,
            updateInstalling,
            updateError,
            hasNewVersion,
            otaButtonView,
            hasUpdateIgnorePolicy,
            manifestCandidates,
            onUpdateDraftChange: (updater) => {
              updateDraftEditedRef.current = true;
              setUpdateDraft((current) => updater(current));
            },
            onCheckForUpdate: () => onCheckForUpdate(updateDraft, manifestCandidates),
            onInstallUpdate,
            onResetUpdateIgnorePolicy,
            onExportConfig,
            onImportConfig,
            configExporting,
            configImporting,
            rollbackBackup,
            isRollingBack,
            onRollback,
            rollbackToPreviousEntry,
            onRollbackToPrevious,
          }) : null}
          <ConnectionConfigSection
            settings={draft}
            relayDevices={relayDevices}
            defaultExpanded={expandRelayLoginRef.current}
            focusRelayLogin={expandRelayLoginRef.current}
            onSettingsChange={(updater) => setDraft((current) => updater(current))}
            onRemoveDefaultServer={() =>
              setDraft((current) => removeBridgeServer(current, defaultServer?.id || current.defaultServerId || ''))
            }
            onRelaySettingsChange={handleRelaySettingsChange}
          />
          <FileHubSettingsSection
            savedConnections={savedConnections}
            relayDevices={relayDevices}
            mutedColor={settingsTheme.muted}
          />
          {platformCapabilities.showAndroidPermissionChecklist && onOpenPermissionChecklist ? (
            <AmbientButton
              type="button"
              data-testid="settings-open-permission-checklist"
              onClick={onOpenPermissionChecklist}
              style={{
                width: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '12px',
                padding: '12px 14px',
                borderRadius: '14px',
                border: `1px solid ${permissionPendingCount > 0 ? 'rgba(245, 158, 11, 0.4)' : 'rgba(34, 197, 94, 0.3)'}`,
                background: 'color-mix(in srgb, var(--zterm-settings-surface) 92%, transparent)',
                color: 'var(--zterm-settings-text)',
                textAlign: 'left',
              }}
            >
              <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                <span style={{ fontSize: '14px', fontWeight: 700 }}>权限检查与后台保活</span>
                <span style={{ fontSize: '12px', color: settingsTheme.muted }}>
                  维护通知、电池优化、无障碍、画面采集等系统权限
                </span>
              </span>
              <span
                style={{
                  flexShrink: 0,
                  padding: '3px 9px',
                  borderRadius: '999px',
                  fontSize: '12px',
                  fontWeight: 600,
                  color: permissionPendingCount > 0 ? '#fbbf24' : '#4ade80',
                  background: permissionPendingCount > 0 ? 'rgba(245, 158, 11, 0.16)' : 'rgba(34, 197, 94, 0.16)',
                }}
              >
                {permissionPendingCount > 0 ? `缺失 ${permissionPendingCount} 项` : '全部已就绪'}
              </span>
            </AmbientButton>
          ) : null}
          {platformCapabilities.showAndroidHost ? (
            <AndroidHostSettingsSection mutedColor={settingsTheme.muted} collapsible />
          ) : null}
        </SettingsGroup>
        ) : null}

        {(activeCategory === 'all' || activeCategory === 'terminal') ? (
        <SettingsGroup
          title="终端与外观"
          subtitle={`${draft.terminalWidthMode === 'adaptive-phone' ? '适应手机屏宽' : '保持远端宽度'} · 缓存 ${draft.terminalCacheLines} 行`}
          forceOpen={activeCategory === 'terminal'}
        >
        <TerminalThemeSection
          previewThemeId={id => resolveTerminalRendererThemeForSkin(id, effectiveSkin)}
          terminalThemeId={draft.terminalThemeId}
          onSelectTheme={(themeId) => {
                        if ((onTerminalThemeChange)) livePreviewPatchRef.current = { terminalThemeId: themeId };
            setDraft((current) => ({ ...current, terminalThemeId: themeId }));
            onTerminalThemeChange?.(themeId);
          }}
        />

        <DeclarativeFormSections activeCategory={activeCategory} groupCategory="terminal" ctx={formCtx} muted={settingsTheme.muted} excludedIds={excludedFormIds} />
        </SettingsGroup>
        ) : null}

        {(activeCategory === 'all' || activeCategory === 'input') ? (
        <SettingsGroup
          title={platformCapabilities.inputGroupTitle}
          subtitle={draft.shortcutSmartSort ? '智能排序已开启' : '按默认顺序排列快捷键'}
          forceOpen={activeCategory === 'input'}
        >
          <DeclarativeFormSections activeCategory={activeCategory} groupCategory="input" ctx={formCtx} muted={settingsTheme.muted} excludedIds={excludedFormIds} />
        </SettingsGroup>
        ) : null}

        {(activeCategory === 'all' || activeCategory === 'remote-window') ? (
        <SettingsGroup title="远程窗口" subtitle={`${remoteWindowVideoPreference === 'smooth' ? '流畅优先' : '清晰优先'} · 滚动 ${remoteScrollFraction === 1 ? '整屏' : `${Math.round(remoteScrollFraction * 100)}%`}`} forceOpen={activeCategory === 'remote-window'}>
          <DeclarativeFormSections activeCategory={activeCategory} groupCategory="remote-window" ctx={formCtx} muted={settingsTheme.muted} excludedIds={excludedFormIds} />
        </SettingsGroup>
        ) : null}

        {(activeCategory === 'all' || activeCategory === 'system') ? (
        <SettingsGroup
          title="系统与诊断"
          subtitle={runtimeDebugEnabled ? '调试日志已开启' : '4 层网络诊断 · 调试日志'}
          defaultOpen={diagAutoRunRef.current}
          forceOpen={activeCategory === 'system'}
        >
          <div style={settingsSectionStyle()}>
            <SettingsSectionTitle>4 层网络诊断</SettingsSectionTitle>
            <div style={{ fontSize: '13px', lineHeight: 1.6, color: settingsTheme.muted }}>
              按 1. DNS 解析 → 2. 服务器连接 → 3. 网络通道 → 4. 上层逻辑 分层检测当前链路，检测完成后可将报告发送到当前连接的服务器。
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '12px' }}>
              <AmbientButton
                type="button"
                data-testid="android-4layer-diag-run"
                disabled={diagRunning}
                onClick={() => void handleRunFourLayerDiagnostics()}
              >
                {diagRunning ? '检测中...' : '运行 4 层诊断'}
              </AmbientButton>
              <AmbientButton
                type="button"
                data-testid="android-4layer-diag-upload"
                disabled={!diagReport || diagUploading}
                onClick={() => void handleUploadFourLayerDiagnostics()}
              >
                {diagUploading ? '发送中...' : '发送到服务器'}
              </AmbientButton>
            </div>
            {diagUploadResult ? (
              <div
                data-testid="android-4layer-diag-upload-status"
                style={{
                  marginTop: '10px',
                  fontSize: '12px',
                  color: diagUploadResult.ok ? 'var(--zterm-settings-success)' : 'var(--zterm-settings-danger)',
                }}
              >
                {diagUploadResult.ok
                  ? `已发送到服务器（报告编号：${diagUploadResult.id ?? 'ok'}）`
                  : `发送失败：${diagUploadResult.error ?? '未知错误'}`}
              </div>
            ) : null}
            {diagReport ? (
              <div
                data-testid="android-4layer-diag-layers"
                style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '12px' }}
              >
                {diagReport.topology ? (
                  <div
                    data-testid="android-4layer-diag-topology"
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background: 'var(--zterm-settings-field)',
                      border: '1px solid var(--zterm-settings-border)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '13px', fontWeight: 700, color: 'var(--zterm-settings-text)' }}>
                      <span>三方拓扑与多路状态</span>
                      {diagReport.topology.clientNode.publicIpv4 ? (
                        <span style={{ fontSize: '11px', color: settingsTheme.muted }}>
                          出口 {diagReport.topology.clientNode.publicIpv4}
                        </span>
                      ) : null}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px', fontSize: '11px', flexWrap: 'wrap' }}>
                      <span style={{ padding: '2px 7px', borderRadius: '6px', background: 'var(--zterm-settings-accent-soft)', color: 'var(--zterm-settings-text)', border: '1px solid var(--zterm-settings-border)', fontWeight: 600 }}>
                        {diagReport.topology.clientNode.label}
                      </span>
                      <span style={{ color: diagReport.topology.relayNode.reachable ? 'var(--zterm-settings-success)' : 'var(--zterm-settings-danger)' }}>
                        ─{diagReport.topology.relayNode.reachable ? `${diagReport.topology.relayNode.rttMs ?? '--'}ms` : '不通'}→
                      </span>
                      <span style={{ padding: '2px 7px', borderRadius: '6px', background: diagReport.topology.relayNode.reachable ? 'var(--zterm-settings-success-soft)' : 'var(--zterm-settings-danger-soft)', color: diagReport.topology.relayNode.reachable ? 'var(--zterm-settings-success)' : 'var(--zterm-settings-danger)', fontWeight: 600 }}>
                        Relay
                      </span>
                      <span style={{ color: diagReport.topology.daemonNode.relayOnline === true ? 'var(--zterm-settings-success)' : diagReport.topology.daemonNode.relayOnline === false ? 'var(--zterm-settings-danger)' : settingsTheme.muted }}>
                        ─{diagReport.topology.daemonNode.relayOnline === true ? '在线' : diagReport.topology.daemonNode.relayOnline === false ? '离线' : '未知'}→
                      </span>
                      <span style={{ padding: '2px 7px', borderRadius: '6px', background: 'var(--zterm-settings-surface)', color: 'var(--zterm-settings-text)', border: '1px solid var(--zterm-settings-border)', fontWeight: 600 }}>
                        {diagReport.topology.daemonNode.label}
                      </span>
                    </div>
                    <div style={{ fontSize: '12px', lineHeight: 1.5, color: 'var(--zterm-settings-text)' }}>
                      {diagReport.topology.relationshipSummary}
                    </div>
                    {([
                      { seg: 'client-to-daemon', title: '手机 ↔ 目标 Daemon 通道' },
                      { seg: 'relay-to-daemon', title: 'Relay ↔ 目标 Daemon 状态' },
                      { seg: 'client-to-relay', title: '手机 ↔ Relay 服务器通道' },
                    ] as const).map(({ seg, title }) => {
const segLinks = diagReport.topology!.links.filter((l) => l.segment === seg);
return (segLinks.length === 0) ? (null) : ((
                        <div key={seg} style={{ display: 'flex', flexDirection: 'column', gap: '4px', borderTop: '1px solid var(--zterm-settings-border)', paddingTop: '6px' }}>
                          <div style={{ fontSize: '11px', fontWeight: 700, color: settingsTheme.muted }}>{title}</div>
                          {segLinks.map((lnk) => (
                            <div key={lnk.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '12px' }}>
                              <span style={{ color: lnk.reachable ? 'var(--zterm-settings-success)' : 'var(--zterm-settings-danger)', flexShrink: 0 }}>
                                {lnk.reachable ? '通' : '不通'} · {lnk.label}{lnk.active ? ' [当前]' : ''}
                              </span>
                              <span style={{ color: settingsTheme.muted, textAlign: 'right', wordBreak: 'break-word' }}>
                                {lnk.endpoint}{lnk.rttMs !== null ? ` · ${lnk.rttMs}ms` : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      ));
})}
                  </div>
                ) : null}
                <div
                  data-testid="android-4layer-diag-summary"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                    gap: '6px',
                  }}
                >
                  {diagReport.layers.map((layer) => (
                    <div
                      key={`summary-${layer.layer}`}
                      style={{
                        padding: '8px 6px',
                        borderRadius: '10px',
                        border: '1px solid var(--zterm-settings-border)',
                        background: 'var(--zterm-settings-field)',
                        textAlign: 'center',
                        fontSize: '11px',
                      }}
                    >
                      <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {layer.title.replace(/^\d+\.\s*/, '')}
                      </div>
                      <div style={{ marginTop: '3px', fontWeight: 800, color: layer.status === 'pass' ? 'var(--zterm-settings-success)' : layer.status === 'fail' ? 'var(--zterm-settings-danger)' : 'var(--zterm-settings-warning)' }}>
                        {layer.passedCount}/{layer.totalCount}
                      </div>
                    </div>
                  ))}
                </div>
                <details data-testid="android-4layer-diag-details">
                  <summary style={{ cursor: 'pointer', fontSize: '12px', fontWeight: 700, color: settingsTheme.muted, padding: '6px 0' }}>
                    展开详细诊断结果
                  </summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '6px' }}>
                {diagReport.layers.map((layer) => (
                  <div
                    key={layer.layer}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '10px',
                      background: 'var(--zterm-settings-field)',
                      border: '1px solid var(--zterm-settings-border)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', fontWeight: 700, marginBottom: '6px' }}>
                      <span>{layer.title}</span>
                      <span style={{ color: layer.status === 'pass' ? 'var(--zterm-settings-success)' : layer.status === 'fail' ? 'var(--zterm-settings-danger)' : 'var(--zterm-settings-warning)' }}>
                        {layer.passedCount}/{layer.totalCount}
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px' }}>
                      {layer.checks.map((check) => (
                        <div key={check.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                          <span style={{ color: check.ok ? 'var(--zterm-settings-success)' : check.status === 'fail' ? 'var(--zterm-settings-danger)' : 'var(--zterm-settings-warning)', flexShrink: 0 }}>
                            {check.ok ? '✓' : check.status === 'fail' ? '✗' : '!'} {check.label}
                          </span>
                          <span style={{ color: settingsTheme.muted, textAlign: 'right', wordBreak: 'break-word' }}>
                            {check.detail}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                  </div>
                </details>
              </div>
            ) : null}
          </div>

          <DeclarativeFormSections activeCategory={activeCategory} groupCategory="system" ctx={formCtx} muted={settingsTheme.muted} />
        </SettingsGroup>
        ) : null}

      </div>
    </div>
  );
}
