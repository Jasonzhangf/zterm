import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { remoteWindowDirectImeSignalChannel, resolveStageSideGutterLayout, type StageSideGutterLayout } from '@zterm/shared';
import { useStoredRemoteWindowQuickPhrases } from '../../hooks/useRemoteWindowShortcutStorage';
import type { RemoteWindowInputEventPayload, RemoteWindowStreamTargetManifest } from '../../lib/types';
import { openFileHubSignalChannel } from '../../lib/harmony-drop-bridge';
import {
  REMOTE_WINDOW_QUICK_TRANSFER_ACTIONS_TABLE,
  parseRemoteWindowQuickPhraseSequence,
  remoteWindowPcKeyboardStateSignalChannel,
  remoteWindowQuickInputCommandChannel,
  resolveRemoteWindowHostClipboardShortcuts,
  resolveRemoteWindowInputTriggerPresentation,
  type RemoteWindowPasteShortcutKind,
} from './remote-window-bottom-docks-policy';
import { RemoteWindowIcon } from './remote-window-icons';
import type { RemoteWindowInputMode, RemoteWindowCorner } from './remote-window-overlay-constants';
import { resolveSettledDisplaySourceSize, type SurfaceSize } from './remote-window-overlay-geometry';
import { REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE } from './remote-window-overlay-helpers';
import type { RemoteWindowDecodedFrame } from './useRemoteWindowPlayback';

export function useSoloRailPreviewMirror(options: {
  readonly canvasMap?: Pick<Map<string, HTMLCanvasElement>, 'get'>;
  readonly targetRef?: string;
  readonly receiverMediaStream: MediaStream | null;
  readonly isAtlas: boolean;
  readonly subscribeDecodedFrame: (listener: (frame: RemoteWindowDecodedFrame) => void) => () => void;
}) {
  const { canvasMap, targetRef, receiverMediaStream, isAtlas, subscribeDecodedFrame } = options;
  useEffect(() => {
if ((!canvasMap || !targetRef || !receiverMediaStream || isAtlas)) return undefined;
let lastDrawAt = 0;
const sizeCache = new WeakMap<HTMLCanvasElement, { width: number; height: number }>();
let observedCanvas: HTMLCanvasElement | null = null;
const cacheNodeSize = (node: HTMLCanvasElement, rect?: { width: number; height: number }) => {
      const width = rect && rect.width > 0 ? rect.width : node.clientWidth;
      const height = rect && rect.height > 0 ? rect.height : node.clientHeight;
            if ((width > 0 && height > 0)) sizeCache.set(node, { width, height });
    };
const observer = typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          for (const entry of entries) cacheNodeSize(entry.target as HTMLCanvasElement, entry.contentRect);
        })
      : null;
const ensureObserved = (node: HTMLCanvasElement) => {
if ((observedCanvas === node)) return undefined;
if ((observedCanvas && observer)) observer.unobserve(observedCanvas);
observedCanvas = node;
cacheNodeSize(node);
observer?.observe(node);
return undefined;
};
const initialCanvas = canvasMap.get(targetRef);
if ((initialCanvas)) ensureObserved(initialCanvas);
const unsubscribe = subscribeDecodedFrame(({ video, lane }) => {
if ((lane !== 'focus')) return undefined;
if ((video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0)) return undefined;
const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
if ((lastDrawAt > 0 && now - lastDrawAt < 200)) return undefined;
const canvas = canvasMap.get(targetRef);
if ((!canvas)) return undefined;
if ((canvas.dataset.hubPreviewConsumer === 'true')) return undefined;
ensureObserved(canvas);
let cachedSize = sizeCache.get(canvas);
if ((!cachedSize || cachedSize.width <= 0 || cachedSize.height <= 0)) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
    if ((width > 0 && height > 0)) {
    cachedSize = { width, height };
    sizeCache.set(canvas, cachedSize);
  }
}
if ((!cachedSize || cachedSize.width <= 0 || cachedSize.height <= 0)) return undefined;
const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
const targetW = Math.max(1, Math.round(cachedSize.width * dpr));
const targetH = Math.max(1, Math.round(cachedSize.height * dpr));
if ((canvas.width !== targetW)) canvas.width = targetW;
if ((canvas.height !== targetH)) canvas.height = targetH;
const ctx = canvas.getContext('2d', { alpha: false }) ?? canvas.getContext('2d');
if ((!ctx)) return undefined;
const fitScale = Math.min(targetW / Math.max(1, video.videoWidth), targetH / Math.max(1, video.videoHeight));
const drawW = Math.max(1, Math.round(video.videoWidth * fitScale));
const drawH = Math.max(1, Math.round(video.videoHeight * fitScale));
const drawX = Math.floor((targetW - drawW) / 2);
const drawY = Math.floor((targetH - drawH) / 2);
if ((typeof ctx.fillRect === 'function')) {
  ctx.fillStyle = '#0b0f17';
  ctx.fillRect(0, 0, targetW, targetH);
}
ctx.drawImage(video, 0, 0, video.videoWidth, video.videoHeight, drawX, drawY, drawW, drawH);
const contentRect = `${drawX},${drawY},${drawW},${drawH}`;
if ((canvas.dataset.paneContentRect !== contentRect)) canvas.dataset.paneContentRect = contentRect;
const aspect = String(video.videoWidth / Math.max(1, video.videoHeight));
if ((canvas.dataset.paneSourceAspect !== aspect)) canvas.dataset.paneSourceAspect = aspect;
if ((!canvas.hasAttribute('data-preview-ready'))) canvas.setAttribute('data-preview-ready', '');
lastDrawAt = now;
return undefined;
});
return () => {
      observer?.disconnect();
      unsubscribe();
    };
}, [canvasMap, isAtlas, receiverMediaStream, subscribeDecodedFrame, targetRef]);
}

