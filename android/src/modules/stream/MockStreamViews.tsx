import { useState } from 'react';
import type {
  CornerPanelComponentProps,
  StageComponentProps,
} from '../../lib/shell-skeleton';
import type {
  StreamModuleIntent,
  StreamQualityPreset,
  StreamShellProjection,
} from './manifest';

export function MockStreamStage({
  focused,
  projection,
  dispatchIntent,
}: StageComponentProps<StreamShellProjection, StreamModuleIntent>) {
  if (projection.connectionReady && projection.targetWindowId && projection.renderLiveStage) {
    return projection.renderLiveStage({
      windowId: projection.windowId,
      focused,
      touchMode: projection.touchMode,
      zoomScale: projection.zoomScale,
    });
  }

  if (projection.connectionReady || projection.availableTargets.length === 0) {
    return (
      <div
        data-testid="live-stream-target-picker"
        style={{
          width: '100%',
          height: '100%',
          padding: '64px 16px 72px',
          boxSizing: 'border-box',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          background: '#06090f',
          color: '#e6eefc',
        }}
      >
        <div
          style={{
            width: 'min(100%, 520px)',
            borderRadius: '16px',
            border: '1px solid var(--zshell-border, rgba(255,255,255,0.12))',
            background: 'var(--zshell-surface, rgba(20, 26, 38, 0.92))',
            padding: '18px',
            display: 'grid',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div>
              <div style={{ fontSize: '16px', fontWeight: 800 }}>
                {projection.connectionReady ? '选择远端串流窗口' : '尚未连接主机 Daemon'}
              </div>
              <div style={{ marginTop: '4px', fontSize: '12.5px', color: 'var(--zshell-muted, #8b9bb4)' }}>
                {projection.connectionReady
                  ? '点击下方桌面窗口即可建立 WebRTC 串流。'
                  : '请先在 TUI 窗口或右上角连接一台主机，再刷新可串流窗口。'}
              </div>
            </div>
            {projection.connectionReady ? (
              <button
                type="button"
                className="zshell-btn"
                data-testid="stage-stream-refresh-btn"
                onClick={() => dispatchIntent({ type: 'refresh-targets' })}
              >
                刷新
              </button>
            ) : null}
          </div>

          {projection.connectionReady && projection.availableTargets.length > 0 ? (
            <div style={{ display: 'grid', gap: '6px' }}>
              {projection.availableTargets.map((target) => (
                <button
                  key={target.targetWindowId}
                  type="button"
                  className="zshell-btn zshell-btn-block"
                  data-testid={`stage-stream-target-${target.targetWindowId}`}
                  onClick={() =>
                    dispatchIntent({
                      type: 'attach-target',
                      targetWindowId: target.targetWindowId,
                      targetTitle: target.title,
                    })
                  }
                >
                  <span>{target.title}</span>
                  <span className="zshell-overlay-sub">{target.resolution}</span>
                </button>
              ))}
            </div>
          ) : projection.connectionReady ? (
            <div style={{ fontSize: '12.5px', color: 'var(--zshell-muted, #8b9bb4)' }}>
              暂未发现可串流窗口，请点击右上角「刷新」重试。
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="mock-stream-stage"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        const x = Math.round(((event.clientX - rect.left) / Math.max(1, rect.width)) * 100);
        const y = Math.round(((event.clientY - rect.top) / Math.max(1, rect.height)) * 100);
        dispatchIntent({ type: 'simulate-touch', xPct: x, yPct: y });
      }}
      style={{
        width: '100%',
        height: '100%',
        padding: '62px 16px 64px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background:
          'radial-gradient(circle at 25% 20%, rgba(88,166,255,0.16), transparent 55%), #0c1018',
        color: '#e6eefc',
      }}
    >
      <div
        style={{
          width: 'min(100%, 720px)',
          borderRadius: '14px',
          border: '1px solid rgba(88,166,255,0.32)',
          background: 'rgba(18, 24, 36, 0.92)',
          boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
          overflow: 'hidden',
          transform: `scale(${projection.zoomScale})`,
          transition: 'transform 160ms ease',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '10px 14px',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            fontSize: '12px',
          }}
        >
          <span style={{ fontWeight: 700 }}>
            {projection.targetTitle ?? '未连接远端窗口（点击右上角选择）'}
          </span>
          <span style={{ color: '#38d47d', fontFamily: 'monospace' }}>
            {projection.streamStatus === 'streaming'
              ? `${projection.fps} FPS · ${projection.qualityPreset.toUpperCase()} · ${projection.zoomScale}x`
              : projection.streamStatus.toUpperCase()}
          </span>
        </div>

        <div
          style={{
            padding: '20px 18px',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
            fontSize: '12.5px',
            lineHeight: 1.6,
            color: '#b8c8e0',
          }}
        >
          <div style={{ color: '#58a6ff', marginBottom: '8px' }}>
            // Mock WebRTC Remote Window Canvas (Layer 1 Media Lane)
          </div>
          <div>touchMode: {projection.touchMode}</div>
          <div>
            remoteKeyboard: {projection.remoteKeyboardActive ? 'ENABLED' : 'STANDBY'}
          </div>
          <div>lastEvent: {projection.lastInputSummary}</div>
          <div style={{ marginTop: '12px', fontSize: '11.5px', color: '#7d8da6' }}>
            点击画布任意位置可触发模拟 1x Direct Touch 坐标透传；右上角切换远端窗口与画质档位。
          </div>
        </div>
      </div>
    </div>
  );
}

export function MockStreamCornerPanel({
  slot,
  projection,
  dispatchIntent,
  requestDismiss,
}: CornerPanelComponentProps<StreamShellProjection, StreamModuleIntent>) {
  const [textDraft, setTextDraft] = useState('');

  if (slot === 'tr') {
    const presets: readonly { id: StreamQualityPreset; label: string }[] = [
      { id: 'smooth', label: '流畅 60fps' },
      { id: 'balanced', label: '均衡' },
      { id: 'quality', label: '高清画质' },
    ];

    return (
      <>
        <div className="zshell-overlay-header">
          <div>
            <div className="zshell-overlay-title">远端窗口与画质</div>
            <div className="zshell-overlay-sub">选择窗口后自动收起抽屉</div>
          </div>
          {projection.connectionReady ? (
            <button
              type="button"
              className="zshell-btn"
              data-testid="stream-refresh-targets-btn"
              style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11.5px' }}
              onClick={() => dispatchIntent({ type: 'refresh-targets' })}
            >
              刷新
            </button>
          ) : null}
        </div>

        <div>
          <div className="zshell-section-label">
            {projection.connectionReady ? '可串流窗口' : '可串流窗口（Mock）'}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {projection.availableTargets.map((target) => (
              <button
                key={target.targetWindowId}
                type="button"
                className="zshell-btn zshell-btn-block"
                data-testid={`stream-target-${target.targetWindowId}`}
                data-active={projection.targetWindowId === target.targetWindowId ? 'true' : 'false'}
                onClick={() => {
                  dispatchIntent({
                    type: 'attach-target',
                    targetWindowId: target.targetWindowId,
                    targetTitle: target.title,
                  });
                  requestDismiss('commit');
                }}
              >
                <span>{target.title}</span>
                <span className="zshell-overlay-sub">{target.resolution}</span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="zshell-section-label">画质策略</div>
          <div className="zshell-chip-grid">
            {presets.map((item) => (
              <button
                key={item.id}
                type="button"
                className="zshell-btn"
                data-testid={`stream-quality-${item.id}`}
                data-active={projection.qualityPreset === item.id ? 'true' : 'false'}
                onClick={() => dispatchIntent({ type: 'set-quality', preset: item.id })}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </>
    );
  }

  if (slot === 'bl') {
    const scales: readonly (1 | 1.25 | 1.5)[] = [1, 1.25, 1.5];
    return (
      <>
        <div className="zshell-overlay-header">
          <div>
            <div className="zshell-overlay-title">触控模式与缩放控制</div>
            <div className="zshell-overlay-sub">1x 直触 / 本地缩放平移独立切换</div>
          </div>
        </div>

        <div>
          <div className="zshell-section-label">触控路由</div>
          <div className="zshell-chip-grid">
            <button
              type="button"
              className="zshell-btn"
              data-active={projection.touchMode === 'direct-1x' ? 'true' : 'false'}
              onClick={() => dispatchIntent({ type: 'set-touch-mode', mode: 'direct-1x' })}
            >
              1x Direct Touch
            </button>
            <button
              type="button"
              className="zshell-btn"
              data-active={projection.touchMode === 'local-pan-zoom' ? 'true' : 'false'}
              onClick={() => dispatchIntent({ type: 'set-touch-mode', mode: 'local-pan-zoom' })}
            >
              本地缩放平移
            </button>
          </div>
        </div>

        <div>
          <div className="zshell-section-label">画布倍率</div>
          <div className="zshell-chip-grid">
            {scales.map((scale) => (
              <button
                key={scale}
                type="button"
                className="zshell-btn"
                data-active={projection.zoomScale === scale ? 'true' : 'false'}
                onClick={() => dispatchIntent({ type: 'set-zoom-scale', scale })}
              >
                {scale}x
              </button>
            ))}
          </div>
        </div>
      </>
    );
  }

  const handleSendText = () => {
    const trimmed = textDraft.trim();
    if (!trimmed) return;
    dispatchIntent({ type: 'send-remote-text', text: trimmed });
    setTextDraft('');
    requestDismiss('commit');
  };

  return (
    <>
      <div className="zshell-overlay-header">
        <div>
          <div className="zshell-overlay-title">远端窗口键盘透传</div>
          <div className="zshell-overlay-sub">独立于 TUI 输入通道，互不争抢焦点</div>
        </div>
      </div>

      <input
        type="text"
        className="zshell-input"
        placeholder="输入要透传至远端窗口的文本..."
        value={textDraft}
        onChange={(event) => setTextDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            handleSendText();
          }
        }}
      />

      <div className="zshell-chip-grid" style={{ justifyContent: 'space-between' }}>
        <button
          type="button"
          className="zshell-btn"
          data-active={projection.remoteKeyboardActive ? 'true' : 'false'}
          onClick={() =>
            dispatchIntent({
              type: 'set-remote-keyboard',
              active: !projection.remoteKeyboardActive,
            })
          }
        >
          {projection.remoteKeyboardActive ? '远端键盘已激活' : '激活远端键盘'}
        </button>
        <button
          type="button"
          className="zshell-btn"
          data-active="true"
          onClick={handleSendText}
        >
          透传发送
        </button>
      </div>
    </>
  );
}
