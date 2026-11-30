import { useState, type ReactElement } from 'react';
import type { ShellViewportProfile } from './viewport-profile';
import type { ShellThemeMode } from './workspace-operator';

export type ConfigSectionId =
  | 'connection'
  | 'terminal'
  | 'stream'
  | 'monitor'
  | 'system';

export interface ShellConfigDraft {
  readonly relayAccount: string;
  readonly routePreference: 'auto' | 'lan-first' | 'relay-first';
  readonly terminalWidthMode: 'adaptive-phone' | 'mirror-fixed';
  readonly terminalFontSize: number;
  readonly terminalSkin: 'classic-dark' | 'pencil-light' | 'cobalt2';
  readonly streamDefaultQuality: 'smooth' | 'balanced' | 'quality';
  readonly streamScrollNatural: boolean;
  readonly monitorRccEndpoint: string;
  readonly monitorRouterUrl: string;
  readonly monitorVpsEndpoint: string;
  readonly monitorAlertBadge: boolean;
  readonly orientationLock: boolean;
  readonly runtimeDebugUpload: boolean;
}

const DEFAULT_CONFIG: ShellConfigDraft = {
  relayAccount: '未登录 Relay（请在下方登录或添加服务器）',
  routePreference: 'auto',
  terminalWidthMode: 'adaptive-phone',
  terminalFontSize: 13,
  terminalSkin: 'classic-dark',
  streamDefaultQuality: 'smooth',
  streamScrollNatural: true,
  monitorRccEndpoint: 'rcc://homelab-hub/health',
  monitorRouterUrl: 'router://openwrt-gateway/webui',
  monitorVpsEndpoint: 'vps://lax-edge-relay/metrics',
  monitorAlertBadge: true,
  orientationLock: true,
  runtimeDebugUpload: false,
};

const SECTIONS: readonly { id: ConfigSectionId; label: string; hint: string }[] = [
  { id: 'connection', label: '连接与升级', hint: 'Relay 账号、服务器与 OTA' },
  { id: 'terminal', label: '终端 TUI', hint: '列宽、字号与皮肤' },
  { id: 'stream', label: '远程串流', hint: '画质与手势方向' },
  { id: 'monitor', label: '监控探针', hint: 'RCC / 路由器 / VPS' },
  { id: 'system', label: '外观与诊断', hint: '主题、方向锁与日志' },
];

export interface LiveTerminalConfigBinding {
  readonly widthMode: 'adaptive-phone' | 'mirror-fixed';
  readonly onWidthModeChange: (mode: 'adaptive-phone' | 'mirror-fixed') => void;
  readonly fontSize?: string;
  readonly fontSizeOptions?: readonly { readonly id: string; readonly label: string; readonly pixels: number }[];
  readonly onFontSizeChange?: (size: string) => void;
  readonly themeId?: string;
  readonly themeOptions?: readonly { readonly id: string; readonly label: string }[];
  readonly onThemeIdChange?: (themeId: string) => void;
  readonly shellSkin?: string;
  readonly shellSkinOptions?: readonly { readonly id: string; readonly label: string }[];
  readonly onShellSkinChange?: (skin: string) => void;
  readonly orientationLock?: boolean;
  readonly onOrientationLockChange?: (locked: boolean) => void;
  readonly onExportConfig?: () => void;
  readonly onImportConfig?: () => void;
  readonly configTransferBusy?: boolean;
  readonly appUpdateStatus?: string;
  readonly appUpdateDetail?: string;
  readonly appUpdateError?: string | null;
  readonly onCheckAppUpdate?: () => void;
  readonly appUpdateRollbackLabel?: string | null;
  readonly appUpdateRollingBack?: boolean;
  readonly onRollbackAppUpdate?: () => void;
  readonly appUpdateAutoCheck?: boolean;
  readonly onAppUpdateAutoCheckChange?: (enabled: boolean) => void;
  readonly transportMode?: 'auto' | 'websocket' | 'webrtc';
  readonly onTransportModeChange?: (mode: 'auto' | 'websocket' | 'webrtc') => void;
  readonly traversalPathPriority?: readonly ('lan' | 'tailscale' | 'ipv6' | 'ipv4' | 'rtc-direct' | 'rtc-relay')[];
  readonly onTraversalPathPriorityChange?: (
    priority: ('lan' | 'tailscale' | 'ipv6' | 'ipv4' | 'rtc-direct' | 'rtc-relay')[],
  ) => void;
  readonly monitorRccEndpoint?: string;
  readonly monitorRouterUrl?: string;
  readonly monitorVpsEndpoint?: string;
  readonly monitorAlertBadge?: boolean;
  readonly onMonitorConfigChange?: (patch: {
    rccHealthUrl?: string;
    routerWebUiUrl?: string;
    vpsMetricsUrl?: string;
    enableCrossModuleAlertBadge?: boolean;
  }) => void;
}