export function useSettledDisplaySourceLatch(options: {
  readonly target: RemoteWindowStreamTargetManifest | null;
  readonly receiverFrameSize: SurfaceSize | null;
  readonly focusedWindowSlot: { readonly width: number; readonly height: number } | null;
  readonly hasCompositeExpectation: boolean;
  readonly hasDecodedFrame: boolean;
  readonly holdFrozen?: boolean;
}): SurfaceSize | null {
const { target, receiverFrameSize, focusedWindowSlot, hasCompositeExpectation, hasDecodedFrame, holdFrozen = false } = options;
const lastRef = useRef<{ targetId: string; size: SurfaceSize } | null>(null);
if ((holdFrozen && lastRef.current)) return lastRef.current.size;
const targetId = target?.streamTargetId ?? '';
const lastForTarget = lastRef.current?.targetId === targetId ? lastRef.current.size : null;
const settled = target
    ? resolveSettledDisplaySourceSize({
        target,
        receiverFrameSize,
        focusedWindowSlot,
        hasCompositeExpectation,
        hasDecodedFrame,
        lastCommittedSize: lastForTarget,
      })
    : null;
if ((!holdFrozen && target && hasDecodedFrame && settled && (!hasCompositeExpectation || Boolean(focusedWindowSlot)))) lastRef.current = { targetId, size: settled };
return settled;
}

export { resolveStageSideGutterLayout };

export function useRemoteWindowSideGutterLayout(params: {
  readonly stageWidth: number;
  readonly stageHeight: number;
  readonly contentRect: { readonly left: number; readonly width: number } | null;
  readonly pipActive: boolean;
  readonly immersiveFullscreen: boolean;
  readonly imeOpen?: boolean;
  readonly disableSideRails?: boolean;
  readonly controlsVisible: boolean;
}): StageSideGutterLayout {
  return resolveStageSideGutterLayout(params);
}

export interface RemoteWindowSideGutterRailsProps {
  readonly layout: StageSideGutterLayout;
  readonly inputMode: RemoteWindowInputMode;
  readonly inputSupported: boolean;
  readonly networkHudOpen: boolean;
  readonly moreOpen: boolean;
  readonly openCorner: RemoteWindowCorner | null;
  readonly screenshotBusy: boolean;
  readonly onScreenshot: () => void;
  readonly onToggleInputMode: () => void;
  readonly onToggleNetworkHud: () => void;
  readonly onToggleCorner: (corner: RemoteWindowCorner) => void;
  readonly onToggleMore: () => void;
  readonly onRequestKeyboard: (owner?: 'composer') => void;
  readonly onQuickKey?: (events: ReadonlyArray<RemoteWindowInputEventPayload['event']>) => void;
  readonly sessionId?: string | null;
  readonly streamId?: string | null;
  readonly canImagePaste?: boolean;
  readonly canFileAttach?: boolean;
  readonly pasteShortcut?: RemoteWindowPasteShortcutKind;
  readonly coordinateSpace?: string | null;
  readonly onStageRelayout?: () => void;
}

