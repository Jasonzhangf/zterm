// @policy-table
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
return (!open) ? (() => { return undefined; })() : (() => {
const onKeyDown = (event: KeyboardEvent) => {
      ((event.key === 'Escape') ? (() => {
        onClose();
      })() : undefined);
    };
window.addEventListener('keydown', onKeyDown);
return () => window.removeEventListener('keydown', onKeyDown);
})();
}, [open, onClose]);
return (!open) ? (() => {
    return null;
  })() : (() => {
return (
    <div
      data-testid="mac-relay-login-modal"
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1500,
        background: 'rgba(8, 12, 20, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 400,
          background: '#111827',
          color: '#f3f4f6',
          border: '1px solid rgba(255,255,255,0.16)',
          borderRadius: 12,
          padding: 18,
          boxShadow: '0 20px 50px rgba(0,0,0,0.65)',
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
            <div style={{ fontSize: 12, opacity: 0.8 }}>
              服务器：{account.relayBaseUrl}
              <br />
              已同步设备数：{account.directory?.devices.filter((d) => d.daemon).length ?? 0}
            </div>
            {error ? <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div> : null}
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
return (!username.trim() || !password) ? (() => {
                setError('请输入账号和密码');
                return;
              })() : (async () => {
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
              <span>Relay 地址</span>
              <input
                value={relayBaseUrl}
                onChange={(e) => setRelayBaseUrl(e.target.value)}
                style={{ padding: '6px 8px', borderRadius: 6, background: '#1f2937', color: '#f3f4f6', border: '1px solid #374151' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span>账号</span>
              <input
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如 jason"
                style={{ padding: '6px 8px', borderRadius: 6, background: '#1f2937', color: '#f3f4f6', border: '1px solid #374151' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}>
              <span>密码</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                style={{ padding: '6px 8px', borderRadius: 6, background: '#1f2937', color: '#f3f4f6', border: '1px solid #374151' }}
              />
            </label>
            {error ? <div style={{ color: '#f87171', fontSize: 12 }}>{error}</div> : null}
            <button type="submit" className="mac-primary-button" disabled={busy}>
              {busy
                ? (authMode === 'register' ? '注册中…' : '登录中…')
                : (authMode === 'register' ? '注册并同步设备' : '登录并同步设备')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
})();
}
