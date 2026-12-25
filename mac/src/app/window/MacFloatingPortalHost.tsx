// @policy-table
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { globalRenderPortRegistry, type BridgeSettings, type EditableHost, type Host } from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import { FLOATING_ASPECT_DEADBAND, formatAspectRatioLabel } from '../../operators/mac-floating-window-policy';
import type { MacRuntimeRegistry } from '../runtime/MacRuntimeRegistry';
import type { MacRuntimeKey } from '../workspace/workspace-store';
import type { MacWorkbenchTab } from '../workbench';
import { MacRemoteWindowStage } from '../remote-window/MacRemoteWindowStage';
import { buildMacRemoteStreamScope } from '../workspace/workbench-model';

export interface MacFloatingPortalSizeInput {
  readonly aspectRatio: number;
  readonly isTouchTarget: boolean;
  readonly contentWidth?: number;
  readonly contentHeight?: number;
}

export interface MacFloatingPortalSizeSpec {
  readonly width: number;
  readonly height: number;
}

// @table:decisions module=MacFloatingPortalHost object=MacWorkbench
export const MAC_FLOATING_PORTAL_SIZE_TABLE: readonly {
  readonly isPortraitOrTouch: boolean | null;
  readonly maxW: number;
  readonly maxH: number;
  readonly defaultW: number;
  readonly defaultH: number;
}[] = Object.freeze([
  { isPortraitOrTouch: true, maxW: 440, maxH: 880, defaultW: 390, defaultH: 820 },
  { isPortraitOrTouch: false, maxW: 820, maxH: 540, defaultW: 760, defaultH: 480 },
]);

export const FLOATING_PORTAL_HEADER_HEIGHT = 32;

export function resolveMacFloatingPortalSize(input: MacFloatingPortalSizeInput): MacFloatingPortalSizeSpec {
  const safeRatio = Number.isFinite(input.aspectRatio) && input.aspectRatio > 0 ? input.aspectRatio : 16 / 10;
  const isPortraitOrTouch = Boolean(input.isTouchTarget || safeRatio < 0.85);
  const spec = decideWorkspaceExact(MAC_FLOATING_PORTAL_SIZE_TABLE, { isPortraitOrTouch });
  const baseW = Number.isFinite(input.contentWidth) && (input.contentWidth ?? 0) > 0
    ? Math.min(spec.maxW, Math.round(input.contentWidth!))
    : spec.defaultW;
  const scaledH = Math.round(baseW / safeRatio) + FLOATING_PORTAL_HEADER_HEIGHT;
  const height = Math.max(220, Math.min(spec.maxH, scaledH));
  const widthFromH = Math.round((height - FLOATING_PORTAL_HEADER_HEIGHT) * safeRatio);
  const width = Math.max(280, Math.min(spec.maxW, Math.min(baseW, Math.max(280, widthFromH))));
  return { width, height };
}

export interface MacFloatingPortalItem {
  readonly id: string;
  readonly title: string;
  readonly tab: MacWorkbenchTab;
  readonly sourceScope: string;
  readonly runtimeKey: MacRuntimeKey | null;
  readonly hostEndpoint: EditableHost | null;
  readonly childWindow: Window;
  readonly portalRoot: HTMLElement;
  readonly initialAspectRatio?: number;
}

export interface MacFloatingPortalHostProps {
  readonly portals: readonly MacFloatingPortalItem[];
  readonly hosts: Host[];
  readonly runtimeRegistry: MacRuntimeRegistry;
  readonly bridgeSettings: BridgeSettings;
  readonly onDockBack: (portalId: string) => void;
  readonly onClosePortal: (portalId: string) => void;
  readonly dockingBackIdsRef: React.MutableRefObject<Set<string>>;
}

