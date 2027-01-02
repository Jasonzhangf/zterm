import { useCallback, useEffect, useMemo, useRef } from 'react';
import { buildMediaSourceKey } from '@zterm/shared';
import {
  bindPaneAliasToDecodedSource,
  type FloatingLiveSurfaceSessionContext,
} from '../lib/floating-live-surface-registry';
import { resolveWorkspaceHostByConnectionRef } from '../lib/workspace-persistence';
import type { RemoteWindowOverlayProps, TerminalRemoteWindowSlot } from '../lib/plugin-remote-window/remote-window-contract';
import type { Host, WorkspaceContent } from '../lib/types';
import type { TerminalPageProps } from './terminal-page-types';
import { WorkspaceStreamPane } from './WorkspaceStreamPane';

export interface DetachedFloatingStreamHostProps {
  readonly paneKey: string;
  readonly content: Exclude<WorkspaceContent, { kind: 'tui' }>;
  readonly workspaceControls: TerminalPageProps['workspaceControls'];
  readonly workspaceHosts: TerminalPageProps['workspaceHosts'];
  readonly onPrepareStreamHost?: (host: Host) => string | void;
  readonly renderRemoteWindow?: TerminalRemoteWindowSlot['render'];
  readonly onRequestRemoteWindowStreamStart: TerminalPageProps['onRequestRemoteWindowStreamStart'];
  readonly appForegroundActive?: boolean;
  readonly requestTargets?: RemoteWindowOverlayProps['requestTargets'];
  readonly updateStreamQuality?: RemoteWindowOverlayProps['updateStreamQuality'];
  readonly setBrowserUserAgentRequest?: RemoteWindowOverlayProps['setBrowserUserAgentRequest'];
  readonly updateFocus?: RemoteWindowOverlayProps['updateFocus'];
  readonly stopStream?: RemoteWindowOverlayProps['stopStream'];
  readonly closeRemoteWindowStream?: RemoteWindowOverlayProps['closeRemoteWindowStream'];
  readonly unlockRemoteHost?: RemoteWindowOverlayProps['unlockRemoteHost'];
  readonly sendInput?: RemoteWindowOverlayProps['sendInput'];
  readonly resizeTargetWindow?: RemoteWindowOverlayProps['resizeTargetWindow'];
  readonly sendStageControl?: RemoteWindowOverlayProps['sendStageControl'];
  readonly onRemoteWindowMessage?: RemoteWindowOverlayProps['onRemoteWindowMessage'];
  readonly onRequestKeyboard?: RemoteWindowOverlayProps['onRequestKeyboard'];
  readonly floatingInputOwner?: boolean;
  readonly bottomInsetPx?: number;
  readonly bottomChromeInsetPx?: number;
  readonly keyboardOcclusionPx?: number;
  readonly onImagePaste?: RemoteWindowOverlayProps['onImagePaste'];
  readonly onFileAttach?: RemoteWindowOverlayProps['onFileAttach'];
  readonly renderStreamQuickBar?: RemoteWindowOverlayProps['renderStreamQuickBar'];
}