const RAIL_BASE_STYLE: CSSProperties = {
  position: 'absolute',
  top: 8,
  bottom: 8,
  zIndex: 112,
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'center',
  gap: 6,
  overflowY: 'auto',
  overflowX: 'hidden',
  pointerEvents: 'none',
};

const RAIL_GROUP_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  pointerEvents: 'auto',
};

const RAIL_BUTTON_STYLE: CSSProperties = {
  width: '100%',
  minHeight: 36,
  padding: '5px 4px',
  borderRadius: 10,
  border: '1px solid var(--zterm-panel-border)',
  background: 'color-mix(in srgb, var(--zterm-panel-surface) 88%, transparent)',
  color: 'var(--zterm-panel-text)',
  fontSize: 11,
  fontWeight: 600,
  lineHeight: 1.15,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 3,
  cursor: 'pointer',
  boxSizing: 'border-box',
};

const ACTIVE_BUTTON_STYLE: CSSProperties = {
  background: 'var(--zterm-panel-active)',
  color: 'var(--zterm-panel-active-text)',
  border: '1px solid var(--zterm-panel-border)',
};

const PHRASE_STACK_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  maxHeight: '46vh',
  overflowY: 'auto',
};

const PHRASE_BTN_STYLE: CSSProperties = {
  minHeight: 34,
  padding: '4px 6px',
  borderRadius: 8,
  border: '1px solid var(--zterm-panel-border)',
  background: 'color-mix(in srgb, var(--zterm-panel-surface) 88%, transparent)',
  color: 'var(--zterm-panel-text)',
  fontSize: 11,
  fontWeight: 650,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  textAlign: 'center',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  cursor: 'pointer',
};

function keyTapEvents(key: string, code = key): ReadonlyArray<RemoteWindowInputEventPayload['event']> {
  return [
    { kind: 'key', phase: 'down', key, code },
    { kind: 'key', phase: 'up', key, code },
  ];
}

