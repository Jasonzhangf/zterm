import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { BridgeSettings, RemoteWindowCanvasLayoutV1, RemoteWindowStreamTargetManifest } from '@zterm/shared';
import { normalizeStreamVideoPoint, projectStreamInputPoint } from '@zterm/shared/workspace/stream-input-point';
import { useMacRuntimeState, type MacRuntimeRegistry } from '../runtime/MacRuntimeRegistry';
import type { MacRuntimeKey } from '../workspace/workspace-store';
import { EMPTY_MAC_STREAM, MacRemoteWindowClient, type MacStreamRoute } from './MacRemoteWindowClient';

const pointerButtons = ['left', 'middle', 'right'] as const;

function pointerPoint(
  video: HTMLVideoElement,
  target: RemoteWindowStreamTargetManifest,
  layout: RemoteWindowCanvasLayoutV1 | undefined,
  clientX: number,
  clientY: number,
) {
  const point = normalizeStreamVideoPoint(video, clientX, clientY);
  if (!point) return null;
  const source = target.videoTarget.cropRectTopLeftPx ?? target.videoTarget.windowBoundsTopLeftPx;
  return projectStreamInputPoint(
    { ...source, ...layout?.canvasSize },
    point.normalizedX,
    point.normalizedY,
  );
}

