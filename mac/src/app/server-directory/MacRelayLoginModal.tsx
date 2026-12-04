import { useState } from 'react';
import {
  DEFAULT_MAC_RELAY_BASE_URL,
  type MacRelayAccountState,
} from './MacRelayAccount';

interface MacRelayLoginModalProps {
  open: boolean;
  account: MacRelayAccountState | null;
  onClose: () => void;
  onLogin: (input: { relayBaseUrl: string; username: string; password: string }) => Promise<void>;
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!open) {
    return null;
  }

  return (
    <div
      data-testid="mac-relay-login-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: 'rgba(8, 12, 20, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        style={{
          width: 380,
          background: '#111827',
          color: '#f3f4f6',
          border: '1px solid rgba(255,255,255,0.14)',
          borderRadius: 12,
          padding: 18,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <strong>{account ? `Relay 账号：${account.username}` : '登录 ZTerm 账号'}</strong>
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
              if (!username.trim() || !password) {
                setError('请输入账号和密码');
                return;
              }
              setBusy(true);
              setError('');
              try {
                await onLogin({ relayBaseUrl, username, password });
                setPassword('');
                onClose();
              } catch (err) {
                setError(err instanceof Error ? err.message : '登录失败');
              } finally {
                setBusy(false);
              }
            }}
          >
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
              {busy ? '登录中…' : '登录并同步设备'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
