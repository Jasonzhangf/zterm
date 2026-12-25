import {
  ANDROID_HOST_QUICK_ACTIONS,
  buildVirtualPinchPointerEvents,
  isAndroidRemoteTarget,
  type AndroidHostQuickActionGroup,
  type RemoteWindowAndroidAction,
  type RemoteWindowInputEventPayload,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';
import { useState, type CSSProperties, type WheelEvent as ReactWheelEvent } from 'react';

export interface MacAndroidHostQuickBarProps {
  disabled?: boolean;
  privacyScreenOffSupported?: boolean;
  privacyScreenOffActive?: boolean;
  onSendAndroidAction: (action: RemoteWindowAndroidAction) => void;
  onTogglePrivacyScreenOff: () => void;
  onOpenUnlockCard: () => void;
}

export interface MacAndroidPrivacyStatePayload {
  readonly supported?: boolean;
  readonly active?: boolean;
}

export interface MacAndroidPrivacyStateSetters {
  readonly setSupported: (value: boolean) => void;
  readonly setActive: (value: boolean) => void;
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
  readonly transport: MacAndroidUnlockTransport | null;
  readonly unlockOpen: boolean;
  readonly onUnlockOpenChange: (open: boolean) => void;
  readonly onSendAndroidAction: (action: RemoteWindowAndroidAction) => void;
  readonly onTogglePrivacyScreenOff: () => void;
}

export type MacAndroidUnlockMethod = 'pin' | 'password' | 'pattern' | 'swipe';

const ACTION_GROUP_ORDER: readonly AndroidHostQuickActionGroup[] = Object.freeze([
  'nav',
  'system',
  'device',
]);

const CONTAINER_STYLE: CSSProperties = {
  position: 'absolute',
  bottom: 12,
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
  pin: '输入 PIN / 密码',
  password: '输入 PIN / 密码',
  pattern: '例如：1-2-3-6-9',
  swipe: '',
});

const UNLOCK_CREDENTIAL_KEY_TABLE: Readonly<Record<Exclude<MacAndroidUnlockMethod, 'swipe'>, 'password' | 'patternPath'>> =
  Object.freeze({
    pin: 'password',
    password: 'password',
    pattern: 'patternPath',
  });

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
  nowMs: number = Date.now(),
): Record<string, unknown> {
  const base = {
    requestId: `mac-android-unlock-${nowMs}`,
    unlockMethod: method,
  };
  return method === 'swipe'
    ? base
    : {
        ...base,
        [UNLOCK_CREDENTIAL_KEY_TABLE[method]]: method === 'pattern' ? secret.trim() : secret,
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
  onSendAndroidAction,
  onTogglePrivacyScreenOff,
  onOpenUnlockCard,
}: MacAndroidHostQuickBarProps) {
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
          {privacyScreenOffActive ? '熄屏防窥中' : '熄屏防窥'}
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
  transport,
  unlockOpen,
  onUnlockOpenChange,
  onSendAndroidAction,
  onTogglePrivacyScreenOff,
}: MacAndroidHostStageOverlayProps) {
  const [unlockMethod, setUnlockMethod] = useState<MacAndroidUnlockMethod>('pin');
  const [unlockSecret, setUnlockSecret] = useState<string>('');

  return (
    <>
      <MacAndroidHostQuickBar
        disabled={disabled}
        privacyScreenOffSupported={privacyScreenOffSupported}
        privacyScreenOffActive={privacyScreenOffActive}
        onSendAndroidAction={onSendAndroidAction}
        onTogglePrivacyScreenOff={onTogglePrivacyScreenOff}
        onOpenUnlockCard={() => onUnlockOpenChange(!unlockOpen)}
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
            transport?.sendRawJson({
              type: 'remote-window-unlock-request',
              payload: buildMacAndroidUnlockPayload(unlockMethod, unlockSecret),
            });
            setUnlockSecret('');
            onUnlockOpenChange(false);
          }}
          style={{
            position: 'absolute',
            bottom: 62,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 19,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            width: 264,
            padding: 12,
            borderRadius: 10,
            border: '1px solid rgba(148, 163, 184, 0.34)',
            background: 'rgba(15, 23, 42, 0.94)',
            color: '#e2e8f0',
            boxShadow: '0 10px 28px rgba(0, 0, 0, 0.4)',
            pointerEvents: 'auto',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, fontWeight: 600 }}>
            <span>解锁 Android 设备</span>
            <button
              type="button"
              className="mac-secondary-button"
              style={{ fontSize: 11, padding: '2px 6px' }}
              onClick={() => onUnlockOpenChange(false)}
            >
              关闭
            </button>
          </div>
          <select
            aria-label="解锁方式"
            value={unlockMethod}
            onChange={(e) => setUnlockMethod(e.target.value as MacAndroidUnlockMethod)}
            style={{
              padding: '5px 8px',
              borderRadius: 6,
              border: '1px solid rgba(148, 163, 184, 0.35)',
              background: 'rgba(2, 6, 23, 0.85)',
              color: 'inherit',
              fontSize: 12,
            }}
          >
            <option value="pin">PIN 码</option>
            <option value="password">密码</option>
            <option value="pattern">图案路径</option>
            <option value="swipe">仅滑动解锁</option>
          </select>
          {unlockMethod !== 'swipe' ? (
            <input
              type="password"
              value={unlockSecret}
              onChange={(e) => setUnlockSecret(e.target.value)}
              placeholder={UNLOCK_PLACEHOLDER_TABLE[unlockMethod]}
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
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="mac-secondary-button"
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
              disabled={unlockMethod !== 'swipe' && !unlockSecret.trim()}
              style={{ flex: 1, fontSize: 11 }}
            >
              发送解锁
            </button>
          </div>
        </form>
      ) : null}
    </>
  );
}
