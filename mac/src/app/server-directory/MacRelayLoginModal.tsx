import { useEffect, useState } from 'react';
import {
  DEFAULT_MAC_RELAY_BASE_URL,
  type MacRelayAccountState,
} from './MacRelayAccount';

interface MacRelayLoginModalProps {
  open: boolean;
  account: MacRelayAccountState | null;
  onClose: () => void;
  onLogin: (input: { relayBaseUrl: string; username: string; password: string; mode?: 'login' | 'register' }) => Promise<void>;
  onRefresh: () => Promise<void>;
  onLogout: () => void;
}

export function MacRelayLoginModal({
  open,
  account,
  onClose,
  onLogin,
  onRefresh,
  onLogout,
}: MacRelayLoginModalProps) {
const [relayBaseUrl, setRelayBaseUrl] = useState(
    () => account?.relayBaseUrl || DEFAULT_MAC_RELAY_BASE_URL,
  );
const [username, setUsername] = useState(() => account?.username || '');
const [password, setPassword] = useState('');
const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
const [busy, setBusy] = useState(false);
const [error, setError] = useState('');
useEffect(() => {
if ((!open)) return undefined;
const onKeyDown = (event: KeyboardEvent) => {
            if ((event.key === 'Escape')) onClose();
    };
window.addEventListener('keydown', onKeyDown);
return () => window.removeEventListener('keydown', onKeyDown);
}, [open, onClose]);
return (!open) ? (null) : ((
    <div
      data-testid="mac-relay-login-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1500,
        background: 'rgba(15, 23, 42, 0.45)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 400,
          background: 'var(--shell-panelSurface)',
          color: 'var(--shell-panelText)',
          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
          borderRadius: 12,
          padding: 18,
          boxShadow: '0 20px 50px rgba(0,0,0,0.35)',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <strong>{account ? `ZTerm 账号：${account.username}` : (authMode === 'register' ? '注册 ZTerm 账号' : '登录 ZTerm 账号')}</strong>
          <button type="button" className="mac-secondary-button" onClick={onClose}>
            关闭
          </button>
        </div>

        {account ? (
          <>
            <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>
              服务器：{account.relayBaseUrl}
              <br />
              已同步设备数：{account.directory?.devices.filter((d) => d.daemon).length ?? 0}
            </div>
            {error ? <div style={{ color: '#ef4444', fontSize: 12 }}>{error}</div> : null}
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mac-primary-button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError('');
                  try {
                    await onRefresh();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : '刷新失败');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? '同步中…' : '刷新设备列表'}
              </button>
              <button
                type="button"
                className="mac-secondary-button"
                disabled={busy}
                onClick={() => {
                  onLogout();
                  onClose();
                }}
              >
                退出登录
              </button>
            </div>
          </>
        ) : (
          <form
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            onSubmit={async (e) => {
e.preventDefault();
if ((!username.trim() || !password)) {
setError('请输入账号和密码');
return;
}
return (async () => {
setBusy(true);
setError('');
try {
                await onLogin({ relayBaseUrl, username, password, mode: authMode });
                setPassword('');
                onClose();
              } catch (err) {
                setError(err instanceof Error ? err.message : (authMode === 'register' ? '注册失败' : '登录失败'));
              } finally {
                setBusy(false);
              }
})();
}}
          >
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <button
                type="button"
                className={authMode === 'login' ? 'mac-primary-button' : 'mac-secondary-button'}
                onClick={() => { setAuthMode('login'); setError(''); }}
                style={{ minHeight: 30, fontSize: 12 }}
              >
                账号登录
              </button>
              <button
                type="button"
                className={authMode === 'register' ? 'mac-primary-button' : 'mac-secondary-button'}
                onClick={() => { setAuthMode('register'); setError(''); }}
                style={{ minHeight: 30, fontSize: 12 }}
              >
                注册新账号
              </button>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span>账号</span>
              <input
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="输入用户名"
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  background: 'var(--shell-panelBg)',
                  color: 'var(--shell-panelText)',
                  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)',
                }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span>密码</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入密码"
                style={{
                  padding: '7px 10px',
                  borderRadius: 8,
                  background: 'var(--shell-panelBg)',
                  color: 'var(--shell-panelText)',
                  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)',
                }}
              />
            </label>
            <details style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>
              <summary style={{ cursor: 'pointer', userSelect: 'none', padding: '2px 0' }}>高级选项</summary>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 6, color: 'var(--shell-panelText)' }}>
                <span>自定义 Relay 地址</span>
                <input
                  value={relayBaseUrl}
                  onChange={(e) => setRelayBaseUrl(e.target.value)}
                  placeholder="https://relay.example.com"
                  style={{
                    padding: '7px 10px',
                    borderRadius: 8,
                    background: 'var(--shell-panelBg)',
                    color: 'var(--shell-panelText)',
                    border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 42%, transparent)',
                  }}
                />
              </label>
            </details>
            {error ? <div style={{ color: '#ef4444', fontSize: 12 }}>{error}</div> : null}
            <button type="submit" className="mac-primary-button" disabled={busy}>
              {busy
                ? (authMode === 'register' ? '注册中…' : '登录中…')
                : (authMode === 'register' ? '注册并同步设备' : '登录并同步设备')}
            </button>
          </form>
        )}
      </div>
    </div>
  ));
}