export function RemoteWindowSideGutterRails({
  layout,
  inputMode,
  inputSupported,
  networkHudOpen,
  moreOpen,
  openCorner,
  screenshotBusy,
  onScreenshot,
  onToggleInputMode,
  onToggleNetworkHud,
  onToggleCorner,
  onToggleMore,
  onRequestKeyboard,
  onQuickKey,
  sessionId,
  streamId,
  canImagePaste = false,
  canFileAttach = false,
  pasteShortcut = 'cmd+v',
  coordinateSpace = null,
  onStageRelayout,
}: RemoteWindowSideGutterRailsProps) {
const quickPhraseActions = useStoredRemoteWindowQuickPhrases();
const [directImeInput, setDirectImeInput] = useState<boolean>(() =>
    REMOTE_WINDOW_OVERLAY_PREFS_STORAGE_TABLE.directIme.read(),
  );
const [pcKeyboardOpen, setPcKeyboardOpen] = useState(false);
const [relayoutFeedback, setRelayoutFeedback] = useState(false);
const relayoutTimerRef = useRef<number | null>(null);
useEffect(() => () => {
  if (relayoutTimerRef.current !== null) {
    window.clearTimeout(relayoutTimerRef.current);
    relayoutTimerRef.current = null;
  }
}, []);
const triggerStageRelayout = () => {
  if (!onStageRelayout) return;
  onStageRelayout();
  setRelayoutFeedback(true);
  if (relayoutTimerRef.current !== null) {
    window.clearTimeout(relayoutTimerRef.current);
  }
  relayoutTimerRef.current = window.setTimeout(() => {
    relayoutTimerRef.current = null;
    setRelayoutFeedback(false);
  }, 1500);
};
useEffect(() => remoteWindowDirectImeSignalChannel.subscribe(setDirectImeInput), []);
useEffect(() => remoteWindowPcKeyboardStateSignalChannel.subscribe(setPcKeyboardOpen), []);
if ((layout.mode !== 'side-rails')) return null;
const normalizedSessionId = sessionId ?? undefined;
const inputTrigger = resolveRemoteWindowInputTriggerPresentation({
    inputOpen: openCorner === 'input',
    directImeInput,
  });
const visibleQuickTransfers = REMOTE_WINDOW_QUICK_TRANSFER_ACTIONS_TABLE.filter((item) =>
    item.commandKind === 'pick-image' ? canImagePaste : canFileAttach,
  );
const hostClipboardShortcuts = resolveRemoteWindowHostClipboardShortcuts({
    coordinateSpace,
    preferredShortcut: pasteShortcut,
  });
return (
    <>
      <aside
        data-testid="remote-window-left-gutter-rail"
        aria-label="左侧快捷工具栏"
        style={{
          ...RAIL_BASE_STYLE,
          left: 6,
          width: layout.leftRailWidth,
        }}
      >
        <div style={RAIL_GROUP_STYLE}>
          <button
            type="button"
            style={RAIL_BUTTON_STYLE}
            disabled={screenshotBusy}
            aria-label="截图"
            onClick={onScreenshot}
          >
            <RemoteWindowIcon name="screenshot" size={16} />
            <span>截图</span>
          </button>
          <button
            type="button"
            style={RAIL_BUTTON_STYLE}
            aria-label="中转站"
            onClick={() => openFileHubSignalChannel.publish(undefined)}
          >
            <RemoteWindowIcon name="file-hub" size={16} />
            <span>中转站</span>
          </button>
          {onStageRelayout ? (
            <button
              type="button"
              data-testid="remote-window-left-gutter-stage-relayout"
              style={{ ...RAIL_BUTTON_STYLE, ...(relayoutFeedback ? ACTIVE_BUTTON_STYLE : {}) }}
              aria-label="一键排版"
              title="一键排版远端桌面窗口（按比例对齐位置与尺寸）"
              onClick={triggerStageRelayout}
            >
              <RemoteWindowIcon name="grid" size={16} />
              <span>{relayoutFeedback ? '已排版' : '一键排版'}</span>
            </button>
          ) : null}
          {inputSupported ? (
            <button
              type="button"
              style={RAIL_BUTTON_STYLE}
              aria-label={inputMode === 'touch' ? '切换鼠标' : '切换触控'}
              onClick={onToggleInputMode}
            >
              <RemoteWindowIcon name="display" size={16} />
              <span>{inputMode === 'touch' ? '触控' : '鼠标'}</span>
            </button>
          ) : null}
          <button
            type="button"
            style={{ ...RAIL_BUTTON_STYLE, ...(networkHudOpen ? ACTIVE_BUTTON_STYLE : {}) }}
            aria-label="网络"
            onClick={onToggleNetworkHud}
          >
            <RemoteWindowIcon name="network" size={16} />
            <span>网络</span>
          </button>
          <button
            type="button"
            data-testid="remote-window-quickbar-toggle-pill"
            aria-expanded={openCorner === 'tools'}
            style={{ ...RAIL_BUTTON_STYLE, ...(openCorner === 'tools' ? ACTIVE_BUTTON_STYLE : {}) }}
            aria-label="工具"
            onClick={() => onToggleCorner('tools')}
          >
            <RemoteWindowIcon name="sliders" size={16} />
            <span>工具</span>
          </button>
          <button
            type="button"
            style={{ ...RAIL_BUTTON_STYLE, ...(moreOpen ? ACTIVE_BUTTON_STYLE : {}) }}
            aria-label="设置"
            onClick={onToggleMore}
          >
            <RemoteWindowIcon name="settings" size={16} />
            <span>设置</span>
          </button>
        </div>
      </aside>

      <aside
        data-testid="remote-window-right-gutter-rail"
        aria-label="右侧快捷输入栏"
        style={{
          ...RAIL_BASE_STYLE,
          right: 6,
          width: layout.rightRailWidth,
        }}
      >
        <div style={RAIL_GROUP_STYLE}>
          <button
            type="button"
            data-testid="remote-window-input-fav-toggle-pill"
            aria-expanded={openCorner === 'input'}
            style={{ ...RAIL_BUTTON_STYLE, ...(openCorner === 'input' ? ACTIVE_BUTTON_STYLE : {}) }}
            aria-label="输入"
            onClick={() => {
if ((remoteWindowQuickInputCommandChannel.listenerCount() > 0)) {
remoteWindowQuickInputCommandChannel.publish({
  kind: 'toggle-input',
  sessionId: normalizedSessionId,
  streamId,
});
return;
}
onToggleCorner('input');
onRequestKeyboard('composer');
return undefined;
}}
          >
            <RemoteWindowIcon name={inputTrigger.iconName} size={16} />
            <span>{inputTrigger.label}</span>
          </button>
          {inputSupported && onQuickKey ? (
            <button
              type="button"
              data-testid="remote-window-right-gutter-pc-keyboard"
              aria-pressed={pcKeyboardOpen}
              style={{ ...RAIL_BUTTON_STYLE, ...(pcKeyboardOpen ? ACTIVE_BUTTON_STYLE : {}) }}
              aria-label="电脑键盘"
              title="切换电脑键盘"
              onClick={() => {
                remoteWindowQuickInputCommandChannel.publish({
                  kind: 'toggle-pc-keyboard',
                  sessionId: normalizedSessionId,
                  streamId,
                });
              }}
            >
              <RemoteWindowIcon name="keyboard" size={16} />
              <span>键盘</span>
            </button>
          ) : null}
          {visibleQuickTransfers.map((item) => (
            <button
              key={item.id}
              type="button"
              data-testid={`remote-window-right-gutter-${item.id}`}
              style={RAIL_BUTTON_STYLE}
              aria-label={item.ariaLabel}
              title={item.title}
              onClick={() => {
                remoteWindowQuickInputCommandChannel.publish({
                  kind: item.commandKind,
                  sessionId: normalizedSessionId,
                  streamId,
                });
              }}
            >
              <RemoteWindowIcon name={item.iconName} size={16} />
              <span>{item.label}</span>
            </button>
          ))}
          {onQuickKey && (hostClipboardShortcuts.length > 0 || quickPhraseActions.length > 0) ? (
            <div
              data-testid="remote-window-right-gutter-quick-phrases"
              style={PHRASE_STACK_STYLE}
              role="group"
              aria-label="快捷用语"
            >
              {hostClipboardShortcuts.map((item) => (
                <button
                  key={item.actionId}
                  type="button"
                  data-testid={`remote-window-gutter-clipboard-${item.actionId}`}
                  style={PHRASE_BTN_STYLE}
                  title={item.title}
                  onClick={() => {
                    onQuickKey([
                      {
                        kind: 'key',
                        phase: 'down',
                        key: item.key,
                        code: item.code,
                        ctrlKey: item.ctrlKey,
                        shiftKey: false,
                        altKey: false,
                        metaKey: item.metaKey,
                      },
                      {
                        kind: 'key',
                        phase: 'up',
                        key: item.key,
                        code: item.code,
                        ctrlKey: item.ctrlKey,
                        shiftKey: false,
                        altKey: false,
                        metaKey: item.metaKey,
                      },
                    ]);
                  }}
                >
                  {item.label}
                </button>
              ))}
              {quickPhraseActions.map((action) => (
                <button
                  key={action.id}
                  type="button"
                  data-testid={`remote-window-gutter-phrase-${action.id}`}
                  style={PHRASE_BTN_STYLE}
                  title={action.label}
                  onClick={() => {
                    const { text, hasTrailingEnter } = parseRemoteWindowQuickPhraseSequence(action.sequence ?? '');
                    const events: RemoteWindowInputEventPayload['event'][] = [];
                                        if ((text)) events.push({ kind: 'key', phase: 'down', key: text, code: '', text });
                                        if ((hasTrailingEnter)) events.push(...keyTapEvents('Enter'));
                                        if ((events.length > 0)) onQuickKey(events);
                  }}
                >
                  {action.label}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </aside>
    </>
  );
}
