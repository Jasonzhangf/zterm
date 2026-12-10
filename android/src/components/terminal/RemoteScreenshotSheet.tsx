import { useState, useRef, useCallback, useEffect } from 'react';
import { mobileTheme } from '../../lib/mobile-ui';
import {
  projectRemoteScreenshotSheetView,
  type RemoteScreenshotPreviewState,
} from '../../lib/remote-screenshot-preview-runtime';
import { AmbientButton } from '../ambient';

interface RemoteScreenshotSheetProps {
  state: RemoteScreenshotPreviewState | null;
  onSave: () => void;
  onDiscard: () => void;
}

export function RemoteScreenshotSheet({
  state,
  onSave,
  onDiscard,
}: RemoteScreenshotSheetProps) {
  const [zoomed, setZoomed] = useState(false);
  const [scale, setScale] = useState(1);
  const [translate, setTranslate] = useState({ x: 0, y: 0 });
  const lastTouchRef = useRef<{ dist: number; x: number; y: number; scale: number; tx: number; ty: number } | null>(null);
  const imgContainerRef = useRef<HTMLDivElement | null>(null);

  // Reset zoom when preview changes
  useEffect(() => {
    setZoomed(false);
    setScale(1);
    setTranslate({ x: 0, y: 0 });
  }, [state?.previewDataUrl]);

  const handlePinchStart = useCallback((e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      lastTouchRef.current = {
        dist,
        x: (t0.clientX + t1.clientX) / 2,
        y: (t0.clientY + t1.clientY) / 2,
        scale,
        tx: translate.x,
        ty: translate.y,
      };
    } else if (e.touches.length === 1 && scale > 1) {
      lastTouchRef.current = {
        dist: 0,
        x: e.touches[0].clientX,
        y: e.touches[0].clientY,
        scale,
        tx: translate.x,
        ty: translate.y,
      };
    }
  }, [scale, translate]);

  const handlePinchMove = useCallback((e: React.TouchEvent) => {
    const last = lastTouchRef.current;
    if (!last) return;

    if (e.touches.length === 2 && last.dist > 0) {
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
      const newScale = Math.max(1, Math.min(5, last.scale * (dist / last.dist)));
      setScale(newScale);
      if (newScale <= 1) {
        setTranslate({ x: 0, y: 0 });
      }
    } else if (e.touches.length === 1 && scale > 1) {
      const dx = e.touches[0].clientX - last.x;
      const dy = e.touches[0].clientY - last.y;
      setTranslate({
        x: last.tx + dx,
        y: last.ty + dy,
      });
    }
  }, [scale]);

  const handlePinchEnd = useCallback(() => {
    lastTouchRef.current = null;
    if (scale <= 1.05) {
      setScale(1);
      setTranslate({ x: 0, y: 0 });
    }
  }, [scale]);

  if (!state) {
    return null;
  }

  const view = projectRemoteScreenshotSheetView(state);
  const copy = { title: view.title, detail: view.detail };
  const busy = view.busy;
  const steps = view.steps;
  const hasPreview = Boolean(state.previewDataUrl);

  if (zoomed && hasPreview) {
    return (
      <div
        data-testid="remote-screenshot-zoomed"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 200,
          background: '#000',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          touchAction: 'none',
        }}
        onTouchStart={handlePinchStart}
        onTouchMove={handlePinchMove}
        onTouchEnd={handlePinchEnd}
        onDoubleClick={() => {
          if (scale > 1) {
            setScale(1);
            setTranslate({ x: 0, y: 0 });
          } else {
            setScale(2.5);
          }
        }}
      >
        <img
          data-testid="remote-screenshot-zoomed-image"
          src={state.previewDataUrl!}
          alt={state.fileName}
          style={{
            maxWidth: '100%',
            maxHeight: '100%',
            objectFit: 'contain',
            transform: `scale(${scale}) translate(${translate.x / scale}px, ${translate.y / scale}px)`,
            transition: lastTouchRef.current ? 'none' : 'transform 0.2s ease-out',
          }}
        />
        <AmbientButton
          type="button"
          onClick={() => {
            setZoomed(false);
            setScale(1);
            setTranslate({ x: 0, y: 0 });
          }}
          style={{
            position: 'absolute',
            top: 'env(safe-area-inset-top, 12px)',
            right: '12px',
            width: '36px',
            height: '36px',
            borderRadius: '999px',
            background: 'rgba(0,0,0,0.6)',
            border: '1px solid rgba(255,255,255,0.2)',
            color: '#fff',
            fontSize: '18px',
            fontWeight: 800,
            cursor: 'pointer',
            display: 'grid',
            placeItems: 'center',
          }}
        >
          ✕
        </AmbientButton>
      </div>
    );
  }

  return (
    <div
      data-testid="remote-screenshot-sheet"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 112,
        background: 'var(--zterm-sheet-overlay)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'stretch',
      }}
    >
      <div
        style={{
          width: '100%',
          maxHeight: '84vh',
          borderTopLeftRadius: '22px',
          borderTopRightRadius: '22px',
          border: '1px solid var(--zterm-settings-border)',
          background: 'var(--zterm-settings-surface)',
          boxShadow: 'var(--zterm-settings-shadow)',
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '14px 16px 10px' }}>
          <div style={{ color: 'var(--zterm-settings-text)', fontSize: '17px', fontWeight: 800 }}>{copy.title}</div>
          <div style={{ marginTop: '4px', color: mobileTheme.colors.textSecondary, fontSize: '13px' }}>
            {copy.detail}
          </div>
          <div
            style={{
              marginTop: '12px',
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: '8px',
            }}
          >
            {steps.map((step) => (
              <div
                key={step.key}
                data-testid={`remote-screenshot-step-${step.key}`}
                data-step-status={step.status}
                style={{
                  borderRadius: '12px',
                  border: step.status === 'done'
                    ? '1px solid var(--zterm-settings-accent-border)'
                    : step.status === 'error'
                      ? '1px solid var(--zterm-settings-danger-border)'
                    : step.status === 'active'
                    ? '1px solid var(--zterm-settings-accent-border)'
                      : '1px solid var(--zterm-settings-border)',
                  background: step.status === 'done'
                    ? 'var(--zterm-skeu-material-active)'
                    : step.status === 'error'
                      ? 'var(--zterm-settings-danger-soft)'
                    : step.status === 'active'
                      ? 'var(--zterm-skeu-material-active)'
                      : 'var(--zterm-skeu-material)',
                  padding: '8px 6px',
                }}
              >
                <div
                  style={{
                    color: step.status === 'done'
                      ? mobileTheme.colors.accent
                      : step.status === 'error'
                        ? 'var(--zterm-settings-danger)'
                      : step.status === 'active'
                        ? 'var(--zterm-settings-accent)'
                        : mobileTheme.colors.textSecondary,
                    fontSize: '11px',
                    fontWeight: 800,
                    textAlign: 'center',
                  }}
                >
                  {step.label}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div
          ref={imgContainerRef}
          style={{
            padding: '0 12px 12px',
          }}
        >
          <div
            data-testid="remote-screenshot-preview-area"
            style={{
              minHeight: '220px',
              maxHeight: '56vh',
              borderRadius: '18px',
              border: '1px solid var(--zterm-settings-border)',
              background: 'var(--zterm-settings-video-bg)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
              cursor: hasPreview ? 'zoom-in' : 'default',
            }}
            onClick={() => { if (hasPreview) setZoomed(true); }}
          >
            {state.previewDataUrl ? (
              <img
                data-testid="remote-screenshot-preview-image"
                src={state.previewDataUrl}
                alt={state.fileName}
                style={{
                  maxWidth: '100%',
                  maxHeight: '56vh',
                  objectFit: 'contain',
                  display: 'block',
                }}
              />
            ) : state.phase === 'failed' ? (
              <div
                data-testid="remote-screenshot-error"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '10px',
                  color: 'var(--zterm-settings-danger)',
                  fontSize: '14px',
                  padding: '0 20px',
                  textAlign: 'center',
                }}
              >
                <div
                  style={{
                    width: '32px',
                    height: '32px',
                    borderRadius: '999px',
                    background: 'var(--zterm-settings-danger-soft)',
                    color: 'var(--zterm-settings-danger)',
                    display: 'grid',
                    placeItems: 'center',
                    fontSize: '18px',
                    fontWeight: 800,
                  }}
                >
                  !
                </div>
                <div>{copy.detail}</div>
              </div>
            ) : (
              <div
                data-testid="remote-screenshot-progress"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '12px',
                  color: 'var(--zterm-settings-muted)',
                  fontSize: '14px',
                }}
              >
                <div
                  style={{
                    width: '28px',
                    height: '28px',
                    borderRadius: '999px',
                    border: '3px solid color-mix(in srgb, var(--zterm-settings-accent) 22%, transparent)',
                    borderTopColor: 'var(--zterm-settings-accent)',
                    animation: 'zterm-remote-shot-spin 0.9s linear infinite',
                  }}
                />
                <div>{copy.detail}</div>
              </div>
            )}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            gap: '10px',
            padding: '0 12px calc(14px + env(safe-area-inset-bottom, 0px))',
          }}
        >
          <AmbientButton
            type="button"
            onClick={onDiscard}
            disabled={busy}
            style={{
              flex: 1,
              minHeight: '44px',
              borderRadius: '14px',
              border: '1px solid var(--zterm-settings-border)',
              background: 'var(--zterm-settings-field)',
              color: 'var(--zterm-settings-text)',
              fontWeight: 700,
              opacity: busy ? 0.45 : 1,
              cursor: busy ? 'not-allowed' : 'pointer',
            }}
          >
            {state.phase === 'failed' ? '关闭' : '丢弃'}
          </AmbientButton>
          <AmbientButton
            type="button"
            onClick={onSave}
            disabled={state.phase !== 'preview-ready'}
            style={{
              flex: 1,
              minHeight: '44px',
              borderRadius: '14px',
              border: '1px solid var(--zterm-settings-accent-border)',
              background: 'var(--zterm-skeu-material)',
              color: 'var(--zterm-settings-accent)',
              fontWeight: 800,
              opacity: state.phase === 'preview-ready' ? 1 : 0.45,
              cursor: state.phase === 'preview-ready' ? 'pointer' : 'not-allowed',
            }}
          >
            保存到下载
          </AmbientButton>
        </div>
      </div>

      <style>
        {`@keyframes zterm-remote-shot-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }`}
      </style>
    </div>
  );
}
