import { useEffect, useMemo, useState } from 'react';
import {
  FILE_HUB_SHARE_DIR_NAME,
  FILE_HUB_T2S_PHYSICAL_ROOT,
  createDefaultAccountFileHubConfig,
  mergeFileHubStorageDeviceOptions,
  resolveFileHubShareDir,
  type AccountFileHubConfig,
  type FileHubStorageDeviceOption,
  type FileHubStorageKind,
} from '@zterm/shared';
import { loadAccountFileHubConfig, readLocalFileHubConfig, saveAccountFileHubConfig } from '../../lib/file-hub-config-client';
import { readTraversalRelayAccountState } from '../../lib/traversal-relay-client';
import type { Host, TraversalRelayDeviceSnapshot } from '../../lib/types';
import { AmbientButton, AmbientInput, AmbientSelect } from '../ambient';
import { SettingsSectionTitle, settingsInputStyle, settingsSectionStyle } from './SettingsSection';

export interface FileHubSettingsSectionProps {
  savedConnections?: readonly Host[];
  relayDevices?: readonly TraversalRelayDeviceSnapshot[];
  mutedColor: string;
  defaultExpanded?: boolean;
}

function formatKindLabel(kind: FileHubStorageKind): string {
return (kind === 'nas') ? ('NAS') : (kind === 'server') ? ('服务器') : ('自定义');
}

