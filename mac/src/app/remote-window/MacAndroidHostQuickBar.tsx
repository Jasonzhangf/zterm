import {
  ANDROID_HOST_QUICK_ACTIONS,
  buildVirtualPinchPointerEvents,
  isAndroidRemoteTarget,
  type AndroidHostQuickActionGroup,
  type RemoteWindowAndroidAction,
  type RemoteWindowInputEventPayload,
  type RemoteWindowStreamTargetManifest,
  type RemoteWindowUnlockLockState,
  type RemoteWindowUnlockMethod,
} from '@zterm/shared';
import { useState, type CSSProperties, type WheelEvent as ReactWheelEvent } from 'react';

export interface MacAndroidHostQuickBarProps {
  disabled?: boolean;
  privacyScreenOffSupported?: boolean;
  privacyScreenOffActive?: boolean;
  privacyMode?: 'power-off' | 'dim' | 'none';
  onSendAndroidAction: (action: RemoteWindowAndroidAction) => void;
  onTogglePrivacyScreenOff: () => void;
  onOpenUnlockCard: () => void;
}

export interface MacAndroidPrivacyStatePayload {
  readonly supported?: boolean;
  readonly active?: boolean;
  readonly mode?: 'power-off' | 'dim' | 'none';
}

export interface MacAndroidPrivacyStateSetters {
  readonly setSupported: (value: boolean) => void;
  readonly setActive: (value: boolean) => void;
  readonly setMode?: (value: 'power-off' | 'dim' | 'none') => void;
}

export interface MacAndroidUnlockStatus {
  readonly lockState?: RemoteWindowUnlockLockState;
  readonly unlockMethodsSupported?: readonly RemoteWindowUnlockMethod[];
  readonly consecutiveFailures?: number;
  readonly maxAttemptsBeforeCircuitBreak?: number;
  readonly cooldownUntilMs?: number;
  readonly circuitBroken?: boolean;
  readonly hasSavedCredential?: boolean;
  readonly feedback?: string;
}

export interface MacAndroidWheelContext {
  readonly isAndroidTarget: boolean;
  readonly streaming: boolean;
  readonly client: {
    sendInput: (event: RemoteWindowInputEventPayload['event'], lane: 'continuous' | 'reliable') => void;
  } | null;
  readonly videoEl: HTMLVideoElement | null;
  readonly surfaceEl: HTMLDivElement | null;
  readonly surfaceBounds: { readonly width: number; readonly height: number };
}

export interface MacAndroidUnlockTransport {
  sendRawJson: (msg: Record<string, unknown>) => boolean | void;
}

export interface MacAndroidHostStageOverlayProps {
  readonly disabled: boolean;
  readonly privacyScreenOffSupported: boolean;
  readonly privacyScreenOffActive: boolean;
  readonly privacyMode?: 'power-off' | 'dim' | 'none';
  readonly transport: MacAndroidUnlockTransport | null;
  readonly unlockOpen: boolean;
  readonly unlockStatus?: MacAndroidUnlockStatus | null;
  readonly onUnlockOpenChange: (open: boolean) => void;
  readonly onSendAndroidAction: (action: RemoteWindowAndroidAction) => void;
  readonly onTogglePrivacyScreenOff: () => void;
}

export type MacAndroidUnlockMethod = RemoteWindowUnlockMethod;

const ACTION_GROUP_ORDER: readonly AndroidHostQuickActionGroup[] = Object.freeze([
  'nav',
  'system',
  'device',
]);

const PATTERN_DOTS: readonly number[] = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8]);

const DEFAULT_UNLOCK_METHODS: readonly MacAndroidUnlockMethod[] = Object.freeze([
  'pin',
  'password',
  'pattern',
  'swipe',
]);

const UNLOCK_METHOD_LABEL_TABLE: Readonly<Record<MacAndroidUnlockMethod, string>> = Object.freeze({
  pin: 'PIN 码',
  password: '密码',
  pattern: '图案路径',
  swipe: '仅滑动解锁',
});

