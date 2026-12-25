// @policy-table
import { useCallback, useEffect, useState, type SyntheticEvent } from 'react';
import type { RemoteWindowUnlockLockState, RemoteWindowUnlockMethod } from '@zterm/shared';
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
  lockState?: RemoteWindowUnlockLockState;
  unlockMethodsSupported?: RemoteWindowUnlockMethod[];
  consecutiveFailures?: number;
  maxAttemptsBeforeCircuitBreak?: number;
  cooldownUntilMs?: number;
  circuitBroken?: boolean;
}

const LOCK_STATE_META: Readonly<Record<RemoteWindowUnlockLockState, { label: string; color: string; bg: string }>> = Object.freeze({
  unlocked: { label: '已解锁', color: '#86efac', bg: 'rgba(34, 197, 94, 0.2)' },
  'locked-afu': { label: '已锁屏（AFU）', color: '#fde68a', bg: 'rgba(245, 158, 11, 0.2)' },
  'locked-bfu': { label: '重启未首解（BFU）', color: '#fca5a5', bg: 'rgba(239, 68, 68, 0.22)' },
  'screen-off': { label: '屏幕已熄灭', color: '#bae6fd', bg: 'rgba(56, 189, 248, 0.2)' },
});

const UNLOCK_METHOD_LABELS: Readonly<Record<RemoteWindowUnlockMethod, string>> = Object.freeze({
  pin: 'PIN',
  password: '密码',
  pattern: '图案',
  swipe: '上滑',
});

const PATTERN_NODE_INDICES: readonly number[] = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8]);

const SECRET_INPUT_METHOD_TABLE: Readonly<Record<RemoteWindowUnlockMethod, boolean>> = Object.freeze({
  pin: true,
  password: true,
  pattern: false,
  swipe: false,
});

function pickFirstSupportedMethod(methods: readonly RemoteWindowUnlockMethod[]): RemoteWindowUnlockMethod {
  return methods[0] ?? 'pin';
}