export function DetachedFloatingStreamHost({
  paneKey,
  content,
  workspaceControls,
  workspaceHosts,
  onPrepareStreamHost,
  renderRemoteWindow,
  onRequestRemoteWindowStreamStart,
  appForegroundActive = true,
  requestTargets,
  updateStreamQuality,
  setBrowserUserAgentRequest,
  updateFocus,
  stopStream,
  closeRemoteWindowStream,
  unlockRemoteHost,
  sendInput,
  resizeTargetWindow,
  sendStageControl,
  onRemoteWindowMessage,
  onRequestKeyboard,
  floatingInputOwner = false,
  bottomInsetPx = 0,
  bottomChromeInsetPx = 0,
  keyboardOcclusionPx = 0,
  onImagePaste,
  onFileAttach,
  renderStreamQuickBar,
}: DetachedFloatingStreamHostProps) {
  const sessionCtxRef = useRef<FloatingLiveSurfaceSessionContext | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measuredAspectRef = useRef<number | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    sessionCtxRef.current = null;
    measuredAspectRef.current = null;
  }, [paneKey]);

  const bindContainerRef = useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
    if (unsubRef.current) {
      unsubRef.current();
      unsubRef.current = null;
    }
    if (!node) {
      return;
    }
    const resolvedHost = resolveWorkspaceHostByConnectionRef(workspaceHosts ?? [], content.connectionRef);
    const canonicalHostKey = resolvedHost?.daemonHostId || content.connectionRef;
    unsubRef.current = bindPaneAliasToDecodedSource(
      paneKey,
      buildMediaSourceKey(canonicalHostKey, content.targetRef),
      {
        getDrawable: () => {
          const focusCanvas = node.querySelector('[data-testid="remote-window-focus-display-canvas"]');
          const validFocusCanvas = focusCanvas instanceof HTMLCanvasElement
            && focusCanvas.width > 0
            && focusCanvas.height > 0
            && focusCanvas.style.opacity !== '0'
            ? focusCanvas
            : null;
          const videoEl = node.querySelector('[data-testid="remote-window-video"]');
          const validVideo = videoEl instanceof HTMLVideoElement
            && videoEl.readyState >= 2
            && videoEl.videoWidth > 0
            && videoEl.videoHeight > 0
            ? videoEl
            : null;
          return validVideo ?? validFocusCanvas;
        },
        getSourceAspect: () => {
          const videoEl = node.querySelector('[data-testid="remote-window-video"]');
          if (videoEl instanceof HTMLVideoElement
            && videoEl.readyState >= 2
            && videoEl.videoWidth > 0
            && videoEl.videoHeight > 0) {
            return videoEl.videoWidth / videoEl.videoHeight;
          }
          const focusCanvas = node.querySelector('[data-testid="remote-window-focus-display-canvas"]');
          if (focusCanvas instanceof HTMLCanvasElement && focusCanvas.width > 0 && focusCanvas.height > 0) {
            const parsed = Number(focusCanvas.dataset?.paneSourceAspect);
            return Number.isFinite(parsed) && parsed > 0 ? parsed : focusCanvas.width / focusCanvas.height;
          }
          return measuredAspectRef.current;
        },
        getSessionContext: () => sessionCtxRef.current,
      },
    );
  }, [content.connectionRef, content.targetRef, paneKey, workspaceHosts]);

  useEffect(() => () => {
    if (unsubRef.current) {
      unsubRef.current();
      unsubRef.current = null;
    }
  }, []);

  const noopSelect = useCallback(() => {}, []);

  const overlay = useMemo<RemoteWindowOverlayProps>(() => ({
    workspacePane: true,
    workspaceFocused: false,
    floatingInputOwner,
    workspacePreviewVisible: true,
    workspaceSlotId: paneKey,
    appForegroundActive,
    bottomInsetPx,
    bottomChromeInsetPx,
    keyboardOcclusionPx,
    requestTargets,
    startStream: onRequestRemoteWindowStreamStart,
    updateStreamQuality,
    setBrowserUserAgentRequest,
    updateFocus,
    stopStream,
    closeRemoteWindowStream,
    unlockRemoteHost,
    sendInput,
    resizeTargetWindow,
    sendStageControl,
    onRemoteWindowMessage,
    onRequestKeyboard,
    onImagePaste,
    onFileAttach,
    renderStreamQuickBar,
    onStreamPlaying: (_sessionId, target) => {
      const rawW = (typeof target.sourcePixelWidth === 'number' && target.sourcePixelWidth > 0)
        ? target.sourcePixelWidth
        : target.videoTarget.windowBoundsTopLeftPx?.width ?? 0;
      const rawH = (typeof target.sourcePixelHeight === 'number' && target.sourcePixelHeight > 0)
        ? target.sourcePixelHeight
        : target.videoTarget.windowBoundsTopLeftPx?.height ?? 0;
      if (rawW > 0 && rawH > 0) {
        measuredAspectRef.current = rawW / rawH;
      }
    },
    onInputContextChange: (context) => {
      if (context) {
        sessionCtxRef.current = {
          sessionId: context.sessionId,
          streamId: context.streamId,
          targetId: context.targetId,
          pasteShortcut: context.pasteShortcut,
        };
      }
    },
    onStreamSessionContextChange: (context) => {
      sessionCtxRef.current = context;
    },
  }), [
    appForegroundActive,
    bottomChromeInsetPx,
    bottomInsetPx,
    closeRemoteWindowStream,
    floatingInputOwner,
    keyboardOcclusionPx,
    onFileAttach,
    onImagePaste,
    onRemoteWindowMessage,
    onRequestKeyboard,
    onRequestRemoteWindowStreamStart,
    paneKey,
    renderStreamQuickBar,
    requestTargets,
    resizeTargetWindow,
    sendInput,
    sendStageControl,
    setBrowserUserAgentRequest,
    stopStream,
    unlockRemoteHost,
    updateFocus,
    updateStreamQuality,
  ]);

  return (
    <div
      ref={bindContainerRef}
      data-testid="detached-floating-stream-host"
      aria-hidden="true"
      style={{
        position: 'fixed',
        left: -9999,
        top: -9999,
        width: 390,
        height: 844,
        opacity: 0.001,
        pointerEvents: 'none',
        overflow: 'hidden',
        zIndex: -1,
      }}
    >
      <WorkspaceStreamPane
        key={paneKey}
        slot={paneKey}
        content={content}
        isDetachedFloatingHost
        workspaceControls={workspaceControls}
        workspaceHosts={workspaceHosts}
        onPrepareStreamHost={onPrepareStreamHost}
        renderRemoteWindow={renderRemoteWindow}
        onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
        select={noopSelect}
        overlay={overlay}
      />
    </div>
  );
}