const LOCK_STATE_META_TABLE: Readonly<Record<RemoteWindowUnlockLockState, {
  readonly label: string;
  readonly background: string;
  readonly color: string;
  readonly border: string;
}>> = Object.freeze({
  unlocked: Object.freeze({
    label: '已解锁',
    background: 'rgba(22, 163, 74, 0.22)',
    color: '#86efac',
    border: 'rgba(34, 197, 94, 0.45)',
  }),
  'locked-afu': Object.freeze({
    label: '已锁定 (AFU)',
    background: 'rgba(234, 179, 8, 0.22)',
    color: '#fde047',
    border: 'rgba(234, 179, 8, 0.45)',
  }),
  'locked-bfu': Object.freeze({
    label: '加密锁定 (BFU)',
    background: 'rgba(239, 68, 68, 0.24)',
    color: '#fca5a5',
    border: 'rgba(239, 68, 68, 0.5)',
  }),
  'screen-off': Object.freeze({
    label: '屏幕已熄灭',
    background: 'rgba(100, 116, 139, 0.24)',
    color: '#cbd5e1',
    border: 'rgba(148, 163, 184, 0.45)',
  }),
});

const CONTAINER_STYLE: CSSProperties = {
  position: 'absolute',
  bottom: 52,
  left: '50%',
  transform: 'translateX(-50%)',
  zIndex: 18,
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  justifyContent: 'center',
  gap: 4,
  maxWidth: 'calc(100% - 24px)',
  padding: '6px 8px',
  borderRadius: 12,
  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 36%, transparent)',
  background: 'color-mix(in srgb, var(--shell-panelSurface) 94%, transparent)',
  color: 'var(--shell-panelText)',
  boxShadow: '0 8px 24px rgba(0, 0, 0, 0.34)',
  backdropFilter: 'blur(12px)',
  pointerEvents: 'auto',
};

const BUTTON_BASE_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '4px 8px',
  borderRadius: 7,
  fontSize: 11,
  fontWeight: 600,
  lineHeight: 1.2,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 28%, transparent)',
  background: 'color-mix(in srgb, var(--shell-panelBg) 76%, transparent)',
  color: 'var(--shell-panelText)',
};

const ACTIVE_PRIVACY_STYLE: CSSProperties = {
  ...BUTTON_BASE_STYLE,
  border: '1px solid color-mix(in srgb, var(--shell-panelActiveText) 55%, transparent)',
  background: 'var(--shell-panelActive)',
  color: 'var(--shell-panelActiveText)',
};

const GROUP_DIVIDER_STYLE: CSSProperties = {
  width: 1,
  height: 16,
  margin: '0 2px',
  background: 'color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
  flexShrink: 0,
};

const PINCH_SPREAD_TABLE: Readonly<Record<'in' | 'out', { readonly startSpread: number; readonly endSpread: number }>> =
  Object.freeze({
    in: Object.freeze({ startSpread: 0.16, endSpread: 0.42 }),
    out: Object.freeze({ startSpread: 0.42, endSpread: 0.16 }),
  });

const UNLOCK_PLACEHOLDER_TABLE: Readonly<Record<MacAndroidUnlockMethod, string>> = Object.freeze({
  pin: '输入 PIN 码',
  password: '输入解锁密码',
  pattern: '例如：0-1-2-5-8',
  swipe: '',
});

const UNLOCK_MESSAGE_TYPE_TABLE: Readonly<Record<string, 'status' | 'response'>> = Object.freeze({
  'remote-window-unlock-status-response': 'status',
  'remote-window-unlock-response': 'response',
});

