import { useState } from 'react';
import type {
  CornerPanelComponentProps,
  StageComponentProps,
} from '../../lib/shell-skeleton';
import type { TuiModuleIntent, TuiShellProjection } from './manifest';

export function MockTuiStage({
  projection,
}: StageComponentProps<TuiShellProjection, TuiModuleIntent>) {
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
        <span style={{ color: '#38d47d' }}>MOCK TUI · 0px 常驻栏</span>
      </div>

      {projection.lines.map((line, index) => (
        <div
          key={`${index}-${line.slice(0, 16)}`}
          style={{
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            color: line.startsWith('$ ')
              ? '#38d47d'
              : line.startsWith('[key]')
                ? '#58a6ff'
                : '#dbe6f5',
          }}
        >
          {line}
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

export function MockTuiCornerPanel({
  slot,
  projection,
  dispatchIntent,
  requestDismiss,
}: CornerPanelComponentProps<TuiShellProjection, TuiModuleIntent>) {
  const [draft, setDraft] = useState('');

  if (slot === 'tr') {
    return (
      <>
        <div className="zshell-overlay-header">
          <div>
            <div className="zshell-overlay-title">服务器与 tmux 会话</div>
            <div className="zshell-overlay-sub">点选即切换并自动收起</div>
          </div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {projection.sessions.map((item) => {
            const active =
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
      </>
    );
  }

  if (slot === 'bl') {
    const modifiers: readonly ('ctrl' | 'alt' | 'shift')[] = ['ctrl', 'alt', 'shift'];
    const quickKeys = ['ESC', 'TAB', 'Ctrl+C', '↑', '↓', 'tmux split'];
    const snippets = ['git status -sb', 'pnpm test:v1-modular-shell', 'htop'];

    return (
      <>
        <div className="zshell-overlay-header">
          <div>
            <div className="zshell-overlay-title">终端快捷动作</div>
            <div className="zshell-overlay-sub">修饰键、功能键与常用片段</div>
          </div>
        </div>

        <div>
          <div className="zshell-section-label">锁存修饰键</div>
          <div className="zshell-chip-grid">
            {modifiers.map((mod) => (
              <button
                key={mod}
                type="button"
                className="zshell-btn"
                data-testid={`tui-mod-${mod}`}
                data-active={projection.activeModifiers.includes(mod) ? 'true' : 'false'}
                onClick={() => dispatchIntent({ type: 'toggle-modifier', modifier: mod })}
              >
                {mod.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div>
          <div className="zshell-section-label">快捷按键</div>
          <div className="zshell-chip-grid">
            {quickKeys.map((key) => (
              <button
                key={key}
                type="button"
                className="zshell-btn"
                onClick={() => dispatchIntent({ type: 'send-quick-key', key })}
              >
                {key}
              </button>
            ))}
            <button
              type="button"
              className="zshell-btn"
              onClick={() => dispatchIntent({ type: 'clear-output' })}
            >
              清屏
            </button>
          </div>
        </div>

        <div>
          <div className="zshell-section-label">一键命令片段</div>
          <div className="zshell-chip-grid">
            {snippets.map((cmd) => (
              <button
                key={cmd}
                type="button"
                className="zshell-btn"
                onClick={() => {
                  dispatchIntent({ type: 'send-command', command: cmd });
                  requestDismiss('commit');
                }}
              >
                {cmd}
              </button>
            ))}
          </div>
        </div>
      </>
    );
  }

  // slot === 'br'
  const handleSubmit = () => {
    const trimmed = draft.trim();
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
      </div>

      <input
        type="text"
        className="zshell-input"
        data-testid="tui-command-input"
        placeholder="输入命令（例如 ls -la 或 claude）"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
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
