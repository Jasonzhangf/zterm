import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getBrowserStorage } from '../../lib/browser-storage';
import { readTraversalRelayAccountState } from '../../lib/traversal-relay-client';
import {
  AndroidDaemonHostPlugin,
  type AndroidHostChecklistItemStatus,
  type AndroidHostExportMagiskResult,
  type AndroidHostPreferredMode,
  type AndroidHostRomChecklist,
  type AndroidHostStartOptions,
  type AndroidHostState,
  type AndroidHostStatus,
  type AndroidHostTier,
} from '../../plugins/AndroidDaemonHostPlugin';
import { AmbientButton, AmbientInput } from '../ambient';
import { SettingsSectionTitle, settingsInputStyle, settingsSectionStyle } from './SettingsSection';

export interface AndroidHostSettingsSectionProps {
  mutedColor: string;
  collapsible?: boolean;
}

interface AndroidHostLocalPreferences {
  portDraft: string;
  deviceNameDraft: string;
  useRelayAccount: boolean;
  unattendedDirectConnect: boolean;
  remoteShellEnabled: boolean;
  fullFsEnabled: boolean;
}

const HOST_PREFERENCES_STORAGE_KEY = 'zterm:android-host-preferences:v1';
const MIN_ANDROID_HOST_API_LEVEL = 29;
const DEFAULT_ANDROID_HOST_PORT = 3333;
const UNLOCK_MAX_ATTEMPT_OPTIONS: readonly number[] = [1, 2, 3];

const DEFAULT_PREFERENCES: AndroidHostLocalPreferences = {
  portDraft: String(DEFAULT_ANDROID_HOST_PORT),
  deviceNameDraft: '',
  useRelayAccount: true,
  unattendedDirectConnect: true,
  remoteShellEnabled: true,
  fullFsEnabled: false,
};

const HOST_STATE_META: Record<AndroidHostState, { label: string; color: string; bg: string }> = {
  running: { label: '运行中', color: '#22c55e', bg: 'rgba(34, 197, 94, 0.16)' },
  starting: { label: '启动中', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.16)' },
  stopped: { label: '已停止', color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.16)' },
  error: { label: '错误', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.16)' },
};

const HOST_TIER_META: Record<AndroidHostTier, { label: string; color: string; bg: string }> = {
  standard: { label: 'Tier 0 标准', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.16)' },
  'shizuku-adb': { label: 'Tier 1 Shizuku-ADB', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.16)' },
  root: { label: 'Tier 2 Root', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.16)' },
};

const CHECKLIST_STATUS_META: Record<AndroidHostChecklistItemStatus, { label: string; color: string; bg: string }> = {
  ok: { label: '通过', color: '#22c55e', bg: 'rgba(34, 197, 94, 0.16)' },
  warn: { label: '警告', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.16)' },
  fail: { label: '未通过', color: '#ef4444', bg: 'rgba(239, 68, 68, 0.16)' },
};

const HOST_MODE_OPTIONS: ReadonlyArray<{
  mode: AndroidHostPreferredMode;
  label: string;
  hint: string;
}> = [
  { mode: 'standard', label: '普通模式（无障碍）', hint: '免 Root / 免 Shizuku，自动开启无障碍与标准解锁' },
  { mode: 'shizuku', label: 'Shizuku 模式', hint: 'UID 2000 静默抓屏、硬件注入与熄屏防窥' },
  { mode: 'root', label: 'Root 模式', hint: 'UID 0 完整控制、锁屏抓屏、声音与防窥' },
];

const SHELL_BACKEND_BY_TIER: Record<AndroidHostTier, string> = {
  standard: 'sh',
  'shizuku-adb': 'shell',
  root: 'su',
};

function readLocalPreferences(): AndroidHostLocalPreferences {
  const storage = getBrowserStorage();
  const raw = storage?.getItem(HOST_PREFERENCES_STORAGE_KEY);
  if (!raw) {
    return DEFAULT_PREFERENCES;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<AndroidHostLocalPreferences>;
    return {
      portDraft: typeof parsed.portDraft === 'string' ? parsed.portDraft : DEFAULT_PREFERENCES.portDraft,
      deviceNameDraft: typeof parsed.deviceNameDraft === 'string' ? parsed.deviceNameDraft : DEFAULT_PREFERENCES.deviceNameDraft,
      useRelayAccount: typeof parsed.useRelayAccount === 'boolean' ? parsed.useRelayAccount : DEFAULT_PREFERENCES.useRelayAccount,
      unattendedDirectConnect: typeof parsed.unattendedDirectConnect === 'boolean'
        ? parsed.unattendedDirectConnect
        : DEFAULT_PREFERENCES.unattendedDirectConnect,
      remoteShellEnabled: typeof parsed.remoteShellEnabled === 'boolean'
        ? parsed.remoteShellEnabled
        : DEFAULT_PREFERENCES.remoteShellEnabled,
      fullFsEnabled: typeof parsed.fullFsEnabled === 'boolean' ? parsed.fullFsEnabled : DEFAULT_PREFERENCES.fullFsEnabled,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function writeLocalPreferences(prefs: AndroidHostLocalPreferences): void {
  const storage = getBrowserStorage();
  try {
    storage?.setItem(HOST_PREFERENCES_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors in restricted WebViews.
  }
}

interface HostStartGateResult {
  allowed: boolean;
  reason: string | null;
}

const HOST_START_GATE_RULES: ReadonlyArray<{
  matches: (status: AndroidHostStatus) => boolean;
  reason: (status: AndroidHostStatus) => string;
}> = [
  {
    matches: (status) => !status.supported,
    reason: (status) => status.errorMessage || '当前平台不支持 Android 被控端 / Daemon 模式。',
  },
  {
    matches: (status) => status.apiLevel > 0 && status.apiLevel < MIN_ANDROID_HOST_API_LEVEL,
    reason: (status) => `当前系统版本为 API ${status.apiLevel}，被控端模式要求 Android 10+（API ${MIN_ANDROID_HOST_API_LEVEL}+）；旧版本仅可作为主控端使用。`,
  },
  {
    matches: (status) => status.apiLevel === 0,
    reason: () => `无法确认 Android API 版本，被控端模式要求 Android 10+（API ${MIN_ANDROID_HOST_API_LEVEL}+）。`,
  },
  {
    matches: (status) => !status.binaryPresent,
    reason: () => '未检测到 libzterm_daemon_lite.so 运行时二进制文件，请使用包含 Daemon 的 APK 构建。',
  },
];

function resolveHostStartGate(status: AndroidHostStatus | null): HostStartGateResult {
  if (!status) {
    return { allowed: false, reason: null };
  }
  const matched = HOST_START_GATE_RULES.find((rule) => rule.matches(status));
  return matched
    ? { allowed: false, reason: matched.reason(status) }
    : { allowed: true, reason: null };
}

function parsePortDraft(raw: string): { ok: true; port?: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: '本地端口必须是 1 到 65535 之间的整数。' };
  }
  const port = Number(trimmed);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, error: '本地端口必须在 1 到 65535 之间。' };
  }
  return { ok: true, port };
}