export function parseMacAndroidPatternPath(raw: string): number[] {
  const seen = new Set<number>();
  return raw
    .split(/[^0-8]+/)
    .flatMap((chunk) => (chunk.length > 1 ? chunk.split('') : [chunk]))
    .filter((token) => token.length > 0)
    .map((token) => Number(token))
    .filter((num) => Number.isInteger(num) && num >= 0 && num <= 8 && !seen.has(num) && Boolean(seen.add(num)));
}

export function resolveMacAndroidPrivacySupported(
  activeTarget: RemoteWindowStreamTargetManifest | null | undefined,
  hostCapabilities: readonly string[] | undefined,
  override: boolean | null,
): boolean {
  const defaultSupported =
    activeTarget?.capture?.source === 'AndroidSurfaceControl'
    || Boolean(hostCapabilities?.includes('privacy-screen-off'));
  return isAndroidRemoteTarget(activeTarget) ? (override ?? defaultSupported) : false;
}

export function applyMacAndroidPrivacyState(
  payload: MacAndroidPrivacyStatePayload,
  setters: MacAndroidPrivacyStateSetters,
): void {
  const applyBool = (value: boolean | undefined, setter: (v: boolean) => void) =>
    typeof value === 'boolean' ? setter(value) : undefined;
  applyBool(payload.supported, setters.setSupported);
  applyBool(payload.active, setters.setActive);
  (payload.mode === 'power-off' || payload.mode === 'dim' || payload.mode === 'none')
    && setters.setMode?.(payload.mode);
}

export function applyMacAndroidUnlockMessage(
  msg: { readonly type?: string; readonly payload?: Record<string, unknown> },
  setUnlockStatus: (updater: (prev: MacAndroidUnlockStatus | null) => MacAndroidUnlockStatus | null) => void,
): void {
  const kind = UNLOCK_MESSAGE_TYPE_TABLE[msg.type ?? ''];
  const payload = kind && msg.payload ? msg.payload : null;
  const applyPatch = (p: Record<string, unknown>) =>
    setUnlockStatus((prev) => ({
      ...(prev ?? {}),
      ...(typeof p.lockState === 'string' && p.lockState in LOCK_STATE_META_TABLE
        ? { lockState: p.lockState as RemoteWindowUnlockLockState }
        : {}),
      ...(Array.isArray(p.unlockMethodsSupported)
        ? { unlockMethodsSupported: p.unlockMethodsSupported.filter((m): m is MacAndroidUnlockMethod => typeof m === 'string' && m in UNLOCK_METHOD_LABEL_TABLE) }
        : {}),
      ...(typeof p.consecutiveFailures === 'number' ? { consecutiveFailures: p.consecutiveFailures } : {}),
      ...(typeof p.maxAttemptsBeforeCircuitBreak === 'number'
        ? { maxAttemptsBeforeCircuitBreak: p.maxAttemptsBeforeCircuitBreak }
        : {}),
      ...(typeof p.cooldownUntilMs === 'number' ? { cooldownUntilMs: p.cooldownUntilMs } : {}),
      ...(typeof p.circuitBroken === 'boolean' ? { circuitBroken: p.circuitBroken } : {}),
      ...(typeof p.hasSavedCredential === 'boolean' ? { hasSavedCredential: p.hasSavedCredential } : {}),
      ...(kind === 'response' && typeof p.message === 'string' ? { feedback: p.message } : {}),
      ...(kind === 'response' && p.ok === true && p.unlocked === true
        ? { lockState: 'unlocked' as const, consecutiveFailures: 0, circuitBroken: false }
        : {}),
    }));
  return payload ? applyPatch(payload) : undefined;
}

export function buildMacAndroidStageFrameStyle(
  aspectRatio: number,
  surfaceBounds: { readonly width: number; readonly height: number },
): CSSProperties {
  const hasSurfaceBounds = surfaceBounds.width > 0 && surfaceBounds.height > 0;
  const fitByHeight = hasSurfaceBounds
    ? (surfaceBounds.width / surfaceBounds.height) > aspectRatio
    : aspectRatio < 1;
  return {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    aspectRatio: String(aspectRatio),
    maxWidth: '100%',
    maxHeight: '100%',
    ...(fitByHeight ? { height: '100%', width: 'auto' } : { width: '100%', height: 'auto' }),
    overflow: 'hidden',
  };
}

