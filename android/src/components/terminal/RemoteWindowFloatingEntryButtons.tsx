// @policy-table
import type { MutableRefObject, PointerEventHandler, RefObject, TouchEventHandler } from 'react';
import { AmbientButton } from '../ambient';
import { styles } from './remote-window-overlay-styles';
import type { RemoteWindowUnlockRequestPayload } from '../../lib/types';
import {
  RemoteWindowHostUnlockCard,
  type RemoteWindowHostUnlockState,
} from './RemoteWindowHostUnlockCard';

interface DragHandlersLike {
  onPointerDown: PointerEventHandler<HTMLElement>;
  onPointerMove: PointerEventHandler<HTMLElement>;
  onPointerUp: PointerEventHandler<HTMLElement>;
  onPointerCancel: PointerEventHandler<HTMLElement>;
  onTouchStart: TouchEventHandler<HTMLElement>;
  onTouchMove: TouchEventHandler<HTMLElement>;
  onTouchEnd: TouchEventHandler<HTMLElement>;
  onTouchCancel: TouchEventHandler<HTMLElement>;
}

export interface RemoteWindowFloatingEntryButtonsProps {
  embedded: boolean;
  browserEntryEnabled: boolean;
  phase: string;
  bottomInsetPx: number;
  entryButtonRef: RefObject<HTMLButtonElement | null>;
  entryDragHandlers: DragHandlersLike;
  entryOffset: { x: number | null; y: number | null };
  suppressEntryClickRef: MutableRefObject<boolean>;
  browserEntryButtonRef: RefObject<HTMLButtonElement | null>;
  browserEntryDragHandlers: DragHandlersLike;
  browserEntryOffset: { x: number | null; y: number | null };
  suppressBrowserEntryClickRef: MutableRefObject<boolean>;
  onOpenStreamEntry: () => void;
  onOpenBrowserEntry: () => void;
  onExplicitClose: () => void;
}

export function RemoteWindowFloatingEntryButtons({
  embedded,
  browserEntryEnabled,
  phase,
  bottomInsetPx,
  entryButtonRef,
  entryDragHandlers,
  entryOffset,
  suppressEntryClickRef,
  browserEntryButtonRef,
  browserEntryDragHandlers,
  browserEntryOffset,
  suppressBrowserEntryClickRef,
  onOpenStreamEntry,
  onOpenBrowserEntry,
  onExplicitClose,
}: RemoteWindowFloatingEntryButtonsProps) {
return (embedded || (phase !== 'closed' && phase !== 'targetEnumerating' && phase !== 'pickerOpen')) ? (() => {
    return null;
  })() : (() => {
return (
    <>
      <AmbientButton
        ref={entryButtonRef}
        type="button"
        data-testid="remote-window-entry"
        aria-label="打开远程窗口"
        onPointerDown={entryDragHandlers.onPointerDown}
        onPointerMove={entryDragHandlers.onPointerMove}
        onPointerUp={entryDragHandlers.onPointerUp}
        onPointerCancel={entryDragHandlers.onPointerCancel}
        onTouchStart={entryDragHandlers.onTouchStart}
        onTouchMove={entryDragHandlers.onTouchMove}
        onTouchEnd={entryDragHandlers.onTouchEnd}
        onTouchCancel={entryDragHandlers.onTouchCancel}
        onClick={() => {
return (suppressEntryClickRef.current) ? (() => {
            return;
          })() : (phase === 'closed') ? (() => {
            onOpenStreamEntry();
            return;
          })() : (() => {
onExplicitClose();
})();
}}
        style={{
          ...styles.entryButton,
          right: entryOffset.x === null ? 14 : 'auto',
          bottom: entryOffset.y === null ? `${92 + Math.max(0, bottomInsetPx)}px` : 'auto',
          left: entryOffset.x === null ? 'auto' : `${entryOffset.x}px`,
          top: entryOffset.y === null ? 'auto' : `${entryOffset.y}px`,
        }}
      >
        窗
      </AmbientButton>
      {browserEntryEnabled ? (
        <AmbientButton
          ref={browserEntryButtonRef}
          type="button"
          data-testid="browser-window-entry"
          aria-label="打开浏览器窗口"
          onPointerDown={browserEntryDragHandlers.onPointerDown}
          onPointerMove={browserEntryDragHandlers.onPointerMove}
          onPointerUp={browserEntryDragHandlers.onPointerUp}
          onPointerCancel={browserEntryDragHandlers.onPointerCancel}
          onTouchStart={browserEntryDragHandlers.onTouchStart}
          onTouchMove={browserEntryDragHandlers.onTouchMove}
          onTouchEnd={browserEntryDragHandlers.onTouchEnd}
          onTouchCancel={browserEntryDragHandlers.onTouchCancel}
          onClick={() => {
return (suppressBrowserEntryClickRef.current) ? (() => {
              return;
            })() : (phase === 'closed') ? (() => {
              onOpenBrowserEntry();
              return;
            })() : (() => {
onExplicitClose();
})();
}}
          style={{
            ...styles.entryButton,
            ...styles.browserEntryButton,
            right: browserEntryOffset.x === null ? 70 : 'auto',
            bottom: browserEntryOffset.y === null ? `${92 + Math.max(0, bottomInsetPx)}px` : 'auto',
            left: browserEntryOffset.x === null ? 'auto' : `${browserEntryOffset.x}px`,
            top: browserEntryOffset.y === null ? 'auto' : `${browserEntryOffset.y}px`,
          }}
        >
          Web
        </AmbientButton>
      ) : null}
    </>
  );
})();
}

export interface RemoteWindowConnectingOverlayProps {
  phase: 'targetEnumerating' | 'pickerOpen';
  errorMessage?: string | null;
  hostUnlockPrompt?: RemoteWindowHostUnlockState | null;
  onSubmitHostUnlock?: (request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>) => void;
  onClearSavedHostUnlock?: () => void;
  onRetry: () => void;
  onClose: () => void;
}

export function RemoteWindowConnectingOverlay({
  phase,
  errorMessage,
  hostUnlockPrompt,
  onSubmitHostUnlock,
  onClearSavedHostUnlock,
  onRetry,
  onClose,
}: RemoteWindowConnectingOverlayProps) {
  return (
    <div data-testid="remote-window-connecting-overlay" style={{ position: 'fixed', inset: 0, zIndex: 92, display: 'grid', placeItems: 'center', background: 'rgba(5, 9, 15, 0.88)', color: '#f3f6fb', padding: 20 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center', maxWidth: 320, textAlign: 'center' }}>
        <div data-testid={phase === 'targetEnumerating' ? 'remote-window-picker-loading' : 'remote-window-picker-error'} style={{ fontSize: 15, fontWeight: 700 }}>
          {phase === 'targetEnumerating' ? '正在连接桌面串流…' : errorMessage || '暂无可用桌面目标'}
        </div>
        {phase === 'pickerOpen' && hostUnlockPrompt && onSubmitHostUnlock ? (
          <RemoteWindowHostUnlockCard
            prompt={hostUnlockPrompt}
            onSubmit={onSubmitHostUnlock}
            onClearSaved={onClearSavedHostUnlock}
          />
        ) : null}
        <div style={{ display: 'flex', gap: 10 }}>
          {phase === 'pickerOpen' ? <AmbientButton type="button" onClick={onRetry} style={styles.headerButton}>重试</AmbientButton> : null}
          <AmbientButton type="button" aria-label="关闭远程窗口选择" onClick={onClose} style={styles.headerButton}>关闭</AmbientButton>
        </div>
      </div>
    </div>
  );
}