function buildStartOptions(
  status: AndroidHostStatus,
  prefs: AndroidHostLocalPreferences,
  port: number | undefined,
): AndroidHostStartOptions {
  const isRoot = status.tier === 'root';
  const relayAccount = prefs.useRelayAccount ? readTraversalRelayAccountState() : null;
  const resolvedDeviceName = prefs.deviceNameDraft.trim() || relayAccount?.deviceName?.trim() || '';
  const options: AndroidHostStartOptions = {
    tier: status.tier,
    shellBackend: prefs.remoteShellEnabled ? SHELL_BACKEND_BY_TIER[status.tier] : 'none',
    fullFsEnabled: isRoot && prefs.fullFsEnabled,
    disableRelay: !prefs.useRelayAccount,
  };
  if (typeof port === 'number') {
    options.port = port;
  }
  if (resolvedDeviceName) {
    options.deviceName = resolvedDeviceName;
  }
  if (prefs.useRelayAccount && relayAccount) {
    if (relayAccount.deviceId?.trim()) {
      const clientDeviceId = relayAccount.deviceId.trim();
      options.hostId = clientDeviceId.startsWith('android-host-')
        ? clientDeviceId
        : `android-host-${clientDeviceId}`;
    }
    if (relayAccount.relayBaseUrl?.trim()) {
      options.relayUrl = relayAccount.relayBaseUrl.trim();
    }
    if (relayAccount.username?.trim()) {
      options.relayUsername = relayAccount.username.trim();
    }
    if (relayAccount.password) {
      options.relayPassword = relayAccount.password;
    }
    if (relayAccount.accessToken?.trim()) {
      options.relayAccessToken = relayAccount.accessToken.trim();
    }
  }
  return options;
}

