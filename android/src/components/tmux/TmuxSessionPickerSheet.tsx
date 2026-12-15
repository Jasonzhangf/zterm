import { useEffect, useMemo, useState } from 'react';
import {
  type BridgeServerPreset,
  type BridgeSettings,
} from '../../lib/bridge-settings';
import { buildBridgeServerPresetViews } from '../../lib/bridge-server-presets-view';
import { RelayDevicePicker } from '../connection-form/RelayDevicePicker';
import { useTraversalRelayDaemonDevices } from '../../hooks/useTraversalRelayDaemonDevices';
import { DEFAULT_BRIDGE_PORT } from '../../lib/mobile-config';
import { mobileTheme } from '../../lib/mobile-ui';
import { RenameDialog } from '../terminal/RenameDialog';
import { ZtermDialog } from '../terminal/ZtermDialog';
import { formatTargetBadge, isLikelyTailscaleHost } from '../../lib/network-target';
import { normalizeBridgeTarget, resolveRelayDeviceBridgeTarget } from '../../lib/session-picker';
import { normalizeRemoteTmuxSessionNames } from '../../lib/tmux-session-list';
import { type BridgeTarget, createTmuxSession, fetchTmuxSessions, renameTmuxSession } from '../../lib/tmux-sessions';
import type { ConfigShareQuickAction, ConfigShareShortcutAction, Host } from '../../lib/types';
import {
  formatRefreshAge,
  formatRefreshClock,
  getTargetRelayHostId,
  hasRelayRtcEndpointCandidate,
} from './tmux-session-picker-helpers';
import { TmuxPickerConfigShareSection } from './TmuxPickerConfigShareSection';
import {
  buildTmuxSessionPickerRows,
  findOpenTabsMissingFromRemote,
  filterActionableTmuxSelections,
  shouldAutoRefreshTmuxPicker,
} from './tmux-session-picker-rows';
import {
  TMUX_PICKER_CREATE_ADMISSION_CHIPS,
  TMUX_PICKER_REFRESH_ADMISSION_CHIPS,
  TMUX_PICKER_RENAME_ROUTE_CHIPS,
  TMUX_PICKER_ROW_PROJECTION_CHIPS,
} from './tmux-session-picker-chips';
import { AmbientButton, AmbientInput } from '../ambient';

interface TmuxSessionPickerSheetProps {
  mode: 'new-connection' | 'quick-tab' | 'edit-group';
  open: boolean;
  servers: BridgeServerPreset[];
  bridgeSettings: Pick<BridgeSettings, 'signalUrl' | 'turnServerUrl' | 'turnUsername' | 'turnCredential' | 'transportMode' | 'traversalRelay'>;
  openTabs?: Array<{
    id: string;
    sessionName: string;
    customName?: string;
    bridgeHost: string;
    bridgePort: number;
    daemonHostId?: string;
  }>;
  activeTabId?: string | null;
  initialTarget?: Partial<BridgeTarget> | null;
  initialSelectedSessions?: string[];
  shareableHosts?: Host[];
  quickActions?: ConfigShareQuickAction[];
  shortcutActions?: ConfigShareShortcutAction[];
  onClose: () => void;
  onSwitchOpenTab?: (sessionId: string) => void;
  onRenameOpenTab?: (sessionId: string, nextName: string) => void;
  onCloseOpenTab?: (sessionId: string, source?: string) => void;
  onOpenTmuxSession: (target: BridgeTarget, sessionName: string) => void;
  onOpenMultipleTmuxSessions: (target: BridgeTarget, sessionNames: string[]) => void;
  onSelectCleanSession: (target: BridgeTarget) => void;
  onKillTmuxSession: (target: BridgeTarget, sessionName: string) => Promise<void>;
  onImportConnectionLink?: (input: string) => { ok: true; name: string } | { ok: false; error: string };
  onSaveGroupSelection?: (target: BridgeTarget, sessionNames: string[]) => void;
  onRemoteSessionsRefreshed?: (target: BridgeTarget, sessionNames: string[]) => void;
}

type DiscoveryState = 'idle' | 'loading' | 'done' | 'error';

const EMPTY_SELECTED_SESSIONS: string[] = [];
const EMPTY_SHAREABLE_HOSTS: Host[] = [];
const EMPTY_QUICK_ACTIONS: ConfigShareQuickAction[] = [];
const EMPTY_SHORTCUT_ACTIONS: ConfigShareShortcutAction[] = [];

function SectionTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
      <div style={{ fontSize: '15px', fontWeight: 800, color: mobileTheme.colors.lightText }}>{title}</div>
      {subtitle && <div style={{ fontSize: '12px', color: mobileTheme.colors.lightMuted, lineHeight: 1.5 }}>{subtitle}</div>}
    </div>
  );
}

