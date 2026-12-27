import { useState } from 'react';
import type { MonitorNodeCategory } from '../../lib/monitor-probe';
import type {
  CornerPanelComponentProps,
  StageComponentProps,
} from '../../lib/shell-skeleton';
import type {
  MonitorModuleIntent,
  MonitorShellProjection,
  MonitorViewMode,
} from './manifest';

function healthColor(level: 'healthy' | 'degraded' | 'critical' | 'unknown'): string {
return (level === 'healthy') ? ('#38d47d') : (level === 'degraded') ? ('#f5a623') : (level === 'critical') ? ('#ff6b7a') : ('#98a2b3');
}

export function MockMonitorStage({
  projection,
  dispatchIntent,
  onOpenLogin,
}: StageComponentProps<MonitorShellProjection, MonitorModuleIntent> & {
  readonly onOpenLogin?: () => void;
}) {
const [selectedWebUiId, setSelectedWebUiId] = useState<string | null>(null);
const { snapshot, categoryFilter, viewMode, lastDiagnostic } = projection;
const showRcc = categoryFilter === 'all' || categoryFilter === 'rcc';
const showRouter = categoryFilter === 'all' || categoryFilter === 'router';
const showVps = categoryFilter === 'all' || categoryFilter === 'vps';
if ((viewMode === 'webui-embed')) {
const targets = snapshot.webUiTargets ?? [];
const activeTarget = targets.find((t) => t.id === selectedWebUiId) ?? targets[0] ?? null;

return (
  <div
    data-testid="mock-monitor-stage"
    style={{
      width: '100%',
      height: '100%',
      padding: '62px 16px 64px',
      boxSizing: 'border-box',
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      background: '#0d121a',
      color: '#e6eefc',
    }}
  >
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '8px',
      }}
    >
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
        <strong style={{ fontSize: '14px' }}>受控 WebUI 视图</strong>
        {targets.map((t) => (
          <button
            key={t.id}
            type="button"
            className="zshell-btn"
            data-active={activeTarget?.id === t.id ? 'true' : 'false'}
            style={{ minHeight: '28px', padding: '2px 10px', fontSize: '12px' }}
            onClick={() => setSelectedWebUiId(t.id)}
          >
            {t.name}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        {activeTarget ? (
          <a
            href={activeTarget.webUiUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="zshell-btn"
            style={{ minHeight: '28px', padding: '2px 10px', fontSize: '12px', textDecoration: 'none' }}
          >
            新标签页打开 ↗
          </a>
        ) : null}
        <button
          type="button"
          className="zshell-btn"
          style={{ minHeight: '28px', padding: '2px 10px', fontSize: '12px' }}
          onClick={() => dispatchIntent({ type: 'set-view-mode', viewMode: 'cards-overview' })}
        >
          返回指标卡片
        </button>
      </div>
    </div>

    {activeTarget ? (
      <iframe
        data-testid="monitor-webui-iframe"
        title={`WebUI - ${activeTarget.name}`}
        src={activeTarget.webUiUrl}
        sandbox="allow-scripts allow-same-origin allow-forms"
        style={{
          flex: 1,
          width: '100%',
          borderRadius: '12px',
          border: '1px solid rgba(255,255,255,0.14)',
          background: '#ffffff',
        }}
      />
    ) : (
      <div
        style={{
          maxWidth: '860px',
          margin: '0 auto',
          borderRadius: '14px',
          border: '1px solid rgba(255,255,255,0.12)',
          background: 'rgba(20, 26, 36, 0.92)',
          padding: '16px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px' }}>
          <strong>未配置节点 WebUI 地址</strong>
          <span style={{ fontSize: '12px', color: healthColor(snapshot.overallHealth) }}>
            整体健康：{snapshot.overallHealth.toUpperCase()}
          </span>
        </div>
        <p style={{ margin: '0 0 12px', fontSize: '13px', color: '#98a2b3', lineHeight: 1.6 }}>
          请在左上角「TL → 配置菜单 → 监控探针」中填写 OpenWrt / VPS 的 http(s):// WebUI 地址，即可在此安全沙箱内嵌查看。
        </p>
        <button
          type="button"
          className="zshell-btn"
          onClick={() => dispatchIntent({ type: 'set-view-mode', viewMode: 'cards-overview' })}
        >
          切回聚合健康总览卡片
        </button>
      </div>
    )}
  </div>
);
}
return <div
      data-testid="mock-monitor-stage"
      style={{
        width: '100%',
        height: '100%',
        padding: '62px 16px 64px',
        boxSizing: 'border-box',
        overflowY: 'auto',
        background: 'var(--zterm-shell-bg, #0d121a)',
        color: 'var(--zterm-panel-text, #e6eefc)',
      }}
    >
      <div style={{ maxWidth: '920px', margin: '0 auto', display: 'grid', gap: '12px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
          }}
        >
          <div>
            <div style={{ fontSize: '15px', fontWeight: 700 }}>
              基础设施健康监控（RCC · 路由器 · VPS）
            </div>
            <div style={{ fontSize: '12px', color: '#98a2b3' }}>
              筛选: {categoryFilter.toUpperCase()} · 已配置节点 {projection.totalNodeCount} · 自动刷新{' '}
              {projection.autoRefreshSec === 0 ? '手动' : `${projection.autoRefreshSec}s`}
            </div>
          </div>
          {projection.totalNodeCount > 0 ? (
            <span
              style={{
                padding: '3px 10px',
                borderRadius: '999px',
                fontSize: '12px',
                fontWeight: 700,
                border: `1px solid ${healthColor(snapshot.overallHealth)}`,
                color: healthColor(snapshot.overallHealth),
              }}
            >
              {snapshot.overallHealth.toUpperCase()}
            </span>
          ) : (
            <span
              style={{
                padding: '3px 10px',
                borderRadius: '999px',
                fontSize: '12px',
                fontWeight: 700,
                border: '1px solid rgba(148,163,184,0.4)',
                color: '#98a2b3',
              }}
            >
              未配置
            </span>
          )}
        </div>

        {projection.totalNodeCount === 0 ? (
          <div
            data-testid="monitor-unconfigured-empty"
            style={{
              padding: '24px 18px',
              borderRadius: '14px',
              background: 'var(--zterm-panel-surface, rgba(255,255,255,0.04))',
              border: '1px dashed var(--zterm-panel-border, rgba(148,163,184,0.32))',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: '10px',
            }}
          >
            <strong style={{ fontSize: '14px', color: 'var(--zterm-panel-text, #e6eefc)' }}>尚未配置监控节点</strong>
            <div style={{ fontSize: '12px', color: 'var(--zterm-panel-muted, #98a2b3)', lineHeight: 1.6, maxWidth: '360px' }}>
              登录 Relay 账号或配置 RCC / 路由器 / VPS 探针地址后，即可在此查看实时健康状态。
            </div>
            {onOpenLogin ? (
              <button
                type="button"
                className="zshell-btn"
                data-testid="monitor-empty-login-btn"
                data-active="true"
                style={{ minHeight: '44px', padding: '0 20px', fontSize: '13px', fontWeight: 700 }}
                onClick={onOpenLogin}
              >
                去登录
              </button>
            ) : null}
          </div>
        ) : null}

        {lastDiagnostic ? (
          <div
            data-testid="monitor-diagnostic-banner"
            style={{
              padding: '9px 12px',
              borderRadius: '10px',
              background: 'rgba(88,166,255,0.12)',
              border: '1px solid rgba(88,166,255,0.32)',
              fontSize: '12px',
            }}
          >
            Ping 巡检 [{lastDiagnostic.targetNodeId}]：{lastDiagnostic.reachable ? '可达' : '不可达'} ·{' '}
            {lastDiagnostic.rttMs}ms · 丢包 {lastDiagnostic.packetLossPct}%
          </div>
        ) : null}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
            gap: '10px',
          }}
        >
          {showRcc
            ? snapshot.rccNodes.map((node) => (
                <div
                  key={node.id}
                  style={{
                    padding: '12px',
                    borderRadius: '12px',
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    display: 'grid',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                    <strong>{node.name}</strong>
                    <span style={{ color: healthColor(node.health) }}>{node.health}</span>
                  </div>
                  <div style={{ fontSize: '12px', color: '#98a2b3' }}>
                    RTT {node.relayRttMs}ms · 活跃会话 {node.activeSessions} · CPU {node.cpuPct}%
                  </div>
                  <button
                    type="button"
                    className="zshell-btn"
                    onClick={() => dispatchIntent({ type: 'run-ping', nodeId: node.id })}
                  >
                    Ping 巡检
                  </button>
                </div>
              ))
            : null}

          {showRouter
            ? snapshot.routers.map((router) => (
                <div
                  key={router.id}
                  style={{
                    padding: '12px',
                    borderRadius: '12px',
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    display: 'grid',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                    <strong>{router.name}</strong>
                    <span style={{ color: healthColor(router.health) }}>{router.health}</span>
                  </div>
                  <div style={{ fontSize: '12px', color: '#98a2b3' }}>
                    WAN {router.wanStatus.toUpperCase()} · 连接数 {router.activeConns} · 温度{' '}
                    {router.tempCelsius}°C · ↓{router.rxMbps} / ↑{router.txMbps} Mbps
                  </div>
                  <button
                    type="button"
                    className="zshell-btn"
                    onClick={() => dispatchIntent({ type: 'run-ping', nodeId: router.id })}
                  >
                    Ping 巡检
                  </button>
                </div>
              ))
            : null}

          {showVps
            ? snapshot.vpsNodes.map((vps) => (
                <div
                  key={vps.id}
                  style={{
                    padding: '12px',
                    borderRadius: '12px',
                    background: 'rgba(255,255,255,0.04)',
                    border: '1px solid rgba(255,255,255,0.1)',
                    display: 'grid',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                    <strong>{vps.name}</strong>
                    <span style={{ color: healthColor(vps.health) }}>{vps.health}</span>
                  </div>
                  <div style={{ fontSize: '12px', color: '#98a2b3' }}>
                    Load {vps.load1m} · CPU {vps.cpuPct}% · 内存 {vps.memPct}% · 磁盘{' '}
                    {vps.diskPct}%
                  </div>
                  <button
                    type="button"
                    className="zshell-btn"
                    onClick={() => dispatchIntent({ type: 'run-ping', nodeId: vps.id })}
                  >
                    Ping 巡检
                  </button>
                </div>
              ))
            : null}
        </div>

        {snapshot.alerts.length > 0 ? (
          <div style={{ display: 'grid', gap: '6px' }}>
            <div className="zshell-section-label">实时告警流</div>
            {snapshot.alerts.map((alert) => (
              <div
                key={alert.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '10px',
                  padding: '9px 12px',
                  borderRadius: '10px',
                  background: 'rgba(255,107,122,0.1)',
                  border: '1px solid rgba(255,107,122,0.32)',
                  fontSize: '12px',
                  opacity: alert.muted ? 0.55 : 1,
                }}
              >
                <span>
                  [{alert.severity.toUpperCase()}] {alert.nodeId}: {alert.summary}
                </span>
                <button
                  type="button"
                  className="zshell-btn"
                  onClick={() =>
                    dispatchIntent({
                      type: 'mute-alert',
                      alertId: alert.id,
                      muted: !alert.muted,
                    })
                  }
                >
                  {alert.muted ? '取消静音' : '静音'}
                </button>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>;
}

export function MockMonitorCornerPanel({
  slot,
  projection,
  dispatchIntent,
  requestDismiss,
}: CornerPanelComponentProps<MonitorShellProjection, MonitorModuleIntent>) {
if ((slot === 'tr')) {
const categories: readonly { id: MonitorNodeCategory; label: string }[] = [
  { id: 'all', label: '全部节点' },
  { id: 'rcc', label: 'RCC 网关' },
  { id: 'router', label: '路由器' },
  { id: 'vps', label: 'VPS 节点' },
];
const modes: readonly { id: MonitorViewMode; label: string }[] = [
  { id: 'cards-overview', label: '聚合健康卡片' },
  { id: 'webui-embed', label: '节点 WebUI' },
];

return (
  <>
    <div className="zshell-overlay-header">
      <div>
        <div className="zshell-overlay-title">监控节点与视图筛选</div>
        <div className="zshell-overlay-sub">选择后立即生效并收起</div>
      </div>
    </div>

    <div>
      <div className="zshell-section-label">节点分类</div>
      <div className="zshell-chip-grid">
        {categories.map((cat) => (
          <button
            key={cat.id}
            type="button"
            className="zshell-btn"
            data-testid={`monitor-cat-${cat.id}`}
            data-active={projection.categoryFilter === cat.id ? 'true' : 'false'}
            onClick={() => {
              dispatchIntent({ type: 'set-category-filter', category: cat.id });
              requestDismiss('commit');
            }}
          >
            {cat.label}
          </button>
        ))}
      </div>
    </div>

    <div>
      <div className="zshell-section-label">呈现方式</div>
      <div className="zshell-chip-grid">
        {modes.map((mode) => (
          <button
            key={mode.id}
            type="button"
            className="zshell-btn"
            data-active={projection.viewMode === mode.id ? 'true' : 'false'}
            onClick={() => {
              dispatchIntent({ type: 'set-view-mode', viewMode: mode.id });
              requestDismiss('commit');
            }}
          >
            {mode.label}
          </button>
        ))}
      </div>
    </div>
  </>
);
}
if ((slot === 'bl')) return <>
        <div className="zshell-overlay-header">
          <div>
            <div className="zshell-overlay-title">快速巡检诊断</div>
            <div className="zshell-overlay-sub">触发探针 Ping 或刷新指标快照</div>
          </div>
        </div>
        <div className="zshell-chip-grid">
          <button
            type="button"
            className="zshell-btn"
            data-testid="monitor-ping-rcc"
            onClick={() => dispatchIntent({ type: 'run-ping', nodeId: 'rcc-main' })}
          >
            Ping RCC 网关
          </button>
          <button
            type="button"
            className="zshell-btn"
            onClick={() => dispatchIntent({ type: 'run-ping', nodeId: 'router-home' })}
          >
            Ping 路由器
          </button>
          <button
            type="button"
            className="zshell-btn"
            onClick={() => dispatchIntent({ type: 'run-ping', nodeId: 'vps-hk-01' })}
          >
            Ping VPS
          </button>
        </div>
      </>;
const intervals: readonly (0 | 5 | 15 | 30)[] = [0, 5, 15, 30];
return (
    <>
      <div className="zshell-overlay-header">
        <div>
          <div className="zshell-overlay-title">刷新频率控制</div>
          <div className="zshell-overlay-sub">调整自动轮询或立即拉取健康状态</div>
        </div>
      </div>

      <div className="zshell-chip-grid">
        {intervals.map((sec) => (
          <button
            key={sec}
            type="button"
            className="zshell-btn"
            data-active={projection.autoRefreshSec === sec ? 'true' : 'false'}
            onClick={() => {
              dispatchIntent({ type: 'set-auto-refresh', intervalSec: sec });
              requestDismiss('commit');
            }}
          >
            {sec === 0 ? '手动' : `${sec}s`}
          </button>
        ))}
      </div>

      <button
        type="button"
        className="zshell-btn zshell-btn-block"
        data-active="true"
        onClick={() => {
          dispatchIntent({ type: 'refresh-now' });
          requestDismiss('commit');
        }}
      >
        <span>立即刷新全部节点</span>
        <span className="zshell-overlay-sub">Mock Probe</span>
      </button>
    </>
  );
}