export function syncPortalDocumentStyles(sourceDoc: Document, targetDoc: Document, title: string): void {
  targetDoc.title = title || 'ZTerm Float';
  targetDoc.documentElement.className = sourceDoc.documentElement.className;
  targetDoc.documentElement.style.cssText = sourceDoc.documentElement.style.cssText;
  targetDoc.body.style.margin = '0';
  targetDoc.body.style.padding = '0';
  targetDoc.body.style.overflow = 'hidden';
  targetDoc.body.style.background = '#0b1020';
  targetDoc.body.style.color = '#e2e8f0';
  targetDoc.body.style.height = '100vh';
  targetDoc.body.style.width = '100vw';
  targetDoc.head.querySelectorAll('[data-zterm-portal-style="true"]').forEach((node) => node.remove());
  sourceDoc.querySelectorAll('style, link[rel="stylesheet"]').forEach((node) => {
    const cloned = targetDoc.importNode(node, true) as HTMLElement;
    cloned.setAttribute('data-zterm-portal-style', 'true');
    targetDoc.head.appendChild(cloned);
  });
}

function SingleFloatingPortal({
  item,
  runtimeRegistry,
  bridgeSettings,
  onDockBack,
  onClosePortal,
  dockingBackIdsRef,
}: {
  readonly item: MacFloatingPortalItem;
  readonly runtimeRegistry: MacRuntimeRegistry;
  readonly bridgeSettings: BridgeSettings;
  readonly onDockBack: (portalId: string) => void;
  readonly onClosePortal: (portalId: string) => void;
  readonly dockingBackIdsRef: React.MutableRefObject<Set<string>>;
}) {
  const onCloseRef = useRef(onClosePortal);
  onCloseRef.current = onClosePortal;
  const lastAspectRatioRef = useRef<number | null>(
    typeof item.initialAspectRatio === 'number' && Number.isFinite(item.initialAspectRatio) && item.initialAspectRatio > 0
      ? item.initialAspectRatio
      : null,
  );
  const [aspectLabel, setAspectLabel] = useState<string | null>(() => (
    lastAspectRatioRef.current !== null
      ? formatAspectRatioLabel(Math.round(lastAspectRatioRef.current * 1000), 1000, lastAspectRatioRef.current)
      : null
  ));

  useLayoutEffect(() => {
    syncPortalDocumentStyles(document, item.childWindow.document, item.title);
  }, [item.childWindow, item.title]);

  useEffect(() => {
    const win = item.childWindow;
    const ownerId = `mac-portal:${item.id}`;
    globalRenderPortRegistry.retainScope(item.sourceScope, ownerId);
    const handleUnload = () => {
      const isDockingBack = dockingBackIdsRef.current.has(item.id);
      dockingBackIdsRef.current.delete(item.id);
      isDockingBack ? undefined : onCloseRef.current(item.id);
    };
    win.addEventListener('beforeunload', handleUnload);
    return () => {
      win.removeEventListener('beforeunload', handleUnload);
      globalRenderPortRegistry.unretainScope(item.sourceScope, ownerId);
    };
  }, [dockingBackIdsRef, item.childWindow, item.id, item.sourceScope]);

  const handleContentAspectRatioChange = (dims: { width: number; height: number; source: 'video' | 'slot' | 'target' }) => {
    const valid = Number.isFinite(dims.width) && Number.isFinite(dims.height) && dims.width > 0 && dims.height > 0;
    const nextRatio = valid ? dims.width / dims.height : 0;
    const changed = valid && (
      lastAspectRatioRef.current === null
      || Math.abs(nextRatio - lastAspectRatioRef.current) > FLOATING_ASPECT_DEADBAND
    );
    changed && (() => {
      lastAspectRatioRef.current = nextRatio;
      setAspectLabel(formatAspectRatioLabel(dims.width, dims.height, nextRatio));
      void window.ztermMac?.windowManager?.setFloatingPortalAspectRatio?.({
        portalId: item.id,
        aspectRatio: nextRatio,
        chromeHeight: FLOATING_PORTAL_HEADER_HEIGHT,
      });
    })();
  };

  const transport = item.runtimeKey ? runtimeRegistry.getRuntime(item.runtimeKey) : null;
  const sourceKind = item.tab.remoteStreamSourceKind
    ?? (item.tab.preferredTargetKind === 'browser' ? 'browser' : undefined);

  return createPortal(
    <div
      data-testid={`mac-floating-portal-${item.id}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        background: '#0b1020',
        color: '#e2e8f0',
      }}
    >
      <header
        data-testid="mac-floating-portal-header"
        style={{
          height: FLOATING_PORTAL_HEADER_HEIGHT,
          minHeight: FLOATING_PORTAL_HEADER_HEIGHT,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '0 10px',
          background: 'rgba(15, 23, 42, 0.96)',
          borderBottom: '1px solid rgba(148, 163, 184, 0.2)',
          userSelect: 'none',
          boxSizing: 'border-box',
        }}
      >
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {item.title}
          </span>
          {aspectLabel ? (
            <span
              className="mac-floating-window-header__ratio"
              data-testid="mac-floating-portal-ratio"
            >
              {aspectLabel}
            </span>
          ) : null}
        </span>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            data-testid="mac-floating-portal-dock-back"
            onClick={() => onDockBack(item.id)}
            style={{
              height: 22,
              padding: '0 8px',
              borderRadius: 6,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              background: 'rgba(30, 41, 59, 0.9)',
              color: '#e2e8f0',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            收回主窗口
          </button>
          <button
            type="button"
            data-testid="mac-floating-portal-close"
            aria-label={`关闭 ${item.title}`}
            onClick={() => onClosePortal(item.id)}
            style={{
              width: 22,
              height: 22,
              borderRadius: 6,
              border: 'none',
              background: 'transparent',
              color: '#cbd5e1',
              fontSize: 14,
              lineHeight: 1,
              cursor: 'pointer',
            }}
          >
            ×
          </button>
        </div>
      </header>
      <div style={{ flex: 1, minHeight: 0, minWidth: 0, position: 'relative', overflow: 'hidden' }}>
        <MacRemoteWindowStage
          open
          embedded
          isFloatingWindow
          active
          persistKey={item.sourceScope}
          streamSourceKind={sourceKind}
          sourcePersistKey={item.runtimeKey && item.tab.remoteStreamSourceKey
            ? buildMacRemoteStreamScope(item.runtimeKey, item.tab.remoteStreamSourceKey)
            : undefined}
          slotCrop={item.tab.remoteStreamSlot}
          dedicatedStreamMode={item.tab.remoteStreamMode}
          dedicatedTargetId={item.tab.remoteStreamTargetId}
          preferredAppName={item.tab.remoteStreamAppName}
          preferredAppBundleId={item.tab.remoteStreamAppBundleId}
          preferredSelectedTargetIds={item.tab.remoteStreamSelectedTargetIds}
          preferredSelectedApps={item.tab.remoteStreamSelectedApps}
          thumbHostKey={item.tab.persistedHostId || item.hostEndpoint?.bridgeHost}
          hostEndpoint={item.hostEndpoint}
          preferBrowserTarget={item.tab.preferredTargetKind === 'browser'}
          transport={transport}
          onReconnectTransport={item.runtimeKey ? () => { runtimeRegistry.reconnectRuntime(item.runtimeKey!); } : undefined}
          bridgeSettings={bridgeSettings}
          onContentAspectRatioChange={handleContentAspectRatioChange}
          onClose={() => onClosePortal(item.id)}
        />
      </div>
    </div>,
    item.portalRoot,
  );
}

export function MacFloatingPortalHost(props: MacFloatingPortalHostProps) {
  return props.portals.length === 0 ? null : (
    <>
      {props.portals.map((item) => (
        <SingleFloatingPortal
          key={item.id}
          item={item}
          runtimeRegistry={props.runtimeRegistry}
          bridgeSettings={props.bridgeSettings}
          onDockBack={props.onDockBack}
          onClosePortal={props.onClosePortal}
          dockingBackIdsRef={props.dockingBackIdsRef}
        />
      ))}
    </>
  );
}