export function TmuxSessionPickerSheet({
  mode,
  open,
  servers,
  bridgeSettings,
  openTabs = [],
  activeTabId = null,
  initialTarget,
  initialSelectedSessions = EMPTY_SELECTED_SESSIONS,
  shareableHosts = EMPTY_SHAREABLE_HOSTS,
  quickActions = EMPTY_QUICK_ACTIONS,
  shortcutActions = EMPTY_SHORTCUT_ACTIONS,
  onClose,
  onSwitchOpenTab,
  onRenameOpenTab,
  onCloseOpenTab,
  onOpenTmuxSession,
  onOpenMultipleTmuxSessions,
  onSelectCleanSession,
  onKillTmuxSession,
  onImportConnectionLink,
  onSaveGroupSelection,
  onRemoteSessionsRefreshed,
}: TmuxSessionPickerSheetProps) {
  const [selectedTarget, setSelectedTarget] = useState<BridgeTarget>(() => normalizeBridgeTarget(initialTarget));
  const [availableSessions, setAvailableSessions] = useState<string[]>([]);
  const [selectedSessions, setSelectedSessions] = useState<string[]>([]);
  const [discoveryState, setDiscoveryState] = useState<DiscoveryState>('idle');
  const [errorMessage, setErrorMessage] = useState('');
  const [actionErrorMessage, setActionErrorMessage] = useState('');
  const [newSessionName, setNewSessionName] = useState('');
  const [newSessionBackend, setNewSessionBackend] = useState<'tmux' | 'herdr'>(
    initialTarget?.terminalBackend === 'herdr' ? 'herdr' : 'tmux',
  );
  const [backendChoiceOpen, setBackendChoiceOpen] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<{
    kind: 'remote';
    sessionName: string;
  } | {
    kind: 'openTab';
    sessionId: string;
    currentName: string;
  } | null>(null);
  const [renameErrorMessage, setRenameErrorMessage] = useState('');
  const [killConfirmSession, setKillConfirmSession] = useState<string | null>(null);
  const [killBusy, setKillBusy] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  const [clockTick, setClockTick] = useState(0);
  const { devices: relayDevices, refresh: refreshRelayDevices } = useTraversalRelayDaemonDevices(
    Boolean(bridgeSettings.traversalRelay?.accessToken) && open,
  );

  useEffect(() => {
    if (!open) {
      return;
    }
    setSelectedTarget(normalizeBridgeTarget(initialTarget));
    setSelectedSessions(initialSelectedSessions);
    setNewSessionName('');
    setNewSessionBackend(initialTarget?.terminalBackend === 'herdr' ? 'herdr' : 'tmux');
    setBackendChoiceOpen(false);
    setRenameTarget(null);
    setRenameErrorMessage('');
    setActionErrorMessage('');
    setAvailableSessions([]);
    setDiscoveryState('idle');
    setErrorMessage('');
    setActionErrorMessage('');
    setLastRefreshedAt(null);
    refreshRelayDevices();
  }, [initialSelectedSessions, initialTarget, open, refreshRelayDevices]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const timer = window.setInterval(() => setClockTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (!open) {
      return;
    }
    setAvailableSessions([]);
    setSelectedSessions([]);
    setDiscoveryState('idle');
    setErrorMessage('');
    setLastRefreshedAt(null);
  }, [open, selectedTarget.authToken, selectedTarget.bridgeHost, selectedTarget.bridgePort]);

  const serverViews = useMemo(() => buildBridgeServerPresetViews(servers), [servers]);
  const sortedServers = useMemo(() => serverViews.map((entry) => entry.server), [serverViews]);
  const statusTone =
    discoveryState === 'done'
      ? mobileTheme.colors.accent
      : discoveryState === 'error'
        ? mobileTheme.colors.danger
        : 'var(--zterm-settings-warning)';
  void clockTick;
  const isEditGroupMode = mode === 'edit-group';
  const relayEnabled = Boolean(bridgeSettings.traversalRelay?.accessToken);
  const relayDevicesAvailable = relayEnabled && relayDevices.length > 0;
  const selectedTargetRelayHostId = getTargetRelayHostId(selectedTarget);
  const selectedTargetCanUseRelayTransport = relayEnabled
    && Boolean(selectedTargetRelayHostId)
    && hasRelayRtcEndpointCandidate(selectedTarget);
  const selectedTargetIsRelayDirectoryTarget = relayEnabled
    && Boolean(selectedTargetRelayHostId)
    && (
      selectedTargetCanUseRelayTransport
      || (selectedTarget.relayTmuxSessions || []).length > 0
      || Boolean(selectedTarget.relayDeviceId?.trim())
    );
  const targetInputLocked = selectedTargetCanUseRelayTransport && !selectedTarget.bridgeHost.trim();
  const showOpenTabState = true;
  const unifiedSessionRows = useMemo(() => buildTmuxSessionPickerRows({
    availableSessions,
    openTabs,
    target: selectedTarget,
    includeOpenTabs: showOpenTabState,
  }), [
    availableSessions,
    openTabs,
    selectedTarget.bridgeHost,
    selectedTarget.bridgePort,
    selectedTarget.daemonHostId,
    selectedTarget.relayHostId,
    showOpenTabState,
  ]);
  const actionableSelectedSessions = useMemo(() => (
    filterActionableTmuxSelections(selectedSessions, unifiedSessionRows, showOpenTabState)
  ), [selectedSessions, showOpenTabState, unifiedSessionRows]);
  const selectedCount = actionableSelectedSessions.length;

  const handleRefreshNow = async () => {
    const discoveryTarget = { ...selectedTarget, terminalBackend: undefined };
    const relayHostId = getTargetRelayHostId(discoveryTarget);
    const canUseRelayTransport = relayEnabled && Boolean(relayHostId) && hasRelayRtcEndpointCandidate(selectedTarget);
    const admission = TMUX_PICKER_REFRESH_ADMISSION_CHIPS.run(undefined, {
      bridgeHost: discoveryTarget.bridgeHost,
      authToken: discoveryTarget.authToken,
      relayEnabled,
      canUseRelayTransport,
    });
    if (!admission.allowed) {
      setAvailableSessions([]);
      setSelectedSessions([]);
      setDiscoveryState('idle');
      setErrorMessage(admission.errorMessage || '');
      setLastRefreshedAt(null);
      return;
    }

    setDiscoveryState('loading');
    setErrorMessage('');
    setActionErrorMessage('');
    try {
      const sessions = normalizeRemoteTmuxSessionNames(await fetchTmuxSessions(discoveryTarget, bridgeSettings));
      const missingOpenTabs = findOpenTabsMissingFromRemote({
        availableSessions: sessions,
        openTabs,
        target: discoveryTarget,
      });
      setAvailableSessions(sessions);
      setSelectedSessions((current) => {
        const nextRows = buildTmuxSessionPickerRows({
          availableSessions: sessions,
          openTabs,
          target: discoveryTarget,
          includeOpenTabs: showOpenTabState,
        });
        return filterActionableTmuxSelections(current, nextRows, showOpenTabState);
      });
      setDiscoveryState('done');
      setErrorMessage('');
      setLastRefreshedAt(Date.now());
      missingOpenTabs.forEach((tab) => {
        onCloseOpenTab?.(tab.id, 'session-picker-remote-missing');
      });
      onRemoteSessionsRefreshed?.(discoveryTarget, sessions);
    } catch (error) {
      setAvailableSessions([]);
      setSelectedSessions([]);
      setDiscoveryState('error');
      setErrorMessage(error instanceof Error ? error.message : String(error));
      setLastRefreshedAt(null);
    }
  };

  useEffect(() => {
    if (!shouldAutoRefreshTmuxPicker({
      open,
      relayDirectoryTarget: selectedTargetIsRelayDirectoryTarget,
      target: selectedTarget,
    })) {
      return;
    }
    void handleRefreshNow();
  }, [
    open,
    selectedTargetIsRelayDirectoryTarget,
    selectedTarget.authToken,
    selectedTarget.bridgeHost,
    selectedTarget.bridgePort,
    selectedTarget.daemonHostId,
    selectedTarget.relayEndpointCandidates,
    selectedTarget.relayHostId,
    selectedTarget.relayTmuxSessions,
  ]);

  const handleCreateSession = async (backend = newSessionBackend) => {
    const createPlan = TMUX_PICKER_CREATE_ADMISSION_CHIPS.run(undefined, {
      bridgeHost: selectedTarget.bridgeHost,
      canUseRelayTransport: selectedTargetCanUseRelayTransport,
      rawSessionName: newSessionName,
      backend,
    });
    if (createPlan.errorMessage) {
      setActionErrorMessage(createPlan.errorMessage);
      return;
    }
    const { sessionName } = createPlan;

    setBusyAction(`create:${sessionName}`);
    setActionErrorMessage('');
    try {
      const creationTarget = { ...selectedTarget, terminalBackend: backend };
      await createTmuxSession(creationTarget, bridgeSettings, sessionName);
      setNewSessionName('');
      setActionErrorMessage('');
      if (createPlan.action === 'create-and-open-herdr') {
        onOpenTmuxSession({ ...creationTarget, terminalBackend: undefined }, sessionName);
        return;
      }
      await handleRefreshNow();
    } catch (error) {
      setActionErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRenameSession = (sessionName: string) => {
    setRenameErrorMessage('');
    setRenameTarget({ kind: 'remote', sessionName });
  };

  const handleKillSession = async (sessionName: string) => {
    setKillConfirmSession(sessionName);
    setActionErrorMessage('');
  };

  const handleConfirmKillSession = async () => {
    const sessionName = killConfirmSession;
    if (!sessionName) {
      return;
    }
    setKillBusy(true);
    setBusyAction(`kill:${sessionName}`);
    setActionErrorMessage('');
    try {
      await onKillTmuxSession(selectedTarget, sessionName);
      setSelectedSessions((current) => current.filter((item) => item !== sessionName));
      setActionErrorMessage('');
      await handleRefreshNow();
    } catch (error) {
      setActionErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setKillConfirmSession(null);
      setKillBusy(false);
      setBusyAction(null);
    }
  };

  const toggleSession = (sessionName: string) => {
    setSelectedSessions((current) =>
      current.includes(sessionName) ? current.filter((item) => item !== sessionName) : [...current, sessionName],
    );
  };

  const handleRenameOpenTab = (sessionId: string, currentName: string) => {
    setRenameErrorMessage('');
    setRenameTarget({ kind: 'openTab', sessionId, currentName });
  };

  const submitRename = (nextName: string) => {
    const target = renameTarget;
    const renamePlan = TMUX_PICKER_RENAME_ROUTE_CHIPS.run(undefined, {
      target,
      rawNextName: nextName,
    });
    if (
      renamePlan.action === 'ignore-empty-or-no-target'
      || renamePlan.action === 'ignore-unchanged-remote-session'
      || !target
    ) {
      return;
    }
    if (renamePlan.action === 'dismiss-unchanged-open-tab') {
      setRenameTarget(null);
      setRenameErrorMessage('');
      return;
    }
    if (renamePlan.action === 'commit-open-tab-rename' && target.kind === 'openTab') {
      setRenameTarget(null);
      setRenameErrorMessage('');
      onRenameOpenTab?.(target.sessionId, renamePlan.normalizedName);
      return;
    }
    if (target.kind !== 'remote') {
      return;
    }

    const { normalizedName } = renamePlan;
    const previousSessionName = target.sessionName;
    setBusyAction(`rename:${previousSessionName}`);
    setRenameErrorMessage('');
    void (async () => {
      try {
        await renameTmuxSession(selectedTarget, bridgeSettings, previousSessionName, normalizedName);
        setSelectedSessions((current) => current.map((item) => (item === previousSessionName ? normalizedName : item)));
        setRenameTarget(null);
        setRenameErrorMessage('');
        await handleRefreshNow();
      } catch (error) {
        setRenameErrorMessage(error instanceof Error ? error.message : String(error));
      } finally {
        setBusyAction(null);
      }
    })();
  };

  const [rendered, setRendered] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setClosing(false);
      setRendered(true);
      return;
    }
    if (!rendered) {
      return;
    }
    setClosing(true);
    const handle = window.setTimeout(() => {
      setRendered(false);
      setClosing(false);
    }, 280);
    return () => window.clearTimeout(handle);
  }, [open, rendered]);

  if (!rendered) {
    return null;
  }

  return (
    <div
      data-tmux-picker-overlay
      data-state={closing ? 'closing' : 'open'}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        backgroundColor: 'var(--zterm-sheet-overlay)',
        display: 'flex',
        alignItems: 'flex-end',
      }}
      onClick={onClose}
    >
      <div
        data-tmux-picker-panel
        data-state={closing ? 'closing' : 'open'}
        onClick={(event) => event.stopPropagation()}
        style={{
          width: '100%',
          maxHeight: '86dvh',
          overflowY: 'auto',
          WebkitOverflowScrolling: 'touch',
          borderTopLeftRadius: '28px',
          borderTopRightRadius: '28px',
          backgroundColor: 'var(--zterm-settings-background)',
          padding: `${mobileTheme.safeArea.top} 16px ${mobileTheme.safeArea.bottom}`,
          boxShadow: mobileTheme.shadow.strong,
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: '21px', fontWeight: 800, color: mobileTheme.colors.lightText }}>
              {mode === 'quick-tab' ? 'Quick New Tab' : mode === 'edit-group' ? 'Edit Server Group' : 'New Connection'}
            </div>
            <div style={{ marginTop: '4px', fontSize: '13px', color: mobileTheme.colors.lightMuted, lineHeight: 1.5 }}>
              {isEditGroupMode
                ? '先显式 Connect/Refresh，再把这个服务器上要记住的 tmux sessions 勾出来。'
                : mode === 'new-connection'
                  ? '先新增一台服务器，再继续选择已有 target 或 clean session。'
                  : '先输入/选择 Tailscale IP，再拉 tmux sessions。支持多选勾选后一次打开多个 tab。'}
            </div>
          </div>
          <AmbientButton
            onClick={onClose}
            style={{
              width: '42px',
              height: '42px',
              borderRadius: '14px',
              border: 'none',
            backgroundColor: 'var(--zterm-settings-surface)',
              color: 'var(--zterm-settings-text)',
              fontSize: '20px',
              boxShadow: mobileTheme.shadow.soft,
            }}
          >
            ×
          </AmbientButton>
        </div>

        {mode === 'new-connection' && (
          <div
            style={{
              borderRadius: '22px',
              padding: '16px',
              backgroundColor: 'var(--zterm-settings-surface)',
              boxShadow: mobileTheme.shadow.soft,
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <SectionTitle
              title="新增服务器"
              subtitle="这一步是创建一台新的服务器配置，不和已有服务器混成一个语义。"
            />
            <AmbientButton
              type="button"
              data-testid="tmux-session-picker-add-server"
              onClick={() => onSelectCleanSession(selectedTarget)}
              style={{
                border: 'none',
                borderRadius: '18px',
                padding: '14px',
                backgroundColor: 'var(--zterm-skeu-material)',
                color: 'var(--zterm-settings-text)',
                fontWeight: 800,
                textAlign: 'left',
              }}
            >
              新增服务器
            </AmbientButton>
          </div>
        )}

        {mode === 'new-connection' && (
          <TmuxPickerConfigShareSection
            open={open}
            shareableHosts={shareableHosts}
            quickActions={quickActions}
            shortcutActions={shortcutActions}
            onImportConnectionLink={onImportConnectionLink}
          />
        )}

        {relayDevicesAvailable && (
          <div
            style={{
              borderRadius: '22px',
              padding: '16px',
              backgroundColor: 'var(--zterm-settings-surface)',
              boxShadow: mobileTheme.shadow.soft,
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <SectionTitle title="Daemon" subtitle="Relay daemon 是可选 route；直接 Tailscale/bridge target 仍可在下方输入或选择后刷新。" />
            <RelayDevicePicker
              relayEnabled
              devices={relayDevices}
              selectedRelayHostId={selectedTarget.relayHostId || selectedTarget.daemonHostId || ''}
              selectedRelayDeviceId={selectedTarget.relayDeviceId || ''}
              onSelect={(device) => {
                const resolvedTarget = resolveRelayDeviceBridgeTarget(sortedServers, device);
                setSelectedTarget((current) => ({
                  ...current,
                  ...resolvedTarget,
                }));
                setAvailableSessions([]);
                setSelectedSessions([]);
                setDiscoveryState('loading');
                setErrorMessage('');
                setLastRefreshedAt(null);
              }}
              onClear={() =>
                setSelectedTarget((current) => ({
                  ...current,
                  daemonHostId: '',
                  relayHostId: '',
                  relayDeviceId: '',
                }))
              }
            />
          </div>
        )}

        <div
          style={{
            borderRadius: '22px',
            padding: '16px',
            backgroundColor: 'var(--zterm-settings-surface)',
            boxShadow: mobileTheme.shadow.soft,
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <SectionTitle
            title={mode === 'new-connection' ? '已有服务器' : 'Target'}
            subtitle={
              relayDevicesAvailable
                ? '可直接刷新 Tailscale/bridge target；选择 Relay daemon 时也可以通过 relay-rtc 刷新 tmux sessions。'
                : '支持手动输入 Tailscale IP/域名；填写完成后显式点击 Connect，才会测试连通并刷新 tmux sessions。'
            }
          />
          <AmbientInput
            value={selectedTarget.bridgeHost}
            onChange={(event) => setSelectedTarget((current) => ({ ...current, bridgeHost: event.target.value }))}
            placeholder="100.127.23.27 或 your-device.ts.net"
            disabled={targetInputLocked}
            style={{
              minHeight: '48px',
              borderRadius: '16px',
              border: `1px solid ${mobileTheme.colors.lightBorder}`,
              padding: '0 14px',
              fontSize: '15px',
            }}
          />
          <div style={{ display: 'flex', gap: '10px' }}>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }} aria-label="new session backend">
              {(['tmux', 'herdr'] as const).map((backend) => (
                <AmbientButton
                  key={backend}
                  type="button"
                  aria-pressed={newSessionBackend === backend}
                  onClick={() => {
                    setNewSessionBackend(backend);
                    setSelectedTarget((current) => ({ ...current, terminalBackend: backend }));
                  }}
                  style={{
                    minHeight: '42px',
                    borderRadius: '14px',
                    border: `1px solid ${newSessionBackend === backend ? mobileTheme.colors.accent : mobileTheme.colors.lightBorder}`,
                    backgroundColor: newSessionBackend === backend ? 'color-mix(in srgb, var(--zterm-settings-accent) 18%, transparent)' : 'var(--zterm-settings-field)',
                    color: mobileTheme.colors.lightText,
                    fontWeight: 800,
                    padding: '0 10px',
                  }}
                >
                  {backend === 'tmux' ? 'tmux' : 'Herdr'}
                </AmbientButton>
              ))}
            </div>
            <AmbientInput
              type="number"
              value={selectedTarget.bridgePort}
              onChange={(event) =>
                setSelectedTarget((current) => ({
                  ...current,
                  bridgePort: Number.parseInt(event.target.value, 10) || DEFAULT_BRIDGE_PORT,
                }))
              }
              disabled={targetInputLocked}
              style={{
                width: '136px',
                minHeight: '48px',
                borderRadius: '16px',
                border: `1px solid ${mobileTheme.colors.lightBorder}`,
                padding: '0 14px',
                fontSize: '15px',
              }}
            />
            <AmbientInput
              value={selectedTarget.authToken || ''}
              onChange={(event) => setSelectedTarget((current) => ({ ...current, authToken: event.target.value }))}
              placeholder="Bridge auth token"
              disabled={targetInputLocked}
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: '48px',
                borderRadius: '16px',
                border: `1px solid ${mobileTheme.colors.lightBorder}`,
                padding: '0 14px',
                fontSize: '15px',
              }}
            />
        </div>

        <div
          style={{
              borderRadius: '16px',
              padding: '12px 14px',
              backgroundColor: 'var(--zterm-settings-field)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: mobileTheme.colors.lightText, fontWeight: 700 }}>
                <span
                  style={{
                    width: '8px',
                    height: '8px',
                    borderRadius: '999px',
                    backgroundColor: statusTone,
                    flexShrink: 0,
                  }}
                />
                {discoveryState === 'idle' && '等待输入目标'}
                {discoveryState === 'loading' && '正在测试 bridge 连通并刷新 tmux...'}
                {discoveryState === 'done' && 'Bridge 已连通，tmux 列表已刷新'}
                {discoveryState === 'error' && 'Bridge 连接失败 / 刷新失败'}
              </div>
              <div style={{ fontSize: '11px', color: mobileTheme.colors.lightMuted, lineHeight: 1.5 }}>
                {selectedTarget.bridgeHost ? `Current target: ${formatTargetBadge(selectedTarget.bridgeHost)} · ${selectedTarget.bridgeHost}:${selectedTarget.bridgePort}` : 'Current target: 未填写'}
                {selectedTarget.authToken ? ' · Auth on' : ' · No auth'}
              </div>
              <div style={{ fontSize: '11px', color: mobileTheme.colors.lightMuted, lineHeight: 1.5 }}>
                {discoveryState === 'done' && `Last refreshed ${formatRefreshAge(lastRefreshedAt)} (${formatRefreshClock(lastRefreshedAt)})`}
                {discoveryState === 'idle' && errorMessage}
                {discoveryState === 'error' && errorMessage}
                {discoveryState === 'loading' && '连接完成前，不要把下面的 tmux 视为最新。'}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
              <AmbientButton
                onClick={() => void handleRefreshNow()}
                style={{
                  minWidth: '84px',
                  height: '38px',
                  border: '1px solid var(--zterm-settings-accent-border)',
                  borderRadius: '12px',
                  backgroundColor: 'var(--zterm-skeu-material)',
                  color: 'var(--zterm-settings-accent)',
                  fontWeight: 800,
                  boxShadow: mobileTheme.shadow.soft,
                }}
              >
                {discoveryState === 'done' ? 'Reconnect' : 'Connect'}
              </AmbientButton>
              {discoveryState === 'done' && (
                <AmbientButton
                  onClick={() => void handleRefreshNow()}
                  style={{
                    minWidth: '72px',
                    height: '38px',
                    border: 'none',
                    borderRadius: '12px',
                    backgroundColor: 'var(--zterm-settings-surface)',
                    color: mobileTheme.colors.lightText,
                    fontWeight: 700,
                    boxShadow: mobileTheme.shadow.soft,
                  }}
                >
                  Refresh
                </AmbientButton>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
            {serverViews.map(({ server, daemonHostId, bridgeLabel, daemonLabel, targetBadge }) => {
              const active = server.targetHost === selectedTarget.bridgeHost && server.targetPort === selectedTarget.bridgePort;
              return (
                <AmbientButton
                  key={server.id}
                  onClick={() =>
                    setSelectedTarget({
                      bridgeHost: server.targetHost,
                      bridgePort: server.targetPort,
                      daemonHostId: daemonHostId || '',
                      authToken: server.authToken || '',
                      relayHostId: daemonHostId || '',
                      relayDeviceId: server.relayDeviceId || '',
                    })
                  }
                  style={{
                    border: active
                      ? '1px solid var(--zterm-settings-accent-border)'
                      : '1px solid var(--zterm-skeu-edge-dark)',
                    borderRadius: '16px',
                    padding: '10px 12px',
                    backgroundColor: active ? 'var(--zterm-skeu-material-active)' : 'var(--zterm-settings-field)',
                    color: active ? 'var(--zterm-settings-accent)' : 'var(--zterm-settings-text)',
                    boxShadow: mobileTheme.shadow.soft,
                    textAlign: 'left',
                  }}
                >
                  <div style={{ fontWeight: 800 }}>{server.name}</div>
                  <div style={{ fontSize: '11px', opacity: 0.78 }}>{bridgeLabel}</div>
                  {daemonHostId ? (
                    <div style={{ fontSize: '10px', opacity: 0.72 }}>{daemonLabel}</div>
                  ) : null}
                  <div style={{ fontSize: '10px', opacity: 0.72 }}>{targetBadge} · {server.authToken ? 'Auth' : 'No auth'}</div>
                </AmbientButton>
              );
            })}
          </div>
        </div>

        {!relayDevicesAvailable && <RelayDevicePicker
          relayEnabled={relayEnabled}
          devices={relayDevices}
          selectedRelayHostId={selectedTarget.relayHostId || selectedTarget.daemonHostId || ''}
          selectedRelayDeviceId={selectedTarget.relayDeviceId || ''}
          onSelect={(device) => {
            const resolvedTarget = resolveRelayDeviceBridgeTarget(sortedServers, device);
            setSelectedTarget((current) => ({
              ...current,
              ...resolvedTarget,
            }));
            setAvailableSessions([]);
            setSelectedSessions([]);
            setDiscoveryState('loading');
            setErrorMessage('');
            setLastRefreshedAt(null);
          }}
          onClear={() =>
            setSelectedTarget((current) => ({
              ...current,
              daemonHostId: '',
              relayHostId: '',
              relayDeviceId: '',
            }))
          }
        />}

        {actionErrorMessage ? (
          <div
            role="alert"
            data-testid="session-picker-action-error"
            style={{
              padding: '10px 14px',
              borderRadius: '12px',
              backgroundColor: 'var(--zterm-settings-danger-soft)',
              color: mobileTheme.colors.danger,
              fontSize: '12px',
              lineHeight: 1.5,
            }}
          >
            {actionErrorMessage}
          </div>
        ) : null}

        <div
          style={{
            borderRadius: '22px',
            padding: '16px',
            backgroundColor: 'var(--zterm-settings-surface)',
            boxShadow: mobileTheme.shadow.soft,
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          }}
        >
          <SectionTitle
            title="Sessions"
            subtitle={
              showOpenTabState
                ? '按 daemon session 顺序合并本地 open tabs。已打开的可进入/关闭，未打开的可勾选或直接打开。'
                : '有明确勾选框；先点 Connect，再勾选并批量打开。这里不再自动刷新。'
            }
          />

          <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted }}>
            {!selectedTarget.bridgeHost && '先输入 Tailscale IP 或选择一个服务器'}
            {selectedTarget.bridgeHost && discoveryState === 'loading' && '正在拉取 tmux session...'}
            {selectedTarget.bridgeHost && discoveryState === 'error' && errorMessage}
            {selectedTarget.bridgeHost && discoveryState === 'done' && availableSessions.length === 0 && '当前服务器还没有 tmux session'}
          </div>

          {unifiedSessionRows.map((row) => {
            const { sessionName } = row;
            const selected = selectedSessions.includes(sessionName);
            const active = row.openTab?.id === activeTabId;
            const rowView = TMUX_PICKER_ROW_PROJECTION_CHIPS.run(undefined, {
              remotePresent: row.remotePresent,
              hasOpenTab: Boolean(row.openTab),
              isActiveTab: active,
            });
            const { missingRemote, openStatus } = rowView;
            return (
              <div
                key={row.key}
                data-testid="tmux-session-row"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  opacity: missingRemote ? 0.42 : 1,
                  pointerEvents: missingRemote ? 'none' : 'auto',
                }}
              >
                {rowView.showCheckbox ? (
                  <AmbientButton
                    onClick={() => toggleSession(sessionName)}
                    aria-label={`Select ${sessionName}`}
                    style={{
                      width: '38px',
                      height: '38px',
                      borderRadius: '12px',
                      border: selected ? `2px solid ${mobileTheme.colors.accent}` : `1px solid ${mobileTheme.colors.lightBorder}`,
                      backgroundColor: selected ? 'color-mix(in srgb, var(--zterm-settings-accent) 18%, transparent)' : 'var(--zterm-settings-field)',
                      color: selected ? mobileTheme.colors.accent : mobileTheme.colors.lightMuted,
                      fontWeight: 900,
                      flexShrink: 0,
                    }}
                  >
                    {selected ? '✓' : ''}
                  </AmbientButton>
                ) : null}
                <AmbientButton
                  onClick={() => {
                    if (rowView.clickMode === 'switch-and-close-open-tab' && row.openTab) {
                      onSwitchOpenTab?.(row.openTab.id);
                      onClose();
                      return;
                    }
                    if (rowView.clickMode === 'toggle-remote-selection') {
                      toggleSession(sessionName);
                    }
                  }}
                  style={{
                    flex: 1,
                    border: 'none',
                    borderRadius: '18px',
                    padding: '12px 14px',
                    backgroundColor: missingRemote
                      ? 'var(--zterm-settings-field)'
                      : row.openTab
                        ? 'var(--zterm-settings-accent-soft)'
                        : selected
                          ? 'var(--zterm-settings-accent-soft)'
                          : 'var(--zterm-settings-field)',
                    color: mobileTheme.colors.lightText,
                    textAlign: 'left',
                    fontWeight: 800,
                  }}
                >
                  <div data-testid="tmux-session-name">{row.displayName}</div>
                    <div style={{ fontSize: '11px', color: mobileTheme.colors.lightMuted, marginTop: '4px' }}>
                      {openStatus}
                      {row.displayName !== sessionName ? ` · ${sessionName}` : ''}
                    </div>
                  </AmbientButton>
                {rowView.primaryAction === 'enter-open-tab' && row.openTab ? (
                  <AmbientButton
                    onClick={() => {
                      onSwitchOpenTab?.(row.openTab!.id);
                      onClose();
                    }}
                    style={{
                      minWidth: '56px',
                      height: '44px',
                      border: 'none',
                      borderRadius: '14px',
                      backgroundColor: 'var(--zterm-skeu-material)',
                      color: 'var(--zterm-settings-accent)',
                      fontWeight: 800,
                    }}
                  >
                    Enter
                  </AmbientButton>
                ) : rowView.primaryAction === 'open-remote-session' ? (
                  <AmbientButton
                    onClick={() => onOpenTmuxSession(selectedTarget, sessionName)}
                    style={{
                      minWidth: '56px',
                      height: '44px',
                      border: 'none',
                      borderRadius: '14px',
                      backgroundColor: 'var(--zterm-skeu-material)',
                      color: 'var(--zterm-settings-accent)',
                      fontWeight: 800,
                    }}
                  >
                    Open
                  </AmbientButton>
                ) : null}
                {missingRemote ? null : (
                <AmbientButton
                  type="button"
                  aria-label={row.openTab ? `重命名标签页 ${row.displayName}` : `重命名 session ${sessionName}`}
                  onClick={() => {
                    if (row.openTab) {
                      handleRenameOpenTab(row.openTab.id, row.displayName);
                      return;
                    }
                    void handleRenameSession(sessionName);
                  }}
                  disabled={row.openTab ? !onRenameOpenTab : busyAction !== null}
                  style={{
                    width: '44px',
                    height: '44px',
                    border: 'none',
                    borderRadius: '14px',
                    backgroundColor: 'var(--zterm-settings-field)',
                    color: 'var(--zterm-settings-text)',
                  }}
                >
                    ✎
                  </AmbientButton>
                )}
                {missingRemote ? null : (
                <AmbientButton
                  aria-label={row.openTab ? undefined : `关闭 session ${sessionName}`}
                  onClick={() => {
                    if (row.openTab) {
                      onCloseOpenTab?.(row.openTab.id, 'quick-tab-picker-close-button');
                      return;
                    }
                    void handleKillSession(sessionName);
                  }}
                  disabled={row.openTab ? !onCloseOpenTab : busyAction !== null}
                  style={{
                    minWidth: row.openTab ? '58px' : '44px',
                    height: '44px',
                    border: 'none',
                    borderRadius: '14px',
                    backgroundColor: 'var(--zterm-settings-danger-soft)',
                    color: mobileTheme.colors.danger,
                  }}
                >
                    {row.openTab ? 'Close' : '×'}
                  </AmbientButton>
                )}
              </div>
            );
          })}

          {(selectedCount > 0 || isEditGroupMode) && (
            <AmbientButton
              onClick={() => {
                if (isEditGroupMode) {
                  onSaveGroupSelection?.(selectedTarget, selectedSessions);
                  return;
                }
                onOpenMultipleTmuxSessions(selectedTarget, actionableSelectedSessions);
              }}
              style={{
                minHeight: '48px',
                border: '1px solid var(--zterm-settings-accent-border)',
                borderRadius: '16px',
                backgroundColor: 'var(--zterm-skeu-material)',
                color: 'var(--zterm-settings-accent)',
                fontWeight: 800,
              }}
            >
              {isEditGroupMode
                ? selectedCount > 0
                  ? `Save ${selectedCount} selected sessions`
                  : 'Clear remembered group'
                : `Open ${selectedCount} selected sessions as tabs`}
            </AmbientButton>
          )}

          <div style={{ display: 'flex', gap: '10px' }}>
            <AmbientInput
              value={newSessionName}
              onChange={(event) => setNewSessionName(event.target.value)}
              placeholder="new-session"
              style={{
                flex: 1,
                minWidth: 0,
                borderRadius: '16px',
                border: `1px solid ${mobileTheme.colors.lightBorder}`,
                padding: '12px 14px',
                fontSize: '14px',
              }}
            />
            <AmbientButton
              onClick={() => setBackendChoiceOpen(true)}
              disabled={busyAction !== null}
              style={{
                minWidth: '88px',
                border: '1px solid var(--zterm-settings-accent-border)',
                borderRadius: '16px',
                backgroundColor: 'var(--zterm-skeu-material)',
                color: 'var(--zterm-settings-accent)',
                fontWeight: 800,
              }}
            >
              Create
            </AmbientButton>
          </div>
        </div>

        {mode !== 'new-connection' && (
          <div
            style={{
              borderRadius: '22px',
              padding: '16px',
              backgroundColor: 'var(--zterm-settings-surface)',
              boxShadow: mobileTheme.shadow.soft,
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <SectionTitle title="Clean Session" subtitle="不选历史和现有 tmux session，就走干净的新连接/新 tab。" />
            <AmbientButton
              onClick={() => onSelectCleanSession(selectedTarget)}
              style={{
                border: 'none',
                borderRadius: '18px',
                padding: '14px',
                backgroundColor: 'var(--zterm-skeu-material)',
                color: 'var(--zterm-settings-text)',
                fontWeight: 800,
                textAlign: 'left',
              }}
            >
              {mode === 'quick-tab' ? 'Create blank tab target' : isEditGroupMode ? 'Use full connection form' : 'Open full connection form'}
            </AmbientButton>
            {isLikelyTailscaleHost(selectedTarget.bridgeHost) && (
              <div style={{ fontSize: '11px', color: mobileTheme.colors.lightMuted }}>
                当前目标是 Tailscale，会优先记忆这个 IP。
              </div>
            )}
          </div>
        )}
      </div>
      {backendChoiceOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="选择新 session backend"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 30,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            backgroundColor: 'var(--zterm-sheet-overlay)',
          }}
        >
          <div style={{ width: 'min(420px, 100%)', borderRadius: '24px', padding: '20px', backgroundColor: 'var(--zterm-settings-surface)', boxShadow: mobileTheme.shadow.soft }}>
            <SectionTitle title="选择新 session backend" subtitle="只创建单一 terminal surface；Herdr 不映射 pane、tab 或 workspace。" />
            <div style={{ display: 'grid', gap: '10px', marginTop: '16px' }}>
              {(['tmux', 'herdr'] as const).map((backend) => (
                <AmbientButton
                  key={backend}
                  type="button"
                  onClick={() => {
                    setNewSessionBackend(backend);
                    setBackendChoiceOpen(false);
                    void handleCreateSession(backend);
                  }}
                  style={{ border: backend === 'herdr' ? '1px solid var(--zterm-skeu-edge-dark)' : '1px solid var(--zterm-settings-accent-border)', borderRadius: '16px', padding: '14px', backgroundColor: backend === 'herdr' ? 'var(--zterm-settings-field)' : 'var(--zterm-skeu-material)', color: backend === 'herdr' ? 'var(--zterm-settings-text)' : 'var(--zterm-settings-accent)', fontWeight: 800, textAlign: 'left' }}
                >
                  {backend === 'tmux' ? 'tmux — existing tmux backend' : 'Herdr — official single-session backend'}
                </AmbientButton>
              ))}
              <AmbientButton type="button" onClick={() => setBackendChoiceOpen(false)} style={{ border: '1px solid var(--zterm-settings-border)', borderRadius: '16px', padding: '12px', backgroundColor: 'var(--zterm-settings-field)', color: 'var(--zterm-settings-text)' }}>取消</AmbientButton>
            </div>
          </div>
        </div>
      )}
      <RenameDialog
        open={renameTarget !== null}
        title={renameTarget?.kind === 'remote' ? '重命名 session' : '重命名标签页'}
        inputLabel={renameTarget?.kind === 'remote' ? '新的 session 名称' : '新的标签页名称'}
        initialValue={renameTarget?.kind === 'remote' ? renameTarget.sessionName : renameTarget?.currentName || ''}
        errorMessage={renameErrorMessage || null}
        onCancel={() => {
          setRenameTarget(null);
          setRenameErrorMessage('');
        }}
        onSubmit={submitRename}
      />
      <ZtermDialog
        open={killConfirmSession !== null}
        tone="warning"
        title="关闭 tmux session"
        message={killConfirmSession ? `确定关闭 ${killConfirmSession}？` : ''}
        showCancel
        busy={killBusy}
        confirmLabel="关闭"
        cancelLabel="取消"
        onCancel={() => setKillConfirmSession(null)}
        onConfirm={() => {
          void handleConfirmKillSession();
        }}
      />
    </div>
  );
}