export function FileHubSettingsSection({
  savedConnections = [],
  relayDevices = [],
  mutedColor,
  defaultExpanded = false,
}: FileHubSettingsSectionProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [hubConfig, setHubConfig] = useState<AccountFileHubConfig>(() => readLocalFileHubConfig());
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>(() => readLocalFileHubConfig().defaultStorageDeviceId ?? '');
  const [rootDraft, setRootDraft] = useState<string>(() => readLocalFileHubConfig().defaultStorageRoot ?? FILE_HUB_T2S_PHYSICAL_ROOT);
  const [shareDirDraft, setShareDirDraft] = useState<string>(() => readLocalFileHubConfig().shareDirName || FILE_HUB_SHARE_DIR_NAME);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [registerHostId, setRegisterHostId] = useState('');
  const [registerKind, setRegisterKind] = useState<FileHubStorageKind>('nas');
  const [registerRoot, setRegisterRoot] = useState(FILE_HUB_T2S_PHYSICAL_ROOT);
  const [registerShareDir, setRegisterShareDir] = useState(FILE_HUB_SHARE_DIR_NAME);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const directoryDevices = useMemo(() => {
const accountDevices = readTraversalRelayAccountState()?.directory?.devices ?? [];
return (accountDevices.length > 0) ? (accountDevices) : (relayDevices.map((d) => ({
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      platform: d.platform,
      appVersion: d.appVersion,
      client: d.client,
      daemon: d.daemon
        ? {
            ...d.daemon,
            endpoints: d.daemon.endpoints ?? [],
            sessions: d.daemon.sessions ?? [],
            apps: d.daemon.apps ?? [],
            presence: {
              connected: d.daemon.connected,
              lastSeenAt: d.daemon.lastSeenAt,
            },
            lastPublishedAt: d.daemon.lastSeenAt,
          }
        : null,
    })));
}, [relayDevices]);

  const storageDevices = useMemo(() => {
    const merged = mergeFileHubStorageDeviceOptions(directoryDevices, hubConfig);
    const byId = new Map<string, FileHubStorageDeviceOption>(merged.map((d) => [d.deviceId, d]));
    for (const host of savedConnections) if ((host.isStorageDevice && host.storageProfile)) {
        const deviceId = host.relayDeviceId ?? host.id;
                if ((!byId.has(deviceId))) byId.set(deviceId, {
            deviceId,
            daemonHostId: host.id,
            displayName: host.storageProfile.label ?? host.name,
            storageKind: host.storageProfile.storageKind,
            defaultRootPath: host.storageProfile.defaultRootPath,
            shareDirName: host.storageProfile.shareDirName || FILE_HUB_SHARE_DIR_NAME,
            ...(host.storageProfile.localMountPath ? { localMountPath: host.storageProfile.localMountPath } : {}),
            source: 'daemon-registered',
          });
      }
    return [...byId.values()];
  }, [directoryDevices, hubConfig, savedConnections]);

  const registerableHosts = useMemo(() => {
    const registeredIds = new Set(storageDevices.map((d) => d.deviceId));
    return savedConnections.filter((h) => !registeredIds.has(h.relayDeviceId ?? h.id) && !registeredIds.has(h.id));
  }, [savedConnections, storageDevices]);

  useEffect(() => {
    let cancelled = false;
    void loadAccountFileHubConfig().then((loaded) => {
if ((cancelled)) return undefined;
setHubConfig(loaded);
if ((loaded.defaultStorageDeviceId)) setSelectedDeviceId(loaded.defaultStorageDeviceId);
if ((loaded.defaultStorageRoot)) setRootDraft(loaded.defaultStorageRoot);
if ((loaded.shareDirName)) setShareDirDraft(loaded.shareDirName);
return undefined;
});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
        if ((storageDevices.length === 1 && !selectedDeviceId)) {
      const only = storageDevices[0]!;
      setSelectedDeviceId(only.deviceId);
      setRootDraft(only.defaultRootPath);
      setShareDirDraft(only.shareDirName || FILE_HUB_SHARE_DIR_NAME);
    }
    else if ((!selectedDeviceId && hubConfig.defaultStorageDeviceId)) setSelectedDeviceId(hubConfig.defaultStorageDeviceId);
  }, [storageDevices, selectedDeviceId, hubConfig.defaultStorageDeviceId]);

  const activeStorage = storageDevices.find((d) => d.deviceId === selectedDeviceId) ?? storageDevices[0] ?? null;

  const handleSaveDefault = async () => {
    const targetDeviceId = (selectedDeviceId || activeStorage?.deviceId || '').trim();
    const rootPath = (rootDraft.trim() || activeStorage?.defaultRootPath || FILE_HUB_T2S_PHYSICAL_ROOT).replace(/\/+$/, '');
    const shareDirName = shareDirDraft.trim().replace(/^\/+|\/+$/g, '') || FILE_HUB_SHARE_DIR_NAME;
    setSaving(true);
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      const nextDevices = storageDevices.map((d) =>
        d.deviceId === targetDeviceId
          ? { ...d, defaultRootPath: rootPath, shareDirName }
          : d,
      );
      const base = hubConfig ?? createDefaultAccountFileHubConfig();
      const result = await saveAccountFileHubConfig({
        ...base,
        defaultStorageDeviceId: targetDeviceId || base.defaultStorageDeviceId,
        defaultStorageRoot: rootPath,
        shareDirName,
        registeredStorageDevices: nextDevices,
      });
      setHubConfig(result.config);
      setStatusMessage(
        `已保存默认共享路径：${resolveFileHubShareDir(rootPath, shareDirName)}${result.syncedToRelay ? '（已同步到账号）' : '（已保存本机）'}`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRegisterHostAsStorage = async () => {
const host = registerableHosts.find((h) => h.id === registerHostId) ?? registerableHosts[0];
if ((!host)) {
setErrorMessage('没有可新增标注的主机');
return;
}
return (async () => {
const deviceId = (host.relayDeviceId ?? host.id).trim();
const rootPath = registerRoot.trim().replace(/\/+$/, '') || FILE_HUB_T2S_PHYSICAL_ROOT;
const shareDirName = registerShareDir.trim().replace(/^\/+|\/+$/g, '') || FILE_HUB_SHARE_DIR_NAME;
setSaving(true);
setStatusMessage(null);
setErrorMessage(null);
try {
      const entry: FileHubStorageDeviceOption = {
        deviceId,
        daemonHostId: host.daemonHostId ?? host.id,
        displayName: host.name,
        storageKind: registerKind,
        defaultRootPath: rootPath,
        shareDirName,
        source: 'account-configured',
      };
      const mergedList = [...hubConfig.registeredStorageDevices.filter((d) => d.deviceId !== deviceId), entry];
      const result = await saveAccountFileHubConfig({
        ...hubConfig,
        defaultStorageDeviceId: deviceId,
        defaultStorageRoot: rootPath,
        shareDirName,
        registeredStorageDevices: mergedList,
      });
      setHubConfig(result.config);
      setSelectedDeviceId(deviceId);
      setRootDraft(rootPath);
      setShareDirDraft(shareDirName);
      setRegisterOpen(false);
      setStatusMessage(`已将 ${host.name} 标注为存储设备并设为默认：${resolveFileHubShareDir(rootPath, shareDirName)}`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
})();
};

  const fileHubSummary = activeStorage
    ? `默认存储 · ${activeStorage.displayName}`
    : '未配置存储设备 · 点击展开设置';

  return (
    <div style={settingsSectionStyle()} data-testid="file-hub-settings-section">
      <AmbientButton
        variant="settings-disclosure"
        type="button"
        data-testid="settings-file-hub-expand"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
        style={{
          border: '1px solid var(--zterm-settings-border)',
        }}
      >
        <div style={{ minWidth: 0, flex: '1 1 160px' }}>
          <div style={{ fontSize: '15px', fontWeight: 600 }}>默认存储设备与共享目录</div>
          <div
            data-testid="settings-file-hub-summary"
            style={{ marginTop: '5px', fontSize: '12px', color: 'var(--zterm-settings-muted)', lineHeight: 1.45 }}
          >
            {fileHubSummary}
          </div>
        </div>
        <span style={{ flex: '0 0 auto', fontSize: '12px', fontWeight: 600, color: 'var(--zterm-settings-accent)' }}>
          {expanded ? '收起' : '展开'}
        </span>
      </AmbientButton>

      {expanded ? (
        <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <SettingsSectionTitle>存储设备与目录配置</SettingsSectionTitle>
        {registerableHosts.length > 0 ? (
          <AmbientButton
            type="button"
            data-testid="settings-file-hub-register-toggle"
            onClick={() => {
              setRegisterOpen((prev) => !prev);
                            if ((!registerHostId && registerableHosts[0])) setRegisterHostId(registerableHosts[0].id);
            }}
          >
            {registerOpen ? '收起标注' : '+ 标注存储设备'}
          </AmbientButton>
        ) : null}
      </div>

      <div style={{ fontSize: '12px', color: mutedColor }}>
        仅列出已标注为存储类的设备；只有一个存储设备时自动作为默认，上传文件统一落盘在共享子目录下。
      </div>

      {storageDevices.length === 0 ? (
        <div
          data-testid="settings-file-hub-empty"
          style={{
            padding: '10px 12px',
            borderRadius: '8px',
            border: '1px solid var(--zterm-settings-border, #d5dde6)',
            fontSize: '13px',
            color: mutedColor,
          }}
        >
          暂未发现已标注的存储设备。请先在 NAS（如 T2S）标注存储角色，或点击右上角“+ 标注存储设备”。
        </div>
      ) : storageDevices.length === 1 ? (
        <div
          data-testid="settings-file-hub-single-default"
          style={{
            padding: '10px 12px',
            borderRadius: '8px',
            border: '1px solid var(--zterm-settings-border, #d5dde6)',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span>
            [存储 · {formatKindLabel(storageDevices[0]!.storageKind)}] {storageDevices[0]!.displayName}
          </span>
          <span style={{ fontSize: '12px', color: mutedColor }}>已自动设为默认</span>
        </div>
      ) : (
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px' }}>
          默认存储设备
          <AmbientSelect
            data-testid="settings-file-hub-storage-select"
            value={activeStorage?.deviceId ?? ''}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedDeviceId(id);
              const matched = storageDevices.find((d) => d.deviceId === id);
                            if ((matched)) {
                setRootDraft(matched.defaultRootPath);
                setShareDirDraft(matched.shareDirName || FILE_HUB_SHARE_DIR_NAME);
              }
            }}
            style={settingsInputStyle()}
          >
            {storageDevices.map((dev) => (
              <option key={dev.deviceId} value={dev.deviceId}>
                [{formatKindLabel(dev.storageKind)}] {dev.displayName} ({resolveFileHubShareDir(dev.defaultRootPath, dev.shareDirName)})
              </option>
            ))}
          </AmbientSelect>
        </label>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '8px' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px' }}>
          默认存储根路径
          <AmbientInput
            type="text"
            data-testid="settings-file-hub-root-input"
            value={rootDraft}
            onChange={(e) => setRootDraft(e.target.value)}
            placeholder={FILE_HUB_T2S_PHYSICAL_ROOT}
            style={settingsInputStyle()}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '13px' }}>
          共享目录名
          <AmbientInput
            type="text"
            data-testid="settings-file-hub-share-input"
            value={shareDirDraft}
            onChange={(e) => setShareDirDraft(e.target.value)}
            placeholder={FILE_HUB_SHARE_DIR_NAME}
            style={settingsInputStyle()}
          />
        </label>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: '12px', color: mutedColor }}>
          最终目录：{resolveFileHubShareDir(rootDraft || FILE_HUB_T2S_PHYSICAL_ROOT, shareDirDraft)}/
        </span>
        <AmbientButton
          type="button"
          data-testid="settings-file-hub-save"
          disabled={saving}
          onClick={() => void handleSaveDefault()}
        >
          {saving ? '保存中...' : '保存默认配置'}
        </AmbientButton>
      </div>

      {registerOpen && registerableHosts.length > 0 ? (
        <div
          data-testid="settings-file-hub-register-panel"
          style={{
            marginTop: '6px',
            padding: '10px',
            borderRadius: '8px',
            border: '1px solid var(--zterm-settings-border, #d5dde6)',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}
        >
          <div style={{ fontSize: '13px', fontWeight: 600 }}>标注其他设备为存储节点</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <AmbientSelect
              value={registerHostId || registerableHosts[0]?.id || ''}
              onChange={(e) => setRegisterHostId(e.target.value)}
              style={settingsInputStyle()}
            >
              {registerableHosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name} ({h.bridgeHost})
                </option>
              ))}
            </AmbientSelect>
            <AmbientSelect
              value={registerKind}
              onChange={(e) => setRegisterKind(e.target.value as FileHubStorageKind)}
              style={settingsInputStyle()}
            >
              <option value="nas">NAS 存储 (MAAS/NAS)</option>
              <option value="server">服务器存储</option>
              <option value="custom">自定义存储</option>
            </AmbientSelect>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '8px' }}>
            <AmbientInput
              type="text"
              value={registerRoot}
              onChange={(e) => setRegisterRoot(e.target.value)}
              placeholder={FILE_HUB_T2S_PHYSICAL_ROOT}
              style={settingsInputStyle()}
            />
            <AmbientInput
              type="text"
              value={registerShareDir}
              onChange={(e) => setRegisterShareDir(e.target.value)}
              placeholder={FILE_HUB_SHARE_DIR_NAME}
              style={settingsInputStyle()}
            />
          </div>
          <AmbientButton
            type="button"
            data-testid="settings-file-hub-register-submit"
            disabled={saving}
            onClick={() => void handleRegisterHostAsStorage()}
          >
            确认为存储设备并设为默认
          </AmbientButton>
        </div>
      ) : null}

      {statusMessage ? (
        <div style={{ fontSize: '12px', color: 'var(--zterm-settings-success)' }}>{statusMessage}</div>
      ) : null}
      {errorMessage ? (
        <div style={{ fontSize: '12px', color: 'var(--zterm-settings-danger)' }}>{errorMessage}</div>
      ) : null}
        </>
      ) : null}
    </div>
  );
}