function canSubmitAndroidUnlock(params: {
  circuitBroken: boolean;
  pending: boolean;
  method: RemoteWindowUnlockMethod;
  secret: string;
  patternPath: readonly number[];
  hasSavedCredential: boolean;
}): boolean {
  const readyByMethod = params.method === 'swipe'
    ? true
    : params.method === 'pattern'
      ? params.patternPath.length >= 4 || params.hasSavedCredential
      : Boolean(params.secret.trim()) || params.hasSavedCredential;
  return !params.circuitBroken && !params.pending && readyByMethod;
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
    lockState?: unknown;
    unlockMethodsSupported?: unknown;
    consecutiveFailures?: unknown;
    maxAttemptsBeforeCircuitBreak?: unknown;
    cooldownUntilMs?: unknown;
    circuitBroken?: unknown;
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
    ...(typeof err.lockState === 'string' ? { lockState: err.lockState as RemoteWindowUnlockLockState } : {}),
    ...(Array.isArray(err.unlockMethodsSupported) ? { unlockMethodsSupported: err.unlockMethodsSupported as RemoteWindowUnlockMethod[] } : {}),
    ...(typeof err.consecutiveFailures === 'number' ? { consecutiveFailures: err.consecutiveFailures } : {}),
    ...(typeof err.maxAttemptsBeforeCircuitBreak === 'number' ? { maxAttemptsBeforeCircuitBreak: err.maxAttemptsBeforeCircuitBreak } : {}),
    ...(typeof err.cooldownUntilMs === 'number' ? { cooldownUntilMs: err.cooldownUntilMs } : {}),
    ...(typeof err.circuitBroken === 'boolean' ? { circuitBroken: err.circuitBroken } : {}),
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
        ...(current?.lockState ? { lockState: current.lockState } : {}),
        ...(current?.unlockMethodsSupported ? { unlockMethodsSupported: current.unlockMethodsSupported } : {}),
        ...(typeof current?.consecutiveFailures === 'number' ? { consecutiveFailures: current.consecutiveFailures } : {}),
        ...(typeof current?.maxAttemptsBeforeCircuitBreak === 'number' ? { maxAttemptsBeforeCircuitBreak: current.maxAttemptsBeforeCircuitBreak } : {}),
        ...(typeof current?.cooldownUntilMs === 'number' ? { cooldownUntilMs: current.cooldownUntilMs } : {}),
        ...(typeof current?.circuitBroken === 'boolean' ? { circuitBroken: current.circuitBroken } : {}),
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
const supportedMethods = prompt.unlockMethodsSupported ?? [];
const isAndroidMode = supportedMethods.length > 0;
const [password, setPassword] = useState('');
const [remember, setRemember] = useState(!isAndroidMode);
const [selectedMethod, setSelectedMethod] = useState<RemoteWindowUnlockMethod>(() => pickFirstSupportedMethod(supportedMethods));
const [patternPath, setPatternPath] = useState<number[]>([]);
const activeMethod = supportedMethods.includes(selectedMethod) ? selectedMethod : pickFirstSupportedMethod(supportedMethods);
const circuitBroken = Boolean(prompt.circuitBroken);
const lockStateMeta = prompt.lockState ? LOCK_STATE_META[prompt.lockState] : null;
const maxAttempts = prompt.maxAttemptsBeforeCircuitBreak ?? 3;
const failures = prompt.consecutiveFailures ?? 0;
const canSubmitAndroid = canSubmitAndroidUnlock({
  circuitBroken,
  pending: prompt.pending,
  method: activeMethod,
  secret: password,
  patternPath,
  hasSavedCredential: prompt.hasSavedCredential,
});
const canSubmitWindows = !prompt.pending && !circuitBroken && (Boolean(password.trim()) || prompt.hasSavedCredential);
const canSubmit = isAndroidMode ? canSubmitAndroid : canSubmitWindows;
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
return (!canSubmit) ? (() => { return; })() : (() => {
onSubmit(isAndroidMode ? {
          unlockMethod: activeMethod,
          ...(SECRET_INPUT_METHOD_TABLE[activeMethod] && password.trim() ? { password } : {}),
          ...(activeMethod === 'pattern' && patternPath.length > 0 ? { patternPath } : {}),
          remember,
          autoUnlock: remember,
        } : {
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
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 12, color: '#cbd5e1' }}>
          {prompt.username ? `账户：${prompt.username}` : isAndroidMode ? 'Android 远程解锁' : '输入 Windows 登录密码进行远程解锁'}
        </div>
        {lockStateMeta ? (
          <span
            data-testid="remote-window-unlock-lock-state"
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: '1px 6px',
              borderRadius: 999,
              color: lockStateMeta.color,
              background: lockStateMeta.bg,
            }}
          >
            {lockStateMeta.label}
          </span>
        ) : null}
      </div>
      {circuitBroken ? (
        <div
          data-testid="remote-window-unlock-circuit-banner"
          role="alert"
          style={{
            padding: '6px 8px',
            borderRadius: 6,
            background: 'rgba(239, 68, 68, 0.18)',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            color: '#fecaca',
            fontSize: 12,
            lineHeight: 1.4,
          }}
        >
          连续失败已达上限（{failures}/{maxAttempts}），已熔断锁定。请在本机物理成功解锁后再试。
        </div>
      ) : null}
      {isAndroidMode ? (
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {supportedMethods.map((method) => (
            <button
              key={method}
              type="button"
              data-testid={`remote-window-unlock-method-${method}`}
              aria-pressed={activeMethod === method}
              disabled={prompt.pending || circuitBroken}
              onClick={() => {
                setSelectedMethod(method);
                setPatternPath([]);
              }}
              style={{
                flex: '1 1 auto',
                padding: '4px 8px',
                borderRadius: 6,
                border: activeMethod === method ? '1px solid rgba(56, 189, 248, 0.7)' : '1px solid rgba(148, 163, 184, 0.3)',
                background: activeMethod === method ? 'rgba(56, 189, 248, 0.22)' : 'rgba(2, 6, 23, 0.7)',
                color: '#f8fafc',
                fontSize: 12,
                fontWeight: 600,
                cursor: prompt.pending || circuitBroken ? 'not-allowed' : 'pointer',
              }}
            >
              {UNLOCK_METHOD_LABELS[method]}
            </button>
          ))}
        </div>
      ) : null}
      {(!isAndroidMode || SECRET_INPUT_METHOD_TABLE[activeMethod]) ? (
        <input
          type="password"
          inputMode={isAndroidMode && activeMethod === 'pin' ? 'numeric' : undefined}
          data-testid="remote-window-unlock-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder={prompt.hasSavedCredential
            ? '已记住凭据（可留空直接解锁）'
            : isAndroidMode
              ? `输入 Android ${UNLOCK_METHOD_LABELS[activeMethod]}`
              : '输入 Windows 登录密码'}
          disabled={prompt.pending || circuitBroken}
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
      ) : null}
      {isAndroidMode && activeMethod === 'pattern' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div
            data-testid="remote-window-unlock-pattern-grid"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, maxWidth: 180, margin: '0 auto' }}
          >
            {PATTERN_NODE_INDICES.map((node) => {
              const order = patternPath.indexOf(node);
              const selected = order >= 0;
              return (
                <button
                  key={node}
                  type="button"
                  data-testid={`remote-window-unlock-pattern-node-${node}`}
                  aria-pressed={selected}
                  disabled={prompt.pending || circuitBroken}
                  onClick={() => {
                    setPatternPath((current) => (current.includes(node) ? current : [...current, node]));
                  }}
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 999,
                    border: selected ? '2px solid #38bdf8' : '1px solid rgba(148, 163, 184, 0.4)',
                    background: selected ? 'rgba(56, 189, 248, 0.28)' : 'rgba(2, 6, 23, 0.8)',
                    color: '#f8fafc',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: prompt.pending || circuitBroken ? 'not-allowed' : 'pointer',
                  }}
                >
                  {selected ? order + 1 : '•'}
                </button>
              );
            })}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: '#94a3b8' }}>
            <span>已选 {patternPath.length} 个点（至少 4 个）</span>
            <button
              type="button"
              data-testid="remote-window-unlock-pattern-clear"
              disabled={prompt.pending || circuitBroken || patternPath.length === 0}
              onClick={() => setPatternPath([])}
              style={{ background: 'transparent', border: 'none', color: '#38bdf8', fontSize: 11, cursor: 'pointer' }}
            >
              清空图案
            </button>
          </div>
        </div>
      ) : null}
      <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#e2e8f0' }}>
        <input
          type="checkbox"
          data-testid="remote-window-unlock-remember"
          checked={remember}
          onChange={(event) => setRemember(event.target.checked)}
          disabled={prompt.pending || circuitBroken}
        />
        <span>{isAndroidMode ? '记住凭据（Android Keystore 加密）' : '记住密码并自动解锁'}</span>
      </label>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button
          type="submit"
          data-testid="remote-window-unlock-submit"
          disabled={!canSubmit}
          className="stream-action"
          style={{ ...styles.headerButton, flex: 1, justifyContent: 'center' }}
        >
          {prompt.pending
            ? '正在解锁…'
            : circuitBroken
              ? '已熔断锁定'
              : isAndroidMode
                ? `解锁 Android（${UNLOCK_METHOD_LABELS[activeMethod]}）`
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
            {isAndroidMode ? '清除已保存凭据' : '清除已保存密码'}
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