export function MacRemoteWindowStage({ registry, bridgeSettings, runtimeKey, visible }: {
  registry: MacRuntimeRegistry;
  bridgeSettings: BridgeSettings;
  runtimeKey: MacRuntimeKey | null;
  visible: boolean;
}) {
  const { connection } = useMacRuntimeState(registry, runtimeKey);
  const runtime = registry.getRuntime(runtimeKey);
  const video = useRef<HTMLVideoElement>(null);
  const pointers = useRef(new Map<number, {
    point: NonNullable<ReturnType<typeof pointerPoint>>;
    button: typeof pointerButtons[number];
  }>());
  const [client, setClient] = useState<MacRemoteWindowClient | null>(null);
  const [snapshot, setSnapshot] = useState(EMPTY_MAC_STREAM);
  const [targetId, setTargetId] = useState('');
  const [route, setRoute] = useState<MacStreamRoute>('auto');
  const connected = connection.status === 'connected';

  useEffect(() => {
    if (!runtime) return;
    const next = new MacRemoteWindowClient(runtime, setSnapshot);
    setClient(next);
    return () => next.dispose();
  }, [runtime]);

  useEffect(() => {
    if (connected && visible) client?.requestTargets();
  }, [client, connected, visible]);

  useEffect(() => {
    if (video.current) video.current.srcObject = snapshot.media;
  }, [snapshot.media]);

  const target = snapshot.targets.find((item) => item.streamTargetId === targetId) ?? snapshot.targets[0];
  const idle = snapshot.phase === 'idle';
  const playing = snapshot.phase === 'playing';

  useEffect(() => {
    if (playing) return;
    for (const id of pointers.current.keys()) {
      if (video.current?.hasPointerCapture(id)) video.current.releasePointerCapture(id);
    }
    pointers.current.clear();
  }, [playing]);

  function pointer(event: PointerEvent<HTMLVideoElement>, phase: 'down' | 'up' | 'move') {
    if (!target || !playing) return;
    const held = pointers.current.get(event.pointerId);
    const point = pointerPoint(event.currentTarget, target, snapshot.canvasLayout, event.clientX, event.clientY);
    if (phase === 'up') {
      if (!held) return;
      pointers.current.delete(event.pointerId);
      client?.input({
        kind: 'pointer', phase: 'up', pointerId: event.pointerId,
        button: held.button, buttons: 0, ...(event.type === 'pointerup' && point ? point : held.point),
      });
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      return;
    }
    if (!point) return;
    if (phase === 'down') {
      const button = pointerButtons[event.button];
      if (!button || held) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      pointers.current.set(event.pointerId, { point, button });
      event.currentTarget.focus();
    } else if (held) held.point = point;
    client?.input({
      kind: 'pointer', phase, pointerId: event.pointerId,
      button: pointerButtons[event.button] ?? 'none', buttons: event.buttons, ...point,
    }, phase === 'move');
  }

  function key(event: KeyboardEvent<HTMLVideoElement>, phase: 'down' | 'up') {
    if (!playing || event.key === 'Tab') return;
    event.preventDefault();
    client?.input({
      kind: 'key', phase, key: event.key, code: event.code,
      shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey,
      repeat: event.repeat,
      ...(event.key.length === 1 && !event.ctrlKey && !event.metaKey ? { text: event.key } : {}),
    });
  }

  return (
    <div className="mac-stream-stage" data-testid="mac-remote-window-stage" hidden={!visible}>
      <div className="mac-terminal-meta mac-stream-controls">
        <select aria-label="Stream window" disabled={!idle || !target} value={target?.streamTargetId ?? ''}
          onChange={(event) => setTargetId(event.currentTarget.value)}>
          {snapshot.targets.length === 0 && <option value="">No windows</option>}
          {snapshot.targets.map((item) => (
            <option key={item.streamTargetId} value={item.streamTargetId}>
              {item.videoTarget.title || item.videoTarget.ownerName || 'Untitled window'}
            </option>
          ))}
        </select>
        <select aria-label="Stream network route" disabled={!idle} value={route}
          onChange={(event) => {
            const selected = event.currentTarget.value;
            setRoute(selected === 'direct' || selected === 'relay' ? selected : 'auto');
          }}>
          <option value="auto">Auto</option>
          <option value="direct">Direct only</option>
          <option value="relay">TURN only</option>
        </select>
        {idle ? (
          <>
            <button type="button" className="mac-terminal-control" disabled={!connected} onClick={() => client?.requestTargets()}>Refresh windows</button>
            <button type="button" className="mac-terminal-control" disabled={!connected || !target}
              onClick={() => { if (target) client?.start(target, bridgeSettings, route); }}>Start Stream</button>
          </>
        ) : (
          <button type="button" className="mac-terminal-control" disabled={!connected || snapshot.phase === 'stopping' || snapshot.phase === 'loading'}
            onClick={() => client?.stop()}>{snapshot.phase === 'cleanup-pending' ? 'Retry Stop' : 'Stop Stream'}</button>
        )}
        <select aria-label="Stream quality" disabled={!playing || snapshot.qualityPending} value={snapshot.quality}
          onChange={(event) => client?.setQuality(event.currentTarget.value === 'quality' ? 'quality' : 'smooth')}>
          <option value="smooth">Smooth</option>
          <option value="quality">Sharp</option>
        </select>
        {playing && target?.videoTarget.kind === 'app-window' && connection.status === 'connected' && (
          <button type="button" className="mac-terminal-control"
            onClick={() => {
              if (window.confirm('Close this window on the remote host?')) client?.closeWindow(connection.connectedSessionId);
            }}>Close Remote Window</button>
        )}
      </div>
      <div role="status" className="mac-stream-status">
        {snapshot.status || (!connected ? ('error' in connection && connection.error) || 'Connecting to host…' : '')}
      </div>
      <video ref={video} autoPlay playsInline muted tabIndex={playing ? 0 : -1} aria-label="Remote desktop"
        onLoadedData={() => client?.playing()}
        onPointerDown={(event) => pointer(event, 'down')}
        onPointerUp={(event) => pointer(event, 'up')}
        onPointerCancel={(event) => pointer(event, 'up')}
        onLostPointerCapture={(event) => pointer(event, 'up')}
        onPointerMove={(event) => pointer(event, 'move')}
        onContextMenu={(event) => event.preventDefault()}
        onKeyDown={(event) => key(event, 'down')}
        onKeyUp={(event) => key(event, 'up')}
        onWheel={(event) => {
          if (!target || !playing) return;
          const point = pointerPoint(event.currentTarget, target, snapshot.canvasLayout, event.clientX, event.clientY);
          if (point) client?.input({ kind: 'scroll', unit: 'pixel', deltaX: event.deltaX, deltaY: event.deltaY, ...point });
        }}
      />
    </div>
  );
}