export function buildMacAndroidUnlockPayload(
  method: MacAndroidUnlockMethod,
  secret: string,
  options: {
    readonly remember?: boolean;
    readonly patternDots?: readonly number[];
    readonly nowMs?: number;
  } = {},
): Record<string, unknown> {
  const nowMs = options.nowMs ?? Date.now();
  const remember = Boolean(options.remember);
  const patternPath = options.patternDots && options.patternDots.length > 0
    ? [...options.patternDots]
    : parseMacAndroidPatternPath(secret);
  const methodFieldsTable: Readonly<Record<MacAndroidUnlockMethod, Record<string, unknown>>> = {
    swipe: {},
    pattern: patternPath.length > 0 ? { patternPath } : {},
    pin: secret ? { password: secret } : {},
    password: secret ? { password: secret } : {},
  };
  return {
    requestId: `mac-android-unlock-${nowMs}`,
    unlockMethod: method,
    remember,
    ...methodFieldsTable[method],
  };
}

export function dispatchMacAndroidAction(
  isAndroidTarget: boolean,
  canSend: boolean,
  client: MacAndroidWheelContext['client'],
  action: RemoteWindowAndroidAction,
): void {
  const activeClient = isAndroidTarget && canSend ? client : null;
  activeClient?.sendInput({ kind: 'android-action', action }, 'reliable');
}

export function handleMacAndroidStageWheel(
  e: Pick<ReactWheelEvent<HTMLDivElement>, 'ctrlKey' | 'altKey' | 'clientX' | 'clientY' | 'deltaY' | 'preventDefault' | 'stopPropagation'>,
  ctx: MacAndroidWheelContext,
): boolean {
  const isPinchGesture = ctx.isAndroidTarget && (e.ctrlKey || e.altKey);
  const dispatchPinch = () => {
    e.preventDefault();
    e.stopPropagation();
    const client = ctx.streaming ? ctx.client : null;
    const rect = ctx.videoEl?.getBoundingClientRect() ?? ctx.surfaceEl?.getBoundingClientRect();
    const width = rect && rect.width > 0 ? rect.width : (ctx.surfaceBounds.width || 1);
    const height = rect && rect.height > 0 ? rect.height : (ctx.surfaceBounds.height || 1);
    const left = rect ? rect.left : 0;
    const top = rect ? rect.top : 0;
    const spread = PINCH_SPREAD_TABLE[e.deltaY < 0 ? 'in' : 'out'];
    const events = client
      ? buildVirtualPinchPointerEvents({
          centerNormX: (e.clientX - left) / width,
          centerNormY: (e.clientY - top) / height,
          startSpread: spread.startSpread,
          endSpread: spread.endSpread,
          steps: 6,
          viewportWidth: width,
          viewportHeight: height,
        })
      : [];
    events.forEach((event) => {
      client?.sendInput(event, event.phase === 'move' ? 'continuous' : 'reliable');
    });
    return true;
  };
  return isPinchGesture ? dispatchPinch() : false;
}