export interface ShellConfigSheetProps {
  readonly viewportProfile: ShellViewportProfile;
  readonly themeMode: ShellThemeMode;
  readonly onThemeChange: (mode: ShellThemeMode) => void;
  readonly onClose: () => void;
  readonly onExitModularShell?: () => void;
  readonly renderConnectionSection?: () => ReactElement;
  readonly liveTerminalConfig?: LiveTerminalConfigBinding;
}

export function ShellConfigSheet({
  viewportProfile,
  themeMode,
  onThemeChange,
  onClose,
  onExitModularShell,
  renderConnectionSection,
  liveTerminalConfig,
}: ShellConfigSheetProps) {
  const [activeSection, setActiveSection] = useState<ConfigSectionId>('connection');
  const [config, setConfig] = useState<ShellConfigDraft>(DEFAULT_CONFIG);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const isTablet = viewportProfile.formFactor === 'tablet';

  const update = <K extends keyof ShellConfigDraft>(key: K, value: ShellConfigDraft[K]) => {
    setConfig((prev) => ({ ...prev, [key]: value }));
    setSavedNotice('已实时生效');
  };

  const effectiveWidthMode = liveTerminalConfig?.widthMode ?? config.terminalWidthMode;

  return (
    <div
      className="zshell-config-sheet"
      data-testid="shell-config-sheet"
      data-layout={isTablet ? 'tablet' : 'phone'}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="zshell-overlay-header">
        <div>
          <div className="zshell-overlay-title">统一配置中心</div>
          <div className="zshell-overlay-sub">
            {savedNotice ?? '用完即走 · 点空白处或 Esc 立即返回主舞台'}
          </div>
        </div>
        <button
          type="button"
          className="zshell-btn"
          data-testid="shell-config-close-btn"
          style={{ minHeight: '30px', padding: '2px 12px' }}
          onClick={onClose}
        >
          完成
        </button>
      </div>

      <div className="zshell-config-body">
        <nav className="zshell-config-nav" aria-label="配置分类">
          {SECTIONS.map((sec) => (
            <button
              key={sec.id}
              type="button"
              className="zshell-btn zshell-config-nav-btn"
              data-testid={`config-tab-${sec.id}`}
              data-active={activeSection === sec.id ? 'true' : 'false'}
              onClick={() => setActiveSection(sec.id)}
            >
              <span>{sec.label}</span>
              {isTablet ? <span className="zshell-overlay-sub">{sec.hint}</span> : null}
            </button>
          ))}
        </nav>

        <div className="zshell-config-content">
          {activeSection === 'connection' ? (
            renderConnectionSection ? (
              <>
                {liveTerminalConfig?.onTransportModeChange ? (
                  <div className="zshell-config-card" data-testid="config-route-card">
                    <div className="zshell-section-label">传输与选路策略</div>
                    <div className="zshell-chip-grid" style={{ marginBottom: 8 }}>
                      {(
                        [
                          { id: 'auto', label: '自动选路' },
                          { id: 'websocket', label: 'WebSocket' },
                          { id: 'webrtc', label: 'WebRTC' },
                        ] as const
                      ).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="zshell-btn"
                          data-testid={`config-transport-${item.id}`}
                          data-active={
                            (liveTerminalConfig.transportMode ?? 'auto') === item.id ? 'true' : 'false'
                          }
                          onClick={() => liveTerminalConfig.onTransportModeChange?.(item.id)}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    {liveTerminalConfig.onTraversalPathPriorityChange ? (
                      <>
                        <div className="zshell-section-label">选路优先级</div>
                        <div className="zshell-chip-grid">
                          {(
                            [
                              {
                                id: 'lan',
                                label: 'LAN 优先 (默认)',
                                order: ['lan', 'tailscale', 'ipv6', 'ipv4', 'rtc-direct', 'rtc-relay'],
                              },
                              {
                                id: 'tailscale',
                                label: 'Tailscale 优先',
                                order: ['tailscale', 'lan', 'ipv6', 'ipv4', 'rtc-direct', 'rtc-relay'],
                              },
                              {
                                id: 'rtc-direct',
                                label: 'RTC 直连优先',
                                order: ['rtc-direct', 'lan', 'tailscale', 'ipv6', 'ipv4', 'rtc-relay'],
                              },
                              {
                                id: 'rtc-relay',
                                label: 'Relay 中继优先',
                                order: ['rtc-relay', 'rtc-direct', 'tailscale', 'lan', 'ipv6', 'ipv4'],
                              },
                            ] as const
                          ).map((preset) => {
                            const currentFirst = liveTerminalConfig.traversalPathPriority?.[0] ?? 'lan';
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                className="zshell-btn"
                                data-testid={`config-route-preset-${preset.id}`}
                                data-active={currentFirst === preset.id ? 'true' : 'false'}
                                onClick={() =>
                                  liveTerminalConfig.onTraversalPathPriorityChange?.([...preset.order])
                                }
                              >
                                {preset.label}
                              </button>
                            );
                          })}
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : null}
                <div data-testid="live-connection-config-slot">{renderConnectionSection()}</div>
              </>
            ) : (
              <>
                <div className="zshell-config-card">
                  <div className="zshell-section-label">Relay 账号与目录</div>
                  <div className="zshell-config-row">
                    <span>{config.relayAccount}</span>
                  </div>
                </div>
                <div className="zshell-config-card">
                  <div className="zshell-section-label">首选传输路由</div>
                  <div className="zshell-chip-grid">
                    {(
                      [
                        { id: 'auto', label: '自动择优 (LAN/UDP/Relay)' },
                        { id: 'lan-first', label: '局域网直连优先' },
                        { id: 'relay-first', label: 'Relay 中继优先' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className="zshell-btn"
                        data-active={config.routePreference === opt.id ? 'true' : 'false'}
                        onClick={() => update('routePreference', opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )
          ) : null}

          {activeSection === 'terminal' ? (
            <>
              <div className="zshell-config-card">
                <div className="zshell-section-label">终端列宽模式（同步 v1 设置）</div>
                <div className="zshell-chip-grid">
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={effectiveWidthMode === 'adaptive-phone' ? 'true' : 'false'}
                    onClick={() => {
                      update('terminalWidthMode', 'adaptive-phone');
                      liveTerminalConfig?.onWidthModeChange('adaptive-phone');
                    }}
                  >
                    手机自适应折行
                  </button>
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={effectiveWidthMode === 'mirror-fixed' ? 'true' : 'false'}
                    onClick={() => {
                      update('terminalWidthMode', 'mirror-fixed');
                      liveTerminalConfig?.onWidthModeChange('mirror-fixed');
                    }}
                  >
                    镜像固定列宽
                  </button>
                </div>
              </div>

              <div className="zshell-config-card">
                <div className="zshell-section-label">
                  终端字号 (
                  {liveTerminalConfig?.fontSizeOptions
                    ? liveTerminalConfig.fontSizeOptions.find((o) => o.id === liveTerminalConfig.fontSize)?.label ??
                      liveTerminalConfig.fontSize
                    : `${config.terminalFontSize}px`}
                  )
                </div>
                <div className="zshell-chip-grid">
                  {liveTerminalConfig?.fontSizeOptions
                    ? liveTerminalConfig.fontSizeOptions.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          className="zshell-btn"
                          data-testid={`config-font-size-${opt.id}`}
                          data-active={liveTerminalConfig.fontSize === opt.id ? 'true' : 'false'}
                          onClick={() => {
                            liveTerminalConfig.onFontSizeChange?.(opt.id);
                            setSavedNotice('已实时生效');
                          }}
                        >
                          {opt.label} ({opt.pixels}px)
                        </button>
                      ))
                    : [11, 12, 13, 14, 16, 18].map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          className="zshell-btn"
                          data-active={config.terminalFontSize === sz ? 'true' : 'false'}
                          onClick={() => update('terminalFontSize', sz)}
                        >
                          {sz}px
                        </button>
                      ))}
                </div>
              </div>

              <div className="zshell-config-card">
                <div className="zshell-section-label">终端配色皮肤</div>
                <div className="zshell-chip-grid">
                  {liveTerminalConfig?.themeOptions
                    ? liveTerminalConfig.themeOptions.map((theme) => (
                        <button
                          key={theme.id}
                          type="button"
                          className="zshell-btn"
                          data-testid={`config-theme-${theme.id}`}
                          data-active={liveTerminalConfig.themeId === theme.id ? 'true' : 'false'}
                          onClick={() => {
                            liveTerminalConfig.onThemeIdChange?.(theme.id);
                            setSavedNotice('已实时生效');
                          }}
                        >
                          {theme.label}
                        </button>
                      ))
                    : (
                        [
                          { id: 'classic-dark', label: 'Classic Dark' },
                          { id: 'pencil-light', label: 'Pencil Light' },
                          { id: 'cobalt2', label: 'Cobalt2' },
                        ] as const
                      ).map((skin) => (
                        <button
                          key={skin.id}
                          type="button"
                          className="zshell-btn"
                          data-active={config.terminalSkin === skin.id ? 'true' : 'false'}
                          onClick={() => update('terminalSkin', skin.id)}
                        >
                          {skin.label}
                        </button>
                      ))}
                </div>
              </div>

              {liveTerminalConfig?.shellSkinOptions ? (
                <div className="zshell-config-card">
                  <div className="zshell-section-label">终端外壳皮肤</div>
                  <div className="zshell-chip-grid">
                    {liveTerminalConfig.shellSkinOptions.map((skin) => (
                      <button
                        key={skin.id}
                        type="button"
                        className="zshell-btn"
                        data-active={liveTerminalConfig.shellSkin === skin.id ? 'true' : 'false'}
                        onClick={() => {
                          liveTerminalConfig.onShellSkinChange?.(skin.id);
                          setSavedNotice('已实时生效');
                        }}
                      >
                        {skin.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          {activeSection === 'stream' ? (
            <>
              <div className="zshell-config-card">
                <div className="zshell-section-label">默认画质档位</div>
                <div className="zshell-chip-grid">
                  {(
                    [
                      { id: 'smooth', label: '流畅 60fps' },
                      { id: 'balanced', label: '均衡' },
                      { id: 'quality', label: '高清画质' },
                    ] as const
                  ).map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="zshell-btn"
                      data-active={config.streamDefaultQuality === preset.id ? 'true' : 'false'}
                      onClick={() => update('streamDefaultQuality', preset.id)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="zshell-config-card">
                <div className="zshell-section-label">双指滚动方向</div>
                <div className="zshell-chip-grid">
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={config.streamScrollNatural ? 'true' : 'false'}
                    onClick={() => update('streamScrollNatural', true)}
                  >
                    自然滚动
                  </button>
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={!config.streamScrollNatural ? 'true' : 'false'}
                    onClick={() => update('streamScrollNatural', false)}
                  >
                    传统滚轮方向
                  </button>
                </div>
              </div>
            </>
          ) : null}

          {activeSection === 'monitor' ? (
            <>
              <div className="zshell-config-card">
                <div className="zshell-section-label">RCC 网关探针地址</div>
                <input
                  type="text"
                  className="zshell-input"
                  data-testid="config-monitor-rcc-url"
                  placeholder="https://relay.example.com/health"
                  value={liveTerminalConfig?.monitorRccEndpoint ?? config.monitorRccEndpoint}
                  onChange={(e) => {
                    update('monitorRccEndpoint', e.target.value);
                    liveTerminalConfig?.onMonitorConfigChange?.({ rccHealthUrl: e.target.value });
                  }}
                />
              </div>
              <div className="zshell-config-card">
                <div className="zshell-section-label">OpenWrt 路由器 WebUI</div>
                <input
                  type="text"
                  className="zshell-input"
                  data-testid="config-monitor-router-url"
                  placeholder="http://192.168.1.1"
                  value={liveTerminalConfig?.monitorRouterUrl ?? config.monitorRouterUrl}
                  onChange={(e) => {
                    update('monitorRouterUrl', e.target.value);
                    liveTerminalConfig?.onMonitorConfigChange?.({ routerWebUiUrl: e.target.value });
                  }}
                />
              </div>
              <div className="zshell-config-card">
                <div className="zshell-section-label">VPS 健康采集端点</div>
                <input
                  type="text"
                  className="zshell-input"
                  data-testid="config-monitor-vps-url"
                  placeholder="https://vps.example.com/health"
                  value={liveTerminalConfig?.monitorVpsEndpoint ?? config.monitorVpsEndpoint}
                  onChange={(e) => {
                    update('monitorVpsEndpoint', e.target.value);
                    liveTerminalConfig?.onMonitorConfigChange?.({ vpsMetricsUrl: e.target.value });
                  }}
                />
              </div>
              <div className="zshell-config-card">
                <div className="zshell-config-row">
                  <span>后台异常时在左上角胶囊显示告警角标</span>
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={
                      (liveTerminalConfig?.monitorAlertBadge ?? config.monitorAlertBadge)
                        ? 'true'
                        : 'false'
                    }
                    onClick={() => {
                      const next = !(
                        liveTerminalConfig?.monitorAlertBadge ?? config.monitorAlertBadge
                      );
                      update('monitorAlertBadge', next);
                      liveTerminalConfig?.onMonitorConfigChange?.({
                        enableCrossModuleAlertBadge: next,
                      });
                    }}
                  >
                    {(liveTerminalConfig?.monitorAlertBadge ?? config.monitorAlertBadge)
                      ? '已开启'
                      : '已关闭'}
                  </button>
                </div>
              </div>
            </>
          ) : null}

          {activeSection === 'system' ? (
            <>
              <div className="zshell-config-card">
                <div className="zshell-section-label">全局外壳主题</div>
                <div className="zshell-chip-grid">
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={themeMode === 'dark' ? 'true' : 'false'}
                    onClick={() => onThemeChange('dark')}
                  >
                    暗色模式
                  </button>
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={themeMode === 'light' ? 'true' : 'false'}
                    onClick={() => onThemeChange('light')}
                  >
                    浅色模式
                  </button>
                </div>
              </div>

              <div className="zshell-config-card">
                <div className="zshell-config-row">
                  <span>默认锁定屏幕方向（姿态变化时仅角标提示）</span>
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={
                      (liveTerminalConfig?.orientationLock ?? config.orientationLock) ? 'true' : 'false'
                    }
                    onClick={() => {
                      const next = !(liveTerminalConfig?.orientationLock ?? config.orientationLock);
                      update('orientationLock', next);
                      liveTerminalConfig?.onOrientationLockChange?.(next);
                    }}
                  >
                    {(liveTerminalConfig?.orientationLock ?? config.orientationLock) ? '已锁定' : '跟随系统'}
                  </button>
                </div>
              </div>

              {liveTerminalConfig?.onExportConfig || liveTerminalConfig?.onImportConfig ? (
                <div className="zshell-config-card">
                  <div className="zshell-section-label">配置导入导出 & OTA 更新</div>
                  <div className="zshell-chip-grid">
                    {liveTerminalConfig.onExportConfig ? (
                      <button
                        type="button"
                        className="zshell-btn"
                        disabled={liveTerminalConfig.configTransferBusy}
                        onClick={liveTerminalConfig.onExportConfig}
                      >
                        导出配置
                      </button>
                    ) : null}
                    {liveTerminalConfig.onImportConfig ? (
                      <button
                        type="button"
                        className="zshell-btn"
                        disabled={liveTerminalConfig.configTransferBusy}
                        onClick={liveTerminalConfig.onImportConfig}
                      >
                        导入配置
                      </button>
                    ) : null}
                    {liveTerminalConfig.onCheckAppUpdate ? (
                      <button
                        type="button"
                        className="zshell-btn"
                        data-testid="shell-check-ota-btn"
                        onClick={liveTerminalConfig.onCheckAppUpdate}
                      >
                        {liveTerminalConfig.appUpdateStatus || '检查 OTA 更新'}
                      </button>
                    ) : null}
                    {liveTerminalConfig.onRollbackAppUpdate && liveTerminalConfig.appUpdateRollbackLabel ? (
                      <button
                        type="button"
                        className="zshell-btn"
                        data-testid="shell-rollback-ota-btn"
                        disabled={liveTerminalConfig.appUpdateRollingBack}
                        onClick={liveTerminalConfig.onRollbackAppUpdate}
                      >
                        {liveTerminalConfig.appUpdateRollingBack
                          ? '正在回退…'
                          : liveTerminalConfig.appUpdateRollbackLabel}
                      </button>
                    ) : null}
                    {liveTerminalConfig.onAppUpdateAutoCheckChange ? (
                      <button
                        type="button"
                        className="zshell-btn"
                        data-active={liveTerminalConfig.appUpdateAutoCheck ? 'true' : 'false'}
                        onClick={() =>
                          liveTerminalConfig.onAppUpdateAutoCheckChange?.(
                            !liveTerminalConfig.appUpdateAutoCheck,
                          )
                        }
                      >
                        {liveTerminalConfig.appUpdateAutoCheck ? '启动自动检查: 开' : '启动自动检查: 关'}
                      </button>
                    ) : null}
                  </div>
                  {liveTerminalConfig.appUpdateDetail ? (
                    <div className="zshell-overlay-sub" style={{ marginTop: 6 }}>
                      {liveTerminalConfig.appUpdateDetail}
                    </div>
                  ) : null}
                  {liveTerminalConfig.appUpdateError ? (
                    <div
                      className="zshell-overlay-sub"
                      style={{ marginTop: 4, color: 'var(--zterm-settings-danger, #f87171)' }}
                    >
                      {liveTerminalConfig.appUpdateError}
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="zshell-config-card">
                <div className="zshell-config-row">
                  <span>Runtime Debug 日志上送（10 分钟自动停止）</span>
                  <button
                    type="button"
                    className="zshell-btn"
                    data-active={config.runtimeDebugUpload ? 'true' : 'false'}
                    onClick={() => update('runtimeDebugUpload', !config.runtimeDebugUpload)}
                  >
                    {config.runtimeDebugUpload ? '上送中' : '关闭'}
                  </button>
                </div>
              </div>

              {onExitModularShell ? (
                <button
                  type="button"
                  className="zshell-btn zshell-btn-block"
                  onClick={onExitModularShell}
                >
                  <span>切换回旧版 v1 界面</span>
                  <span className="zshell-overlay-sub">随时可切回</span>
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
