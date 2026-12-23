// @policy-table
import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import type { RemoteWindowUnlockRequestPayload, RemoteWindowUnlockResponsePayload } from '../../lib/types';
import { styles } from './remote-window-overlay-styles';

export interface RemoteWindowHostUnlockState {
  supported: boolean;
  hasSavedCredential: boolean;
  autoUnlockEnabled: boolean;
  username: string;
  message: string;
  pending: boolean;
  feedback: string | null;
}

export function extractRemoteWindowUnlockPromptFromError(
  error: unknown,
): Omit<RemoteWindowHostUnlockState, 'pending' | 'feedback'> | null {
return (!error || typeof error !== 'object') ? (() => { return null; })() : (() => {
const err = error as {
    name?: unknown;
    message?: unknown;
    unlockSupported?: unknown;
    hasSavedCredential?: unknown;
    autoUnlockEnabled?: unknown;
    username?: unknown;
  };
return (err.name !== 'WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE') ? (() => {
    return null;
  })() : (() => {
return {
    supported: err.unlockSupported !== false,
    hasSavedCredential: Boolean(err.hasSavedCredential),
    autoUnlockEnabled: Boolean(err.autoUnlockEnabled),
    username: typeof err.username === 'string' ? err.username : '',
    message: typeof err.message === 'string' && err.message ? err.message : 'Windows 当前已锁屏或未登录交互桌面',
  };
})();
})();
}

export function useRemoteWindowHostUnlock({
  activeSessionId,
  phase,
  unlockRemoteHost,
  onRetryFailedStream,
  onReopenPicker,
}: {
  activeSessionId?: string | null;
  phase: string;
  unlockRemoteHost?: (
    sessionId: string,
    request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>,
  ) => Promise<RemoteWindowUnlockResponsePayload>;
  onRetryFailedStream: () => void;
  onReopenPicker: () => void;
}) {
  const [hostUnlockPrompt, setHostUnlockPrompt] = useState<RemoteWindowHostUnlockState | null>(null);
  const handleUnlockRequired = useCallback((next: Omit<RemoteWindowHostUnlockState, 'pending' | 'feedback'>) => {
    setHostUnlockPrompt((current) => ({ ...next, pending: false, feedback: current?.feedback ?? null }));
  }, []);
  const clearHostUnlockPrompt = useCallback(() => setHostUnlockPrompt(null), []);
  useEffect(() => { setHostUnlockPrompt(null); }, [activeSessionId]);

  const handleSubmitHostUnlock = useCallback(async (request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>) => {
const sessionId = activeSessionId?.trim();
return (!sessionId || !unlockRemoteHost) ? (() => { return; })() : (async () => {
setHostUnlockPrompt((current) => (current ? { ...current, pending: true, feedback: null } : current));
try {
      const resp = await unlockRemoteHost(sessionId, request);
      for (let __policyOnce1 = (resp.ok && resp.unlocked) ? 1 : 0; __policyOnce1-- > 0;) {
        setHostUnlockPrompt(null);
        ((phase === 'targetLocked') ? (() => { onRetryFailedStream(); })() : (() => { onReopenPicker(); })());
        return;
      }
      setHostUnlockPrompt((current) => ({
        supported: current?.supported ?? true,
        hasSavedCredential: resp.hasSavedCredential,
        autoUnlockEnabled: resp.autoUnlockEnabled,
        username: resp.username || current?.username || '',
        message: current?.message || 'Windows 当前已锁屏或未登录交互桌面',
        pending: false,
        feedback: resp.message || '解锁未完成，请检查密码',
      }));
    } catch (error) {
      setHostUnlockPrompt((current) => (current ? {
        ...current,
        pending: false,
        feedback: error instanceof Error ? error.message : String(error),
      } : current));
    }
})();
}, [activeSessionId, onReopenPicker, onRetryFailedStream, phase, unlockRemoteHost]);

  const handleClearSavedHostUnlock = useCallback(() => {
    void handleSubmitHostUnlock({ clearSaved: true });
  }, [handleSubmitHostUnlock]);

  return {
    hostUnlockPrompt,
    handleUnlockRequired,
    clearHostUnlockPrompt,
    unlockOverlayProps: unlockRemoteHost ? {
      hostUnlockPrompt,
      onSubmitHostUnlock: (req: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>) => {
        void handleSubmitHostUnlock(req);
      },
      onClearSavedHostUnlock: handleClearSavedHostUnlock,
    } : {},
  };
}

