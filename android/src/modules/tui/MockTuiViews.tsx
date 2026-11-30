import { useState } from 'react';
import type {
  CornerPanelComponentProps,
  StageComponentProps,
} from '../../lib/shell-skeleton';
import type { TuiModuleIntent, TuiShellProjection } from './manifest';

export function MockTuiStage({
  focused,
  projection,
  dispatchIntent,
}: StageComponentProps<TuiShellProjection, TuiModuleIntent>) {
  if (projection.activeLiveSessionId && projection.renderLiveStage) {
    return projection.renderLiveStage({
      windowId: projection.windowId,
      sessionId: projection.activeLiveSessionId,
      focused,
      showLineNumbers: projection.showLineNumbers,
      copyMode: projection.copyMode,
      showDebugStatus: projection.showDebugStatus,
    });
  }

  if (projection.runtimeMode === 'live' && projection.renderLiveStage) {
    return (
      <div
        data-testid="live-tui-launcher-stage"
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
          background: '#0d1117',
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
          <div>
            <div style={{ fontSize: '16px', fontWeight: 800 }}>选择主机或新建终端会话</div>
            <div style={{ marginTop: '4px', fontSize: '12.5px', color: 'var(--zshell-muted, #8b9bb4)' }}>
              点击下方主机直连，或点右上角（主机/选路/配置）与左上角（串流/监控/分屏）。
            </div>
          </div>

          {projection.canOpenSessionPicker ? (
            <button
              type="button"
              className="zshell-btn zshell-btn-block"
              data-testid="launcher-open-session-picker"
              data-active="true"
              onClick={() => dispatchIntent({ type: 'open-session-picker' })}
            >
              <span>+ 浏览 / 新建远端 tmux 会话</span>
              <span className="zshell-overlay-sub">Picker</span>
            </button>
          ) : null}

          {projection.liveHosts.length > 0 ? (
            <div style={{ display: 'grid', gap: '6px' }}>
              <div className="zshell-section-label">可用主机</div>
              {projection.liveHosts.map((host) => (
                <button
                  key={host.hostId}
                  type="button"
                  className="zshell-btn zshell-btn-block"
                  data-testid={`launcher-host-${host.hostId}`}
                  onClick={() => dispatchIntent({ type: 'connect-host', hostId: host.hostId })}
                >
                  <span>
                    {host.source === 'relay' ? '[Relay] ' : host.source === 'bridge' ? '[Bridge] ' : ''}
                    {host.name}
                  </span>
                  <span className="zshell-overlay-sub">{host.address}</span>
                </button>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: '12.5px', color: 'var(--zshell-muted, #8b9bb4)' }}>
              暂无已保存主机，请点击右上角「TR」或左上角「TL → 配置菜单」添加服务器或登录 Relay。
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="mock-tui-stage"
      style={{
        width: '100%',
        height: '100%',
        padding: '60px 16px 64px',
        boxSizing: 'border-box',
        overflowY: 'auto',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: '13px',
        lineHeight: 1.55,
        background: 'linear-gradient(180deg, rgba(10,14,20,0.98) 0%, rgba(13,18,26,1) 100%)',
        color: '#dbe6f5',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
          marginBottom: '12px',
          paddingBottom: '8px',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          fontSize: '11.5px',
          color: '#7d8da6',
        }}
      >
        <span>
          {projection.activeServerId ?? 'local'} · tmux/{projection.activeSessionId ?? 'detached'}
        </span>
        <span style={{ display: 'inline-flex', gap: '8px', alignItems: 'center' }}>
          {projection.copyMode ? (
            <span style={{ color: '#f5a623', fontWeight: 700 }}>COPY MODE</span>
          ) : null}
          {projection.showLineNumbers ? (
            <span style={{ color: '#58a6ff' }}>行号 ON</span>
          ) : null}
          {projection.showDebugStatus ? (
            <span style={{ color: '#38d47d' }}>RTT 8ms · rev #42</span>
          ) : null}
          <span style={{ color: '#38d47d' }}>MOCK TUI</span>
        </span>
      </div>

      {projection.lines.map((line, index) => (
        <div
          key={`${index}-${line.slice(0, 16)}`}
          style={{
            display: 'flex',
            gap: '10px',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            color: line.startsWith('$ ')
              ? '#38d47d'
              : line.startsWith('[key]') || line.startsWith('[tool]')
                ? '#58a6ff'
                : '#dbe6f5',
          }}
        >
          {projection.showLineNumbers ? (
            <span style={{ color: '#556277', minWidth: '24px', textAlign: 'right', userSelect: 'none' }}>
              {index + 1}
            </span>
          ) : null}
          <span>{line}</span>
        </div>
      ))}

      <div style={{ marginTop: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
        <span style={{ color: '#38d47d' }}>
          {projection.activeServerId ?? 'zterm'}:{projection.activeSessionId ?? 'shell'}$
        </span>
        <span
          style={{
            display: 'inline-block',
            width: '8px',
            height: '15px',
            background: '#38d47d',
            borderRadius: '1px',
          }}
        />
        {projection.activeModifiers.length > 0 ? (
          <span
            style={{
              marginLeft: 'auto',
              fontSize: '11px',
              padding: '2px 7px',
              borderRadius: '999px',
              background: 'rgba(88,166,255,0.16)',
              color: '#58a6ff',
            }}
          >
            修饰键: {projection.activeModifiers.join('+').toUpperCase()}
          </span>
        ) : null}
      </div>
    </div>
  );
}

const ROW_1_KEYS = [
  { id: 'esc', label: 'Esc' },
  { id: 'backspace', label: '⌫' },
  { id: 'tab', label: 'Tab' },
  { id: 'enter', label: '↵' },
  { id: 'space', label: '␣' },
  { id: 'continue', label: '继续' },
  { id: 'paste', label: 'Paste' },
  { id: 'shift-tab', label: '⇧Tab' },
  { id: 'shift-enter', label: '⇧↵' },
] as const;

export function MockTuiCornerPanel({
  slot,
  projection,
  dispatchIntent,
  requestDismiss,
}: CornerPanelComponentProps<TuiShellProjection, TuiModuleIntent>) {
  const [draft, setDraft] = useState('');
  const [autoDismissKey, setAutoDismissKey] = useState(false);
  const [showQuickConnect, setShowQuickConnect] = useState(false);
  const [qcHost, setQcHost] = useState('127.0.0.1');
  const [qcPort, setQcPort] = useState('3001');
  const [qcSession, setQcSession] = useState('main');
  const [qcToken, setQcToken] = useState('');

  if (slot === 'tr') {
    return (
      <>
        <div className="zshell-overlay-header">
          <div>
            <div className="zshell-overlay-title">服务器与 tmux 会话</div>
            <div className="zshell-overlay-sub">
              {projection.runtimeMode === 'live'
                ? '管理活跃会话、直连主机或新建 tmux 会话'
                : '点选即切换并自动收起'}
            </div>
          </div>
          <button
            type="button"
            className="zshell-btn"
            style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11.5px' }}
            onClick={() => requestDismiss('manual')}
          >
            收起
          </button>
        </div>

        {projection.liveSessions.length > 0 ? (
          <div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: '6px',
              }}
            >
              <div className="zshell-section-label" style={{ marginBottom: 0 }}>
                实时活跃会话
              </div>
              <button
                type="button"
                className="zshell-btn"
                data-testid="tui-open-tab-manager"
                style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
                onClick={() => {
                  dispatchIntent({ type: 'trigger-tool', tool: 'tab-manager', label: '管理标签' });
                  requestDismiss('commit');
                }}
              >
                管理标签
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {projection.liveSessions.map((item) => {
                const active = projection.activeLiveSessionId === item.sessionId;
                return (
                  <div key={item.sessionId} style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      className="zshell-btn zshell-btn-block"
                      data-testid={`tui-live-session-${item.sessionId}`}
                      data-active={active ? 'true' : 'false'}
                      onClick={() => {
                        dispatchIntent({ type: 'select-live-session', sessionId: item.sessionId });
                        requestDismiss('commit');
                      }}
                    >
                      <span>
                        {item.hostName} / {item.title}
                      </span>
                      <span className="zshell-overlay-sub">{item.status}</span>
                    </button>
                    <button
                      type="button"
                      className="zshell-btn"
                      title="重连会话"
                      onClick={() =>
                        dispatchIntent({ type: 'reconnect-live-session', sessionId: item.sessionId })
                      }
                    >
                      重连
                    </button>
                    <button
                      type="button"
                      className="zshell-btn"
                      title="关闭标签"
                      onClick={() =>
                        dispatchIntent({ type: 'close-live-session', sessionId: item.sessionId })
                      }
                    >
                      关闭
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {projection.canOpenSessionPicker ? (
          <button
            type="button"
            className="zshell-btn zshell-btn-block"
            data-testid="tui-open-session-picker"
            data-active="true"
            onClick={() => {
              dispatchIntent({ type: 'open-session-picker' });
              requestDismiss('commit');
            }}
          >
            <span>+ 浏览 / 新建远端 tmux 会话</span>
            <span className="zshell-overlay-sub">Picker</span>
          </button>
        ) : null}

        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
            <div className="zshell-section-label" style={{ marginBottom: 0 }}>
              真实主机（已保存 / 服务器预设 / Relay）
            </div>
            <button
              type="button"
              className="zshell-btn"
              data-testid="tui-toggle-quick-connect"
              style={{ minHeight: '24px', padding: '1px 8px', fontSize: '11px' }}
              onClick={() => setShowQuickConnect((v) => !v)}
            >
              {showQuickConnect ? '取消' : '+ 直连主机'}
            </button>
          </div>

          {showQuickConnect ? (
            <div
              data-testid="tui-quick-connect-form"
              style={{ display: 'grid', gap: '6px', marginBottom: '8px', padding: '8px', borderRadius: '10px', background: 'var(--zshell-field)', border: '1px solid var(--zshell-border)' }}
            >
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 78px', gap: '6px' }}>
                <input
                  type="text"
                  className="zshell-input"
                  placeholder="主机地址 (如 127.0.0.1)"
                  value={qcHost}
                  onChange={(e) => setQcHost(e.target.value)}
                />
                <input
                  type="text"
                  className="zshell-input"
                  placeholder="端口"
                  value={qcPort}
                  onChange={(e) => setQcPort(e.target.value)}
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                <input
                  type="text"
                  className="zshell-input"
                  placeholder="tmux 会话名 (main)"
                  value={qcSession}
                  onChange={(e) => setQcSession(e.target.value)}
                />
                <input
                  type="password"
                  className="zshell-input"
                  placeholder="Auth Token (可选)"
                  value={qcToken}
                  onChange={(e) => setQcToken(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="zshell-btn"
                data-testid="tui-quick-connect-submit"
                data-active="true"
                onClick={() => {
                  const host = qcHost.trim();
                  if (!host) return;
                  dispatchIntent({
                    type: 'quick-connect',
                    input: {
                      host,
                      port: Number(qcPort) || 3001,
                      sessionName: qcSession.trim() || 'main',
                      authToken: qcToken.trim() || undefined,
                    },
                  });
                  setShowQuickConnect(false);
                  requestDismiss('commit');
                }}
              >
                保存并直连
              </button>
            </div>
          ) : null}

          {projection.liveHosts.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {projection.liveHosts.map((host) => (
                <button
                  key={host.hostId}
                  type="button"
                  className="zshell-btn zshell-btn-block"
                  data-testid={`tui-live-host-${host.hostId}`}
                  onClick={() => {
                    dispatchIntent({ type: 'connect-host', hostId: host.hostId });
                    requestDismiss('commit');
                  }}
                >
                  <span>{host.name}</span>
                  <span className="zshell-overlay-sub">
                    {host.source === 'relay' ? 'Relay · ' : ''}
                    {host.address}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="zshell-overlay-sub" style={{ padding: '4px 2px', lineHeight: 1.5 }}>
              当前浏览器端口暂无已保存主机（不同端口的 localStorage 相互隔离）。点右上「+ 直连主机」可立即连接，或在原端口运行即可自动读取既有主机与 Relay 设备。
            </div>
          )}
        </div>

        {projection.runtimeMode !== 'live' ? (
          <div>
            <div className="zshell-section-label">演示会话（离线可交互）</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {projection.sessions.map((item) => {
                const active =
                  !projection.activeLiveSessionId &&
                  projection.activeServerId === item.serverId &&
                  projection.activeSessionId === item.sessionId;
                return (
                  <button
                    key={`${item.serverId}:${item.sessionId}`}
                    type="button"
                    className="zshell-btn zshell-btn-block"
                    data-testid={`tui-session-${item.sessionId}`}
                    data-active={active ? 'true' : 'false'}
                    onClick={() => {
                      dispatchIntent({
                        type: 'select-session',
                        serverId: item.serverId,
                        sessionId: item.sessionId,
                      });
                      requestDismiss('commit');
                    }}
                  >
                    <span>
                      {item.serverId} / {item.sessionId}
                    </span>
                    <span className="zshell-overlay-sub">{item.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </>
    );
  }

  if (slot === 'bl') {
    const triggerKey = (key: string) => {
      dispatchIntent({ type: 'send-quick-key', key });
      if (autoDismissKey) {
        requestDismiss('commit');
      }
    };

    const triggerTool = (tool: string, label: string, dismiss = false) => {
      dispatchIntent({ type: 'trigger-tool', tool, label });
      if (dismiss) {
        requestDismiss('commit');
      }
    };

    return (
      <div data-testid="tui-quickbar-panel" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div className="zshell-overlay-header">
          <div>
            <div className="zshell-overlay-title">快捷键盘（沿用 v1 完整功能）</div>
            <div className="zshell-overlay-sub">点空白处、按 Esc 或点右侧收起即可隐藏</div>
          </div>
          <div style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
            <button
              type="button"
              className="zshell-btn"
              data-active={autoDismissKey ? 'true' : 'false'}
              style={{ minHeight: '28px', padding: '2px 9px', fontSize: '11.5px' }}
              onClick={() => setAutoDismissKey((v) => !v)}
            >
              {autoDismissKey ? '单按即收' : '连按保持'}
            </button>
            <button
              type="button"
              className="zshell-btn"
              data-testid="tui-quickbar-collapse-btn"
              style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11.5px' }}
              onClick={() => requestDismiss('manual')}
            >
              收起 ▾
            </button>
          </div>
        </div>

        {/* Ergonomic v1-style 2-row layout: Left 3x2 D-Pad + Right 2 scrollable action rows */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'auto 1fr',
            gap: '8px',
            alignItems: 'stretch',
          }}
        >
          {/* Left 3x2 Core D-Pad Cluster */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(40px, 1fr))',
              gap: '5px',
              paddingRight: '8px',
              borderRight: '1px solid var(--zshell-border)',
            }}
          >
            <button
              type="button"
              className="zshell-qkey"
              data-testid="tui-qkey-copy"
              data-active={projection.copyMode ? 'true' : 'false'}
              onClick={() => dispatchIntent({ type: 'toggle-copy-mode' })}
            >
              拷贝
            </button>
            <button
              type="button"
              className="zshell-qkey"
              onClick={() => triggerKey('↑')}
            >
              ↑
            </button>
            <button
              type="button"
              className="zshell-qkey"
              data-active={projection.imeVisible ? 'true' : 'false'}
              onClick={() =>
                dispatchIntent({ type: 'set-ime-visible', visible: !projection.imeVisible })
              }
            >
              键盘
            </button>
            <button
              type="button"
              className="zshell-qkey"
              onClick={() => triggerKey('←')}
            >
              ←
            </button>
            <button
              type="button"
              className="zshell-qkey"
              onClick={() => triggerKey('↓')}
            >
              ↓
            </button>
            <button
              type="button"
              className="zshell-qkey"
              onClick={() => triggerKey('→')}
            >
              →
            </button>
          </div>

          {/* Right 2-Row Scrollable Strips */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 }}>
            {/* Row 1: Keystrokes & Modifiers */}
            <div className="zshell-qstrip">
              {ROW_1_KEYS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="zshell-qkey"
                  data-testid={`tui-qkey-${item.id}`}
                  onClick={() => triggerKey(item.label)}
                >
                  {item.label}
                </button>
              ))}
              {(['ctrl', 'alt'] as const).map((mod) => (
                <button
                  key={mod}
                  type="button"
                  className="zshell-qkey"
                  data-testid={`tui-mod-${mod}`}
                  data-active={projection.activeModifiers.includes(mod) ? 'true' : 'false'}
                  onClick={() => dispatchIntent({ type: 'toggle-modifier', modifier: mod })}
                >
                  {mod.toUpperCase()}
                </button>
              ))}
              <button
                type="button"
                className="zshell-qkey"
                title="自定义快捷键"
                onClick={() => triggerTool('shortcut-editor', '打开自定义快捷键编辑器')}
              >
                +
              </button>
            </div>

            {/* Row 2: Scroll, Clear, Split, File, Image, Sync, Screenshot, Line Numbers, Status */}
            <div className="zshell-qstrip">
              <button
                type="button"
                className="zshell-qkey"
                onClick={() => triggerTool('scroll-up', '向上滚动缓冲区')}
              >
                ↑滚
              </button>
              <button
                type="button"
                className="zshell-qkey"
                onClick={() => triggerTool('scroll-down', '向下滚动缓冲区')}
              >
                ↓滚
              </button>
              <button
                type="button"
                className="zshell-qkey"
                onClick={() => dispatchIntent({ type: 'clear-output' })}
              >
                清屏
              </button>
              <button
                type="button"
                className="zshell-qkey"
                data-testid="tui-qtool-file"
                onClick={() => triggerTool('file-transfer', '打开文件传输抽屉', true)}
              >
                文件
              </button>
              <button
                type="button"
                className="zshell-qkey"
                onClick={() => triggerTool('image-paste', '选择并发送图片', true)}
              >
                图片
              </button>
              <button
                type="button"
                className="zshell-qkey"
                onClick={() => triggerTool('buffer-sync', '强制同步终端缓冲')}
              >
                同步
              </button>
              <button
                type="button"
                className="zshell-qkey"
                data-testid="tui-qtool-screenshot"
                onClick={() => triggerTool('remote-screenshot', '触发远端窗口截图')}
              >
                截图
              </button>
              <button
                type="button"
                className="zshell-qkey"
                data-testid="tui-qtool-line-numbers"
                data-active={projection.showLineNumbers ? 'true' : 'false'}
                onClick={() => dispatchIntent({ type: 'toggle-line-numbers' })}
              >
                行号
              </button>
              <button
                type="button"
                className="zshell-qkey"
                data-testid="tui-qtool-status"
                data-active={projection.showDebugStatus ? 'true' : 'false'}
                onClick={() => dispatchIntent({ type: 'toggle-debug-status' })}
              >
                状态
              </button>
              <button
                type="button"
                className="zshell-qkey"
                onClick={() => triggerTool('schedule', '打开定时任务面板', true)}
              >
                定时
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // slot === 'br'
  const effectiveDraft = projection.runtimeMode === 'live' ? projection.draft : draft;
  const handleDraftChange = (nextValue: string) => {
    setDraft(nextValue);
    if (projection.runtimeMode === 'live' && projection.renderLiveStage) {
      dispatchIntent({ type: 'set-draft', draft: nextValue });
    }
  };
  const handleSubmit = () => {
    const trimmed = effectiveDraft.trim();
    if (!trimmed) return;
    dispatchIntent({ type: 'send-command', command: trimmed });
    setDraft('');
    requestDismiss('commit');
  };

  return (
    <>
      <div className="zshell-overlay-header">
        <div>
          <div className="zshell-overlay-title">命令草稿与输入法条</div>
          <div className="zshell-overlay-sub">提交后立即发送到终端并自动收起</div>
        </div>
        <button
          type="button"
          className="zshell-btn"
          style={{ minHeight: '28px', padding: '2px 10px', fontSize: '11.5px' }}
          onClick={() => requestDismiss('manual')}
        >
          收起
        </button>
      </div>

      <input
        type="text"
        className="zshell-input"
        data-testid="tui-command-input"
        placeholder="输入命令（例如 ls -la 或 claude）"
        value={effectiveDraft}
        onChange={(event) => handleDraftChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            handleSubmit();
          }
        }}
      />

      <div className="zshell-chip-grid" style={{ justifyContent: 'space-between' }}>
        <button
          type="button"
          className="zshell-btn"
          data-active={projection.imeVisible ? 'true' : 'false'}
          onClick={() =>
            dispatchIntent({ type: 'set-ime-visible', visible: !projection.imeVisible })
          }
        >
          {projection.imeVisible ? '模拟键盘已展开' : '展开模拟键盘'}
        </button>
        <button
          type="button"
          className="zshell-btn"
          data-testid="tui-send-command-btn"
          data-active="true"
          onClick={handleSubmit}
        >
          发送执行
        </button>
      </div>
    </>
  );
}