export function AndroidHostSettingsSection({ mutedColor, collapsible = false }: AndroidHostSettingsSectionProps) {
  const [expanded, setExpanded] = useState(!collapsible);
  if (collapsible) {
    return (
      <div style={settingsSectionStyle()} data-testid="settings-android-host-disclosure">
        <AmbientButton
          variant="settings-disclosure"
          type="button"
          data-testid="settings-android-host-expand"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          style={{
            border: '1px solid var(--zterm-settings-border)',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 160px' }}>
            <div style={{ fontSize: '15px', fontWeight: 900 }}>Android 被控端 / Daemon 模式</div>
            <div style={{ marginTop: '5px', fontSize: '12px', color: 'var(--zterm-settings-muted)', lineHeight: 1.45 }}>
              开启后可被其他设备远程控制与访问终端
            </div>
          </div>
          <span style={{ flex: '0 0 auto', fontSize: '12px', fontWeight: 800, color: 'var(--zterm-settings-accent)' }}>
            {expanded ? '收起' : '展开'}
          </span>
        </AmbientButton>
        {expanded ? <AndroidHostSettingsPanel mutedColor={mutedColor} /> : null}
      </div>
    );
  }
  return <AndroidHostSettingsPanel mutedColor={mutedColor} />;
}

function AndroidHostSettingsPanel({ mutedColor }: { mutedColor: string }) {
  const [status, setStatus] = useState<AndroidHostStatus | null>(null);
  const [checklist, setChecklist] = useState<AndroidHostRomChecklist | null>(null);
  const [prefs, setPrefs] = useState<AndroidHostLocalPreferences>(() => readLocalPreferences());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'error'; message: string } | null>(null);
  const [activationCmd, setActivationCmd] = useState('');
  const [workerPortDraft, setWorkerPortDraft] = useState('');
  const [workerTokenDraft, setWorkerTokenDraft] = useState('');
  const [magiskExport, setMagiskExport] = useState<AndroidHostExportMagiskResult | null>(null);
  // Monotonic event sequence preventing stale synchronous stopHost() snapshots from overwriting a newer hostStatusChanged event.
  const statusEventSeqRef = useRef(0);

  const updatePrefs = useCallback((patch: Partial<AndroidHostLocalPreferences>) => {
    setPrefs((current) => {
      const next = { ...current, ...patch };
      writeLocalPreferences(next);
      return next;
    });
  }, []);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [nextStatus, nextChecklist] = await Promise.all([
        AndroidDaemonHostPlugin.getStatus(),
        AndroidDaemonHostPlugin.getRomChecklist(),
      ]);
      setStatus(nextStatus);
      setChecklist(nextChecklist);
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    let cancelled = false;
    let removeHandle: (() => Promise<void>) | null = null;
    void AndroidDaemonHostPlugin.addListener('hostStatusChanged', (nextStatus) => {
      if (!cancelled) {
        statusEventSeqRef.current += 1;
        setStatus(nextStatus);
      }
    }).then((handle) => {
      if (cancelled) {
        void handle.remove();
        return;
      }
      removeHandle = () => handle.remove();
    }).catch(() => {
      // Listener unavailable in restricted test/web environments.
    });
    return () => {
      cancelled = true;
      if (removeHandle) {
        void removeHandle();
      }
    };
  }, []);

  const startGate = useMemo(() => resolveHostStartGate(status), [status]);
  const isActive = status?.state === 'running' || status?.state === 'starting';
  const isRootTier = status?.tier === 'root';
  const rootWorkerRunning = Boolean(status?.tier === 'root' && status?.privilegedWorkerConnected);
  const effectiveFullFsEnabled = isRootTier && prefs.fullFsEnabled;
  const stateMeta = status ? HOST_STATE_META[status.state] : HOST_STATE_META.stopped;
  const tierMeta = status ? HOST_TIER_META[status.tier] : HOST_TIER_META.standard;

  const handleToggleHost = useCallback(async () => {
    if (!status || busy) {
      return;
    }
    setFeedback(null);
    if (status.state === 'running' || status.state === 'starting') {
      setBusy(true);
      const seqBeforeStop = statusEventSeqRef.current;
      try {
        const nextStatus = await AndroidDaemonHostPlugin.stopHost();
        if (statusEventSeqRef.current === seqBeforeStop) {
          setStatus(nextStatus);
        }
        setFeedback({ kind: 'info', message: '已停止本机被控端 / Daemon 服务。' });
        const nextChecklist = await AndroidDaemonHostPlugin.getRomChecklist();
        setChecklist(nextChecklist);
      } catch (err) {
        setFeedback({
          kind: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!startGate.allowed) {
      setFeedback({
        kind: 'error',
        message: startGate.reason || '当前环境不满足启动条件。',
      });
      return;
    }

    const parsedPort = parsePortDraft(prefs.portDraft);
    if (!parsedPort.ok) {
      setFeedback({ kind: 'error', message: parsedPort.error });
      return;
    }

    setBusy(true);
    const seqBeforeStart = statusEventSeqRef.current;
    try {
      const options = buildStartOptions(status, prefs, parsedPort.port);
      const nextStatus = await AndroidDaemonHostPlugin.startHost(options);
      if (statusEventSeqRef.current === seqBeforeStart) {
        setStatus(nextStatus);
      }
      setFeedback({
        kind: nextStatus.state === 'error' ? 'error' : 'info',
        message: nextStatus.errorMessage
          || (nextStatus.state === 'running' ? 'Android 被控端 / Daemon 已启动。' : '正在启动 Android 被控端 / Daemon...'),
      });
      const nextChecklist = await AndroidDaemonHostPlugin.getRomChecklist();
      setChecklist(nextChecklist);
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, prefs, startGate, status]);

  const handleToggleMediaProjection = useCallback(async () => {
    if (!status || busy) {
      return;
    }
    if (!status.mediaProjectionGranted && !startGate.allowed) {
      setFeedback({
        kind: 'error',
        message: startGate.reason || '当前环境不支持屏幕采集授权。',
      });
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const nextStatus = status.mediaProjectionGranted
        ? await AndroidDaemonHostPlugin.stopMediaProjection()
        : await AndroidDaemonHostPlugin.requestMediaProjection();
      setStatus(nextStatus);
      setFeedback({
        kind: 'info',
        message: nextStatus.mediaProjectionGranted ? '已授权屏幕采集（MediaProjection）。' : '已停止屏幕采集（MediaProjection）。',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, startGate, status]);

  const handleToggleLocalPause = useCallback(async () => {
    if (!status || busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    const nextPaused = !status.localPaused;
    try {
      const nextStatus = await AndroidDaemonHostPlugin.setLocalPause({ paused: nextPaused });
      setStatus(nextStatus);
      setFeedback({
        kind: 'info',
        message: nextStatus.localPaused ? '已本机急停，远端输入已暂停。' : '已恢复远端输入接收。',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, status]);

  const handleLoadActivationCommand = useCallback(async () => {
    if (busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const result = await AndroidDaemonHostPlugin.getPrivilegedActivationCommand();
      if (!result.command) {
        setFeedback({ kind: 'error', message: '当前环境无法生成 Shizuku / 无线 ADB 激活命令。' });
        return;
      }
      setActivationCmd(result.command);
      if (typeof result.port === 'number' && result.port > 0) {
        setWorkerPortDraft(String(result.port));
      }
      if (typeof result.token === 'string' && result.token.length > 0) {
        setWorkerTokenDraft(result.token);
      }
      setFeedback({ kind: 'info', message: '已生成 Tier 1 激活命令，请通过 Shizuku 或无线 ADB 执行后再连接。' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleCopyActivationCommand = useCallback(async () => {
    if (!activationCmd) {
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(activationCmd);
        setFeedback({ kind: 'info', message: '已复制 Tier 1 激活命令到剪贴板。' });
      } else {
        setFeedback({ kind: 'error', message: '当前环境不支持自动复制，请长按手动选择命令文本。' });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [activationCmd]);

  const handleConnectWorker = useCallback(async () => {
    if (busy) {
      return;
    }
    const parsedPort = parsePortDraft(workerPortDraft);
    if (!parsedPort.ok || typeof parsedPort.port !== 'number') {
      setFeedback({ kind: 'error', message: parsedPort.ok ? '请输入 Worker 本地端口。' : parsedPort.error });
      return;
    }
    const token = workerTokenDraft.trim();
    if (!token) {
      setFeedback({ kind: 'error', message: '请输入 Worker 鉴权 Token。' });
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const nextStatus = await AndroidDaemonHostPlugin.connectPrivilegedWorker({ port: parsedPort.port, token });
      setStatus(nextStatus);
      setFeedback({
        kind: nextStatus.privilegedWorkerConnected ? 'info' : 'error',
        message: nextStatus.privilegedWorkerConnected
          ? 'Tier 1 特权 Worker 已连接。'
          : (nextStatus.errorMessage || '未能连接到 Tier 1 特权 Worker。'),
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, workerPortDraft, workerTokenDraft]);

  const handleDisconnectWorker = useCallback(async () => {
    if (busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const nextStatus = await AndroidDaemonHostPlugin.disconnectPrivilegedWorker();
      setStatus(nextStatus);
      setFeedback({ kind: 'info', message: '已断开 Tier 1 特权 Worker，回退至 Tier 0 标准档。' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleSelectMode = useCallback(async (mode: AndroidHostPreferredMode) => {
    if (!status || busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const nextStatus = await AndroidDaemonHostPlugin.setPreferredMode({ mode });
      setStatus(nextStatus);
      const ok = nextStatus.modeSwitchOk !== false;
      setFeedback({
        kind: ok ? 'info' : 'error',
        message: ok
          ? `已切换到${mode === 'root' ? 'Root 模式' : mode === 'shizuku' ? 'Shizuku 模式' : '普通模式（无障碍）'}。`
          : (nextStatus.modeSwitchError || '模式切换未完全就绪，请检查对应权限。'),
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, status]);

  const handleEnableAccessibilityAuto = useCallback(async () => {
    if (busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const res = await AndroidDaemonHostPlugin.enableAccessibilityAuto({ openSettingsFallback: true });
      const nextStatus = await AndroidDaemonHostPlugin.getStatus();
      setStatus(nextStatus);
      setFeedback({
        kind: res.enabled ? 'info' : res.openedSettings ? 'info' : 'error',
        message: res.enabled
          ? `无障碍服务已自动开启（${res.method || 'auto'}）。`
          : res.openedSettings
            ? '已打开系统无障碍设置，请开启 ZTerm 远控服务。'
            : (res.error || '未能自动开启无障碍服务。'),
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleRequestShizukuPermission = useCallback(async () => {
    if (busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const res = await AndroidDaemonHostPlugin.requestShizukuPermission();
      setStatus(res.status);
      setFeedback({
        kind: res.granted ? 'info' : 'error',
        message: res.granted ? '已获得 Shizuku 授权。' : (res.error || 'Shizuku 授权未通过。'),
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleToggleShizukuWorker = useCallback(async () => {
    if (!status || busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    const shizukuRunning = status.privilegedWorkerConnected && status.tier === 'shizuku-adb';
    try {
      const nextStatus = shizukuRunning
        ? await AndroidDaemonHostPlugin.stopShizukuWorker()
        : await AndroidDaemonHostPlugin.startShizukuWorker();
      setStatus(nextStatus);
      setFeedback({
        kind: 'info',
        message: shizukuRunning ? '已停止 Shizuku Worker。' : '已启动 Shizuku Worker（UID 2000）。',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, status]);

  const handleToggleRootWorker = useCallback(async () => {
    if (!status || busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    const seqBefore = statusEventSeqRef.current;
    try {
      const nextStatus = rootWorkerRunning
        ? await AndroidDaemonHostPlugin.stopRootWorker()
        : await AndroidDaemonHostPlugin.startRootWorker();
      if (statusEventSeqRef.current === seqBefore) {
        setStatus(nextStatus);
      }
      setFeedback({
        kind: nextStatus.state === 'error' ? 'error' : 'info',
        message: rootWorkerRunning ? '已停止 Root Worker。' : '已启动 Tier 2 Root Worker（su）。',
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy, rootWorkerRunning, status]);

  const handleExportMagisk = useCallback(async () => {
    if (busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const result = await AndroidDaemonHostPlugin.exportMagiskModule();
      setMagiskExport(result);
      setFeedback({
        kind: result.ok ? 'info' : 'error',
        message: result.ok
          ? `已导出 Magisk / KernelSU 模块：${result.fileName}`
          : (result.errorMessage || '导出 Magisk / KernelSU 模块失败。'),
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleConfigureMaxAttempts = useCallback(async (maxAttempts: number) => {
    if (busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const unlockStatus = await AndroidDaemonHostPlugin.configureUnlockPolicy({ maxAttempts });
      setStatus((current) => current ? {
        ...current,
        unlockMaxAttempts: unlockStatus.maxAttemptsBeforeCircuitBreak,
        unlockConsecutiveFailures: unlockStatus.consecutiveFailures,
        unlockCircuitBroken: unlockStatus.circuitBroken,
        hasSavedUnlockCredential: unlockStatus.hasSavedCredential,
      } : current);
      setFeedback({ kind: 'info', message: `已更新连续失败熔断阈值为 ${unlockStatus.maxAttemptsBeforeCircuitBreak} 次。` });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleClearUnlockCred = useCallback(async () => {
    if (busy) {
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const unlockStatus = await AndroidDaemonHostPlugin.configureUnlockPolicy({ clearSaved: true });
      setStatus((current) => current ? {
        ...current,
        hasSavedUnlockCredential: unlockStatus.hasSavedCredential,
        unlockConsecutiveFailures: unlockStatus.consecutiveFailures,
        unlockCircuitBroken: unlockStatus.circuitBroken,
      } : current);
      setFeedback({ kind: 'info', message: '已清除本机 Keystore 保存的解锁凭据。' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const handleOpenPermission = useCallback(async (actionKey: string, title: string) => {
    setFeedback(null);
    try {
      const result = await AndroidDaemonHostPlugin.openPermissionSettings({ actionKey });
      if (!result.opened) {
        setFeedback({ kind: 'error', message: `无法自动打开「${title}」系统设置，请在系统设置中手动配置。` });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  const toggleDisabled = busy || loading || !status || (!isActive && !startGate.allowed);
  const mediaProjectionDisabled = busy || loading || !status || (!status.mediaProjectionGranted && !startGate.allowed);
  const localPauseDisabled = busy || loading || !status || (!isActive && !status.mediaProjectionGranted && !status.localPaused);
  const relayStatusText = !status
    ? '--'
    : !prefs.useRelayAccount
      ? '仅本地模式'
      : status.relayConfigured
        ? '已配置'
        : '未配置';

  const activePreferredMode: AndroidHostPreferredMode = status?.preferredMode
    ?? (status?.tier === 'root' ? 'root' : status?.tier === 'shizuku-adb' ? 'shizuku' : 'standard');
  const shizukuWorkerRunning = Boolean(status?.privilegedWorkerConnected && status?.tier === 'shizuku-adb');
  const shizukuBadgeText = shizukuWorkerRunning
    ? 'Shizuku Worker 运行中'
    : !status?.shizukuInstalled
      ? '未安装 Shizuku'
      : !status?.shizukuBinderAlive
        ? 'Shizuku 未启动'
        : !status?.shizukuPermissionGranted
          ? '待授权'
          : '已就绪';

  return (
    <div style={settingsSectionStyle()} data-testid="android-host-section">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <SettingsSectionTitle>Android 被控端 / Daemon 模式</SettingsSectionTitle>
          <span
            data-testid="android-host-tier-badge"
            style={{
              fontSize: '12px',
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: '999px',
              color: tierMeta.color,
              backgroundColor: tierMeta.bg,
            }}
          >
            {tierMeta.label}
          </span>
        </div>
        <AmbientButton
          type="button"
          data-testid="android-host-refresh"
          disabled={loading || busy}
          onClick={() => void refreshAll()}
          style={{ minHeight: '36px', padding: '4px 10px', fontSize: '12px' }}
        >
          {loading ? '刷新中...' : '刷新状态'}
        </AmbientButton>
      </div>

      <div style={{ fontSize: '12px', lineHeight: 1.5, color: mutedColor }}>
        开启后将在本机以后台前台服务运行 zterm-daemon-lite（arm64-v8a），支持普通（无障碍）、Shizuku、Root 三种运行模式。要求 Android 10+（API 29+）。
      </div>

      <div
        data-testid="android-host-mode-selector"
        style={{
          padding: '12px',
          borderRadius: '12px',
          border: '1px solid var(--zterm-settings-border, #d5dde6)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13px', fontWeight: 700 }}>运行模式（三选一，重启自动保持）</span>
          <span
            data-testid="android-host-write-secure-badge"
            style={{
              fontSize: '11px',
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: '999px',
              color: status?.writeSecureSettingsGranted ? '#22c55e' : '#94a3b8',
              backgroundColor: status?.writeSecureSettingsGranted ? 'rgba(34, 197, 94, 0.16)' : 'rgba(148, 163, 184, 0.16)',
            }}
          >
            {status?.writeSecureSettingsGranted ? '已授权自动开启无障碍' : '自动开启无障碍未授权'}
          </span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: '8px' }}>
          {HOST_MODE_OPTIONS.map((opt) => {
            const selected = activePreferredMode === opt.mode;
            return (
              <AmbientButton
                key={opt.mode}
                type="button"
                variant="settings-segment"
                selected={selected}
                aria-pressed={selected}
                data-testid={`android-host-mode-${opt.mode}`}
                disabled={busy || loading || !status?.supported}
                onClick={() => void handleSelectMode(opt.mode)}
                style={{ width: '100%', minHeight: '40px', padding: '6px 8px', fontSize: '12px', fontWeight: selected ? 700 : 500 }}
              >
                {opt.label}
              </AmbientButton>
            );
          })}
        </div>

        <div style={{ fontSize: '12px', color: mutedColor, lineHeight: 1.4 }}>
          {HOST_MODE_OPTIONS.find((opt) => opt.mode === activePreferredMode)?.hint}
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <AmbientButton
            type="button"
            data-testid="android-host-enable-a11y-auto-btn"
            disabled={busy || loading || !status?.supported}
            onClick={() => void handleEnableAccessibilityAuto()}
            style={{ width: 'auto', minHeight: '36px', padding: '4px 12px', fontSize: '12px' }}
          >
            {status?.accessibilityEnabled ? '无障碍已启用' : '自动开启无障碍'}
          </AmbientButton>
        </div>
      </div>

      {!loading && status && !startGate.allowed && !isActive && startGate.reason ? (
        <div
          data-testid="android-host-unsupported-notice"
          role="alert"
          style={{
            padding: '10px 12px',
            borderRadius: '12px',
            border: '1px solid rgba(239, 68, 68, 0.4)',
            backgroundColor: 'rgba(239, 68, 68, 0.1)',
            color: '#fca5a5',
            fontSize: '13px',
            lineHeight: 1.5,
          }}
        >
          {startGate.reason}
        </div>
      ) : null}

      <div
        data-testid="android-host-status"
        style={{
          padding: '12px',
          borderRadius: '12px',
          border: '1px solid var(--zterm-settings-border, #d5dde6)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: '13px', fontWeight: 700 }}>运行状态</span>
            <span
              data-testid="android-host-state-badge"
              style={{
                fontSize: '12px',
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: '999px',
                color: stateMeta.color,
                backgroundColor: stateMeta.bg,
              }}
            >
              {stateMeta.label}
            </span>
          </div>
          <AmbientButton
            type="button"
            variant="settings-toggle"
            selected={isActive}
            data-testid="android-host-toggle"
            disabled={toggleDisabled}
            aria-pressed={isActive}
            onClick={() => void handleToggleHost()}
            style={{ width: 'auto', minWidth: '8rem', minHeight: '40px', padding: '6px 14px' }}
          >
            {busy ? '处理中...' : isActive ? '停止被控端' : '启动被控端'}
          </AmbientButton>
        </div>

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(9rem, 1fr))',
            gap: '6px 12px',
            fontSize: '12px',
            color: mutedColor,
          }}
        >
          <span>Host ID：{status?.hostId || '--'}</span>
          <span>本地端口：{status?.port ?? '--'}</span>
          <span>PID：{status?.pid ?? '--'}</span>
          <span>重启次数：{status?.restartCount ?? 0}</span>
          <span>Relay：{relayStatusText}</span>
          <span>API 版本：{status && status.apiLevel > 0 ? status.apiLevel : '--'}</span>
          <span>屏幕采集：{status?.mediaProjectionGranted ? '已授权' : '未授权'}</span>
          <span>无障碍服务：{status?.accessibilityEnabled ? '已启用' : '未启用'}</span>
        </div>

        <div
          data-testid="android-host-active-streams"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            flexWrap: 'wrap',
            paddingTop: '6px',
            borderTop: '1px solid rgba(148, 163, 184, 0.16)',
            fontSize: '12px',
            color: mutedColor,
          }}
        >
          <span>活跃观看流：{status?.activeStreams ?? 0}</span>
          <span>输入租约：{status?.activeInputLeaseHolder || '空闲'}</span>
          <span>远控状态：{status?.localPaused ? '已暂停（急停）' : '正常'}</span>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <AmbientButton
            type="button"
            variant="settings-toggle"
            selected={Boolean(status?.mediaProjectionGranted)}
            aria-pressed={Boolean(status?.mediaProjectionGranted)}
            data-testid="android-host-media-projection-btn"
            disabled={mediaProjectionDisabled}
            onClick={() => void handleToggleMediaProjection()}
            style={{ width: 'auto', minHeight: '38px', padding: '6px 12px', fontSize: '12px' }}
          >
            {status?.mediaProjectionGranted ? '停止屏幕采集（MediaProjection）' : '授权屏幕采集（MediaProjection）'}
          </AmbientButton>

          <AmbientButton
            type="button"
            variant="settings-toggle"
            selected={Boolean(status?.localPaused)}
            aria-pressed={Boolean(status?.localPaused)}
            data-testid="android-host-local-pause-toggle"
            disabled={localPauseDisabled}
            onClick={() => void handleToggleLocalPause()}
            style={{ width: 'auto', minHeight: '38px', padding: '6px 12px', fontSize: '12px' }}
          >
            {status?.localPaused ? '恢复远端输入（解除急停）' : '暂停远端输入（本机急停）'}
          </AmbientButton>
        </div>

        {status?.errorMessage ? (
          <div
            data-testid="android-host-status-error"
            style={{ fontSize: '12px', color: '#ef4444', lineHeight: 1.4 }}
          >
            {status.errorMessage}
          </div>
        ) : null}
      </div>

      <div
        data-testid="android-host-tier1-card"
        style={{
          padding: '12px',
          borderRadius: '12px',
          border: '1px solid var(--zterm-settings-border, #d5dde6)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13px', fontWeight: 700 }}>Tier 1 增强档（Shizuku / 无线 ADB）</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span
              data-testid="android-host-shizuku-badge"
              style={{
                fontSize: '11px',
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: '999px',
                color: shizukuWorkerRunning || status?.shizukuPermissionGranted ? '#22c55e' : '#f59e0b',
                backgroundColor: shizukuWorkerRunning || status?.shizukuPermissionGranted
                  ? 'rgba(34, 197, 94, 0.16)'
                  : 'rgba(245, 158, 11, 0.16)',
              }}
            >
              {shizukuBadgeText}
            </span>
            <span
              data-testid="android-host-worker-badge"
              style={{
                fontSize: '11px',
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: '999px',
                color: status?.privilegedWorkerConnected ? '#22c55e' : '#94a3b8',
                backgroundColor: status?.privilegedWorkerConnected ? 'rgba(34, 197, 94, 0.16)' : 'rgba(148, 163, 184, 0.16)',
              }}
            >
              {status?.privilegedWorkerConnected ? 'Worker 已连接' : 'Worker 未连接'}
            </span>
          </div>
        </div>

        <div style={{ fontSize: '12px', color: mutedColor, lineHeight: 1.5 }}>
          通过 Shizuku 或无线 ADB 启动 `app_process` 特权 Worker（UID 2000），可解锁静默抓屏、硬件级输入注入与本地熄屏防窥。
          熄屏防窥：{status?.privacyScreenOffSupported ? (status.privacyScreenOffActive ? '已开启' : '支持（未开启）') : '当前档位不支持'}
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <AmbientButton
            type="button"
            data-testid="android-host-shizuku-perm-btn"
            disabled={busy || loading || !status?.supported || !status?.shizukuBinderAlive || Boolean(status?.shizukuPermissionGranted)}
            onClick={() => void handleRequestShizukuPermission()}
            style={{ width: 'auto', minHeight: '36px', padding: '4px 12px', fontSize: '12px' }}
          >
            {status?.shizukuPermissionGranted ? 'Shizuku 已授权' : '申请 Shizuku 授权'}
          </AmbientButton>
          <AmbientButton
            type="button"
            data-testid="android-host-shizuku-worker-btn"
            disabled={busy || loading || !status?.supported || (!shizukuWorkerRunning && !status?.shizukuPermissionGranted)}
            onClick={() => void handleToggleShizukuWorker()}
            style={{ width: 'auto', minHeight: '36px', padding: '4px 12px', fontSize: '12px' }}
          >
            {shizukuWorkerRunning ? '停止 Shizuku Worker' : '启动 Shizuku Worker (UID 2000)'}
          </AmbientButton>
          <AmbientButton
            type="button"
            data-testid="android-host-get-activation-cmd"
            disabled={busy || loading}
            onClick={() => void handleLoadActivationCommand()}
            style={{ width: 'auto', minHeight: '36px', padding: '4px 12px', fontSize: '12px' }}
          >
            获取激活命令
          </AmbientButton>
          {activationCmd ? (
            <AmbientButton
              type="button"
              data-testid="android-host-copy-activation-cmd"
              onClick={() => void handleCopyActivationCommand()}
              style={{ width: 'auto', minHeight: '36px', padding: '4px 12px', fontSize: '12px' }}
            >
              复制命令
            </AmbientButton>
          ) : null}
        </div>

        {activationCmd ? (
          <pre
            data-testid="android-host-activation-cmd"
            style={{
              margin: 0,
              padding: '8px 10px',
              borderRadius: '8px',
              backgroundColor: 'rgba(15, 23, 42, 0.55)',
              color: '#e2e8f0',
              fontSize: '11px',
              lineHeight: 1.4,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
              userSelect: 'all',
            }}
          >
            {activationCmd}
          </pre>
        ) : null}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '8px' }}>
          <AmbientInput
            type="text"
            inputMode="numeric"
            data-testid="android-host-worker-port-input"
            value={workerPortDraft}
            onChange={(e) => setWorkerPortDraft(e.currentTarget.value)}
            placeholder="Worker 端口"
            style={settingsInputStyle()}
          />
          <AmbientInput
            type="password"
            data-testid="android-host-worker-token-input"
            value={workerTokenDraft}
            onChange={(e) => setWorkerTokenDraft(e.currentTarget.value)}
            placeholder="Worker Token"
            style={settingsInputStyle()}
          />
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {status?.privilegedWorkerConnected ? (
            <AmbientButton
              type="button"
              data-testid="android-host-worker-disconnect-btn"
              disabled={busy}
              onClick={() => void handleDisconnectWorker()}
              style={{ width: 'auto', minHeight: '38px', padding: '6px 12px', fontSize: '12px' }}
            >
              断开 Tier 1 Worker
            </AmbientButton>
          ) : (
            <AmbientButton
              type="button"
              data-testid="android-host-worker-connect-btn"
              disabled={busy || loading || !status?.supported}
              onClick={() => void handleConnectWorker()}
              style={{ width: 'auto', minHeight: '38px', padding: '6px 12px', fontSize: '12px' }}
            >
              连接 Tier 1 Worker
            </AmbientButton>
          )}
        </div>
      </div>

      <div
        data-testid="android-host-tier2-card"
        style={{
          padding: '12px',
          borderRadius: '12px',
          border: '1px solid var(--zterm-settings-border, #d5dde6)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13px', fontWeight: 700 }}>Tier 2 完整档（Root / Magisk-KernelSU）</span>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span
              style={{
                fontSize: '11px',
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: '999px',
                color: status?.rootAvailable ? '#ef4444' : '#94a3b8',
                backgroundColor: status?.rootAvailable ? 'rgba(239, 68, 68, 0.16)' : 'rgba(148, 163, 184, 0.16)',
              }}
            >
              {status?.rootAvailable ? 'Root 可用' : 'Root 不可用'}
            </span>
            <span
              data-testid="android-host-magisk-badge"
              style={{
                fontSize: '11px',
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: '999px',
                color: status?.magiskModuleInstalled ? '#22c55e' : '#94a3b8',
                backgroundColor: status?.magiskModuleInstalled ? 'rgba(34, 197, 94, 0.16)' : 'rgba(148, 163, 184, 0.16)',
              }}
            >
              {status?.magiskModuleInstalled ? '模块已安装' : '未安装模块'}
            </span>
          </div>
        </div>

        <div style={{ fontSize: '12px', color: mutedColor, lineHeight: 1.5 }}>
          通过 `su` 即时拉起 Root Worker（UID 0）解锁锁屏抓屏、远程解锁与硬件级注入；可选导出 Magisk / KernelSU 模块包实现开机常驻。
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <AmbientButton
            type="button"
            data-testid="android-host-root-worker-btn"
            disabled={busy || loading || !status?.supported || (!rootWorkerRunning && !status?.rootAvailable)}
            onClick={() => void handleToggleRootWorker()}
            style={{ width: 'auto', minHeight: '38px', padding: '6px 12px', fontSize: '12px' }}
          >
            {rootWorkerRunning ? '停止 Root Worker' : '启动 Root Worker (su)'}
          </AmbientButton>
          <AmbientButton
            type="button"
            data-testid="android-host-export-magisk-btn"
            disabled={busy || loading || !status?.supported}
            onClick={() => void handleExportMagisk()}
            style={{ width: 'auto', minHeight: '38px', padding: '6px 12px', fontSize: '12px' }}
          >
            导出 Magisk / KernelSU 模块 (.zip)
          </AmbientButton>
        </div>

        {magiskExport ? (
          <div
            data-testid="android-host-magisk-export-result"
            style={{ fontSize: '12px', color: magiskExport.ok ? '#86efac' : '#fca5a5', lineHeight: 1.4, wordBreak: 'break-all' }}
          >
            {magiskExport.ok
              ? `已导出：${magiskExport.fileName}（${magiskExport.sizeBytes} 字节）· ${magiskExport.path}`
              : (magiskExport.errorMessage || '导出失败')}
          </div>
        ) : null}
      </div>

      <div
        data-testid="android-host-unlock-security-card"
        style={{
          padding: '12px',
          borderRadius: '12px',
          border: '1px solid var(--zterm-settings-border, #d5dde6)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '13px', fontWeight: 700 }}>远程解锁安全与熔断</span>
          <span
            data-testid="android-host-unlock-circuit-badge"
            style={{
              fontSize: '11px',
              fontWeight: 700,
              padding: '2px 8px',
              borderRadius: '999px',
              color: status?.unlockCircuitBroken ? '#ef4444' : '#22c55e',
              backgroundColor: status?.unlockCircuitBroken ? 'rgba(239, 68, 68, 0.16)' : 'rgba(34, 197, 94, 0.16)',
            }}
          >
            {status?.unlockCircuitBroken
              ? `已熔断（失败 ${status.unlockConsecutiveFailures}/${status.unlockMaxAttempts}）`
              : `正常（失败 ${status?.unlockConsecutiveFailures ?? 0}/${status?.unlockMaxAttempts ?? 3}）`}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: '12px', color: mutedColor }}>最大连续失败熔断次数</span>
          <div style={{ display: 'flex', gap: 6 }}>
            {UNLOCK_MAX_ATTEMPT_OPTIONS.map((count) => (
              <AmbientButton
                key={count}
                type="button"
                variant="settings-segment"
                selected={(status?.unlockMaxAttempts ?? 3) === count}
                aria-pressed={(status?.unlockMaxAttempts ?? 3) === count}
                data-testid={`android-host-unlock-max-attempts-${count}`}
                disabled={busy || loading || !status?.supported}
                onClick={() => void handleConfigureMaxAttempts(count)}
                style={{ minWidth: '2.5rem', minHeight: '34px', padding: '4px 10px', fontSize: '12px' }}
              >
                {count}
              </AmbientButton>
            ))}
          </div>
        </div>

        <AmbientButton
          type="button"
          data-testid="android-host-clear-unlock-cred-btn"
          disabled={busy || loading || !status?.supported || !status?.hasSavedUnlockCredential}
          onClick={() => void handleClearUnlockCred()}
          style={{ width: 'auto', minHeight: '36px', padding: '4px 12px', fontSize: '12px' }}
        >
          清除已保存解锁凭据
        </AmbientButton>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px' }}>
          本地端口（可选）
          <AmbientInput
            type="text"
            inputMode="numeric"
            data-testid="android-host-port-input"
            value={prefs.portDraft}
            onChange={(e) => updatePrefs({ portDraft: e.currentTarget.value })}
            placeholder={String(DEFAULT_ANDROID_HOST_PORT)}
            style={settingsInputStyle()}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px' }}>
          设备显示名（可选）
          <AmbientInput
            type="text"
            data-testid="android-host-device-name-input"
            value={prefs.deviceNameDraft}
            onChange={(e) => updatePrefs({ deviceNameDraft: e.currentTarget.value })}
            placeholder="默认复用当前设备名"
            style={settingsInputStyle()}
          />
        </label>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <div style={{ fontSize: '13px', fontWeight: 700 }}>连接与安全策略</div>
        <AmbientButton
          type="button"
          variant="settings-toggle"
          selected={prefs.useRelayAccount}
          aria-pressed={prefs.useRelayAccount}
          data-testid="android-host-relay-toggle"
          onClick={() => updatePrefs({ useRelayAccount: !prefs.useRelayAccount })}
        >
          {prefs.useRelayAccount ? '已启用：复用当前 Relay 账号' : '仅本地运行（disableRelay）'}
        </AmbientButton>

        <AmbientButton
          type="button"
          variant="settings-toggle"
          selected={prefs.unattendedDirectConnect}
          aria-pressed={prefs.unattendedDirectConnect}
          data-testid="android-host-unattended-toggle"
          onClick={() => updatePrefs({ unattendedDirectConnect: !prefs.unattendedDirectConnect })}
        >
          {prefs.unattendedDirectConnect ? '无人值守直连（同账号默认允许）' : '每次远程接入需本机确认'}
        </AmbientButton>

        <AmbientButton
          type="button"
          variant="settings-toggle"
          selected={prefs.remoteShellEnabled}
          aria-pressed={prefs.remoteShellEnabled}
          data-testid="android-host-shell-toggle"
          onClick={() => updatePrefs({ remoteShellEnabled: !prefs.remoteShellEnabled })}
        >
          {prefs.remoteShellEnabled ? '远程 Shell：已开启' : '远程 Shell：已关闭'}
        </AmbientButton>

        <AmbientButton
          type="button"
          variant="settings-toggle"
          selected={effectiveFullFsEnabled}
          aria-pressed={effectiveFullFsEnabled}
          disabled={!isRootTier}
          data-testid="android-host-full-fs-toggle"
          onClick={() => {
            if (!isRootTier) {
              return;
            }
            updatePrefs({ fullFsEnabled: !prefs.fullFsEnabled });
          }}
        >
          {!isRootTier
            ? 'Root 全路径 File Hub：已关闭（仅 Tier 2 Root 可用）'
            : effectiveFullFsEnabled
              ? 'Root 全路径 File Hub：已开启（高风险）'
              : 'Root 全路径 File Hub：已关闭'}
        </AmbientButton>
      </div>

      {feedback ? (
        <div
          data-testid="android-host-feedback"
          style={{
            fontSize: '12px',
            lineHeight: 1.5,
            color: feedback.kind === 'error' ? '#ef4444' : '#22c55e',
          }}
        >
          {feedback.message}
        </div>
      ) : null}

      <div
        data-testid="android-host-checklist"
        style={{
          padding: '12px',
          borderRadius: '12px',
          border: '1px solid var(--zterm-settings-border, #d5dde6)',
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ fontSize: '13px', fontWeight: 700 }}>ROM 保活与权限自检清单</div>
        {!checklist || checklist.items.length === 0 ? (
          <div style={{ fontSize: '12px', color: mutedColor }}>
            当前环境暂无可用的 ROM 与权限自检项。
          </div>
        ) : (
          checklist.items.map((item) => {
            const meta = CHECKLIST_STATUS_META[item.status];
            return (
              <div
                key={item.id}
                data-testid={`android-host-checklist-item-${item.id}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: '8px',
                  padding: '8px 0',
                  borderTop: '1px solid rgba(148, 163, 184, 0.16)',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <span
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '1px 6px',
                        borderRadius: '999px',
                        color: meta.color,
                        backgroundColor: meta.bg,
                      }}
                    >
                      {meta.label}
                    </span>
                    <span style={{ fontSize: '13px', fontWeight: 600 }}>{item.title}</span>
                  </div>
                  <div style={{ fontSize: '12px', color: mutedColor, lineHeight: 1.4 }}>{item.detail}</div>
                </div>
                {item.actionKey ? (
                  <AmbientButton
                    type="button"
                    data-testid={`android-host-checklist-action-${item.id}`}
                    onClick={() => void handleOpenPermission(item.actionKey!, item.title)}
                    style={{ width: 'auto', minHeight: '34px', padding: '4px 10px', fontSize: '12px', flexShrink: 0 }}
                  >
                    去设置
                  </AmbientButton>
                ) : null}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