const stopSurfaceInput = (event: SyntheticEvent) => event.stopPropagation();

export interface RemoteWindowHostUnlockCardProps {
  prompt: RemoteWindowHostUnlockState;
  onSubmit: (request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>) => void;
  onClearSaved?: () => void;
}

export function RemoteWindowHostUnlockCard({
  prompt,
  onSubmit,
  onClearSaved,
}: RemoteWindowHostUnlockCardProps) {
const [password, setPassword] = useState('');
const [remember, setRemember] = useState(true);
return (!prompt.supported) ? (() => {
    return null;
  })() : (() => {
return (
    <form
      data-testid="remote-window-unlock-card"
      onPointerDown={stopSurfaceInput}
      onPointerUp={stopSurfaceInput}
      onPointerMove={stopSurfaceInput}
      onKeyDown={stopSurfaceInput}
      onKeyUp={stopSurfaceInput}
      onSubmit={(event) => {
event.preventDefault();
return (!password.trim() && !prompt.hasSavedCredential) ? (() => { return; })() : (() => {
onSubmit({
          ...(password.trim() ? { password } : {}),
          remember,
          autoUnlock: remember,
        });
})();
}}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        width: 'min(100%, 300px)',
        padding: 12,
        borderRadius: 10,
        background: 'rgba(15, 23, 42, 0.92)',
        border: '1px solid rgba(148, 163, 184, 0.28)',
        color: '#f3f6fb',
        position: 'relative',
        zIndex: 4,
        textAlign: 'left',
      }}
    >
      <div style={{ fontSize: 12, color: '#cbd5e1' }}>
        {prompt.username ? `账户：${prompt.username}` : '输入 Windows 登录密码进行远程解锁'}
      </div>
      <input
        type="password"
        data-testid="remote-window-unlock-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        placeholder={prompt.hasSavedCredential ? '已记住密码（可留空直接解锁）' : '输入 Windows 登录密码'}
        disabled={prompt.pending}
        style={{
          width: '100%',
          boxSizing: 'border-box',
          padding: '8px 10px',
          borderRadius: 6,
          border: '1px solid rgba(148, 163, 184, 0.35)',
          background: 'rgba(2, 6, 23, 0.85)',
          color: '#f8fafc',
          fontSize: 13,
        }}
      />
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#e2e8f0' }}>
        <input
          type="checkbox"
          data-testid="remote-window-unlock-remember"
          checked={remember}
          onChange={(event) => setRemember(event.target.checked)}
          disabled={prompt.pending}
        />
        <span>记住密码并自动解锁</span>
      </label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="submit"
          data-testid="remote-window-unlock-submit"
          disabled={prompt.pending || (!password.trim() && !prompt.hasSavedCredential)}
          className="stream-action"
          style={{ ...styles.headerButton, flex: 1, justifyContent: 'center' }}
        >
          {prompt.pending
            ? '正在解锁…'
            : (!password.trim() && prompt.hasSavedCredential ? '使用已保存密码解锁' : '解锁 Windows')}
        </button>
        {prompt.hasSavedCredential && onClearSaved ? (
          <button
            type="button"
            data-testid="remote-window-unlock-clear"
            disabled={prompt.pending}
            onClick={onClearSaved}
            className="stream-action"
            style={styles.headerButton}
          >
            清除已保存密码
          </button>
        ) : null}
      </div>
      {prompt.feedback ? (
        <div data-testid="remote-window-unlock-feedback" style={{ fontSize: 12, color: '#fca5a5' }}>
          {prompt.feedback}
        </div>
      ) : null}
    </form>
  );
})();
}