export function MacAndroidHostQuickBar({
  disabled = false,
  privacyScreenOffSupported = false,
  privacyScreenOffActive = false,
  privacyMode = 'none',
  onSendAndroidAction,
  onTogglePrivacyScreenOff,
  onOpenUnlockCard,
}: MacAndroidHostQuickBarProps) {
  const privacyActiveLabel = privacyMode === 'dim' ? '调暗防窥中' : '熄屏防窥中';
  return (
    <div
      data-testid="mac-android-host-quickbar"
      role="toolbar"
      aria-label="Android 快捷控制栏"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onWheelCapture={(e) => e.stopPropagation()}
      style={CONTAINER_STYLE}
    >
      {ACTION_GROUP_ORDER.map((group, groupIndex) => (
        <div
          key={group}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          {groupIndex > 0 ? <span aria-hidden="true" style={GROUP_DIVIDER_STYLE} /> : null}
          {ANDROID_HOST_QUICK_ACTIONS.filter((item) => item.group === group).map((item) => (
            <button
              key={item.action}
              type="button"
              className="mac-secondary-button"
              data-testid={`mac-android-action-${item.action}`}
              aria-label={item.label}
              title={item.label}
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                onSendAndroidAction(item.action);
              }}
              style={{
                ...BUTTON_BASE_STYLE,
                opacity: disabled ? 0.5 : 1,
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ))}
      <span aria-hidden="true" style={GROUP_DIVIDER_STYLE} />
      {privacyScreenOffSupported ? (
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-android-privacy-toggle"
          aria-pressed={privacyScreenOffActive}
          title={privacyScreenOffActive ? '恢复被控端屏幕显示' : '开启熄屏防窥'}
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            onTogglePrivacyScreenOff();
          }}
          style={{
            ...(privacyScreenOffActive ? ACTIVE_PRIVACY_STYLE : BUTTON_BASE_STYLE),
            opacity: disabled ? 0.5 : 1,
          }}
        >
          {privacyScreenOffActive ? privacyActiveLabel : '熄屏/调暗'}
        </button>
      ) : null}
      <button
        type="button"
        className="mac-secondary-button"
        data-testid="mac-android-unlock-btn"
        aria-label="解锁"
        title="远程解锁 Android 设备"
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          onOpenUnlockCard();
        }}
        style={{
          ...BUTTON_BASE_STYLE,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        解锁
      </button>
    </div>
  );
}

export function MacAndroidHostStageOverlay({
  disabled,
  privacyScreenOffSupported,
  privacyScreenOffActive,
  privacyMode = 'none',
  transport,
  unlockOpen,
  unlockStatus = null,
  onUnlockOpenChange,
  onSendAndroidAction,
  onTogglePrivacyScreenOff,
}: MacAndroidHostStageOverlayProps) {
  const [unlockMethod, setUnlockMethod] = useState<MacAndroidUnlockMethod>('pin');
  const [unlockSecret, setUnlockSecret] = useState<string>('');
  const [patternDots, setPatternDots] = useState<number[]>([]);
  const [rememberCredential, setRememberCredential] = useState<boolean>(false);

  const supportedMethods =
    unlockStatus?.unlockMethodsSupported && unlockStatus.unlockMethodsSupported.length > 0
      ? unlockStatus.unlockMethodsSupported
      : DEFAULT_UNLOCK_METHODS;
  const activeMethod = supportedMethods.includes(unlockMethod) ? unlockMethod : supportedMethods[0];
  const lockStateMeta = unlockStatus?.lockState ? LOCK_STATE_META_TABLE[unlockStatus.lockState] : null;
  const circuitBroken = unlockStatus?.circuitBroken === true;
  const hasSavedCredential = unlockStatus?.hasSavedCredential === true;
  const failureSummary =
    typeof unlockStatus?.consecutiveFailures === 'number' && typeof unlockStatus?.maxAttemptsBeforeCircuitBreak === 'number'
      ? `（失败 ${unlockStatus.consecutiveFailures}/${unlockStatus.maxAttemptsBeforeCircuitBreak} 次）`
      : '';
  const submitDisabled =
    circuitBroken
    || (activeMethod !== 'swipe'
      && activeMethod !== 'pattern'
      && !unlockSecret.trim()
      && !hasSavedCredential)
    || (activeMethod === 'pattern' && patternDots.length < 2 && !hasSavedCredential);

  const togglePatternDot = (dot: number) => {
    setPatternDots((prev) => (prev.includes(dot) ? prev : [...prev, dot]));
  };

  return (
    <>
      <MacAndroidHostQuickBar
        disabled={disabled}
        privacyScreenOffSupported={privacyScreenOffSupported}
        privacyScreenOffActive={privacyScreenOffActive}
        privacyMode={privacyMode}
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={() => {
          const nextOpen = !unlockOpen;
          onUnlockOpenChange(nextOpen);
          return nextOpen
            ? transport?.sendRawJson({
                type: 'remote-window-unlock-status-request',
                payload: { requestId: `mac-android-unlock-status-${Date.now()}` },
              })
            : undefined;
        }}
      />
      {unlockOpen ? (
        <form
          data-testid="mac-android-unlock-card"
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onKeyUp={(e) => e.stopPropagation()}
          onWheelCapture={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            return submitDisabled
              ? undefined
              : (() => {
                  transport?.sendRawJson({
                    type: 'remote-window-unlock-request',
                    payload: buildMacAndroidUnlockPayload(activeMethod, unlockSecret, {
                      remember: rememberCredential,
                      patternDots,
                    }),
                  });
                  setUnlockSecret('');
                  setPatternDots([]);
                })();
          }}
          style={{
            position: 'absolute',
            bottom: 102,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 19,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            width: 280,
            padding: 12,
            borderRadius: 10,
            border: '1px solid rgba(148, 163, 184, 0.34)',
            background: 'rgba(15, 23, 42, 0.95)',
            color: '#e2e8f0',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.42)',
            pointerEvents: 'auto',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <span>解锁 Android 设备</span>
              {lockStateMeta ? (
                <span
                  data-testid="mac-android-lock-state-badge"
                  data-lock-state={unlockStatus?.lockState}
                  style={{
                    fontSize: 10,
                    fontWeight: 600,
                    padding: '1px 6px',
                    borderRadius: 999,
                    background: lockStateMeta.background,
                    color: lockStateMeta.color,
                    border: `1px solid ${lockStateMeta.border}`,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {lockStateMeta.label}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="mac-secondary-button"
              style={{ fontSize: 11, padding: '2px 6px' }}
              onClick={() => onUnlockOpenChange(false)}
            >
              关闭
            </button>
          </div>
          {circuitBroken ? (
            <div
              role="alert"
              data-testid="mac-android-unlock-circuit-breaker"
              style={{
                fontSize: 11,
                lineHeight: 1.4,
                padding: '6px 8px',
                borderRadius: 6,
                background: 'rgba(127, 29, 29, 0.65)',
                border: '1px solid rgba(248, 113, 113, 0.5)',
                color: '#fecaca',
              }}
            >
              远程解锁已熔断{failureSummary}，请等待冷却结束或在设备端物理解锁后自动重置。
            </div>
          ) : null}
          <select
            aria-label="解锁方式"
            data-testid="mac-android-unlock-method"
            value={activeMethod}
            disabled={circuitBroken}
            onChange={(e) => {
              setUnlockMethod(e.target.value as MacAndroidUnlockMethod);
              setUnlockSecret('');
              setPatternDots([]);
            }}
            style={{
              padding: '5px 8px',
              borderRadius: 6,
              border: '1px solid rgba(148, 163, 184, 0.35)',
              background: 'rgba(2, 6, 23, 0.85)',
              color: 'inherit',
              fontSize: 12,
            }}
          >
            {supportedMethods.map((method) => (
              <option key={method} value={method}>
                {UNLOCK_METHOD_LABEL_TABLE[method]}
              </option>
            ))}
          </select>
          {activeMethod === 'pattern' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div
                data-testid="mac-android-pattern-grid"
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 1fr)',
                  gap: 6,
                  padding: 8,
                  borderRadius: 8,
                  background: 'rgba(2, 6, 23, 0.7)',
                  border: '1px solid rgba(148, 163, 184, 0.25)',
                }}
              >
                {PATTERN_DOTS.map((dot) => {
                  const orderIndex = patternDots.indexOf(dot);
                  const selected = orderIndex >= 0;
                  return (
                    <button
                      key={dot}
                      type="button"
                      data-testid={`mac-android-pattern-dot-${dot}`}
                      aria-pressed={selected}
                      disabled={circuitBroken}
                      onClick={() => togglePatternDot(dot)}
                      style={{
                        height: 30,
                        borderRadius: 999,
                        border: selected
                          ? '1px solid rgba(96, 165, 250, 0.9)'
                          : '1px solid rgba(148, 163, 184, 0.35)',
                        background: selected ? 'rgba(59, 130, 246, 0.35)' : 'rgba(15, 23, 42, 0.8)',
                        color: selected ? '#bfdbfe' : '#cbd5e1',
                        fontSize: 11,
                        fontWeight: 600,
                        cursor: circuitBroken ? 'not-allowed' : 'pointer',
                      }}
                    >
                      {selected ? `${dot}(${orderIndex + 1})` : `${dot}`}
                    </button>
                  );
                })}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 11, color: '#94a3b8' }}>
                <span data-testid="mac-android-pattern-summary">
                  {patternDots.length > 0 ? `路径：${patternDots.join('-')}` : '请依次点击 3×3 图案点'}
                </span>
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid="mac-android-pattern-clear"
                  disabled={circuitBroken || patternDots.length === 0}
                  style={{ fontSize: 10, padding: '2px 6px' }}
                  onClick={() => setPatternDots([])}
                >
                  重置图案
                </button>
              </div>
            </div>
          ) : activeMethod !== 'swipe' ? (
            <input
              type="password"
              data-testid="mac-android-unlock-secret"
              value={unlockSecret}
              disabled={circuitBroken}
              onChange={(e) => setUnlockSecret(e.target.value)}
              placeholder={hasSavedCredential ? '已记住凭据（可留空直接解锁）' : UNLOCK_PLACEHOLDER_TABLE[activeMethod]}
              style={{
                padding: '6px 8px',
                borderRadius: 6,
                border: '1px solid rgba(148, 163, 184, 0.35)',
                background: 'rgba(2, 6, 23, 0.85)',
                color: 'inherit',
                fontSize: 12,
              }}
            />
          ) : null}
          {activeMethod !== 'swipe' ? (
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#cbd5e1' }}>
              <input
                type="checkbox"
                data-testid="mac-android-unlock-remember"
                checked={rememberCredential}
                disabled={circuitBroken}
                onChange={(e) => setRememberCredential(e.target.checked)}
              />
              <span>记住凭据（Keystore 加密存储，默认不保存）</span>
            </label>
          ) : null}
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-android-unlock-wake"
              style={{ flex: 1, fontSize: 11 }}
              onClick={() => {
                transport?.sendRawJson({
                  type: 'remote-window-unlock-request',
                  payload: {
                    requestId: `mac-android-wake-${Date.now()}`,
                    wakeScreenOnly: true,
                  },
                });
              }}
            >
              仅唤醒屏幕
            </button>
            <button
              type="submit"
              className="mac-primary-button"
              data-testid="mac-android-unlock-submit"
              disabled={submitDisabled}
              style={{ flex: 1, fontSize: 11 }}
            >
              发送解锁
            </button>
          </div>
          {hasSavedCredential ? (
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-android-unlock-clear-saved"
              style={{ fontSize: 11 }}
              onClick={() => {
                transport?.sendRawJson({
                  type: 'remote-window-unlock-request',
                  payload: {
                    requestId: `mac-android-clear-cred-${Date.now()}`,
                    clearSaved: true,
                  },
                });
              }}
            >
              清除已保存凭据
            </button>
          ) : null}
          {unlockStatus?.feedback ? (
            <div data-testid="mac-android-unlock-feedback" style={{ fontSize: 11, color: '#fca5a5' }}>
              {unlockStatus.feedback}
            </div>
          ) : null}
        </form>
      ) : null}
    </>
  );
}
