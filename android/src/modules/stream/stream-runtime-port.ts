import type { ReactElement } from 'react';

export type StreamQualityPreset = 'smooth' | 'balanced' | 'quality';

export type StreamTouchRoutingMode = 'direct-1x' | 'local-pan-zoom';

export interface StreamTargetItem {
  readonly targetWindowId: string;
  readonly title: string;
  readonly resolution: string;
  readonly appName?: string;
}

export interface ActiveStreamSession {
  readonly windowId: string;
  readonly streamId: string;
  readonly targetWindowId: string;
  readonly targetTitle: string;
  readonly status: 'idle' | 'negotiating' | 'streaming' | 'reconnecting';
  readonly qualityPreset: StreamQualityPreset;
  readonly fps: number;
}

export interface StreamRuntimeSnapshot {
  readonly mode: 'live' | 'mock';
  readonly connectionReady: boolean;
  readonly availableTargets: readonly StreamTargetItem[];
  readonly activeStreamByWindow: Readonly<Record<string, ActiveStreamSession>>;
}

export interface StreamTouchPayload {
  readonly kind: 'tap' | 'right-click' | 'scroll' | 'move';
  readonly normalizedX: number;
  readonly normalizedY: number;
  readonly deltaX?: number;
  readonly deltaY?: number;
}

export interface StreamStageRenderInput {
  readonly windowId: string;
  readonly focused: boolean;
  readonly touchMode: StreamTouchRoutingMode;
  readonly zoomScale: 1 | 1.25 | 1.5;
}

export interface StreamRuntimePort {
  getSnapshot(): StreamRuntimeSnapshot;
  subscribe(listener: () => void): () => void;
  refreshTargets(): Promise<void>;
  startWindowStream(windowId: string, targetId: string, preset: StreamQualityPreset): Promise<void>;
  stopWindowStream(windowId: string): Promise<void>;
  setStreamQuality(windowId: string, preset: StreamQualityPreset): Promise<void>;
  sendTouchEvent(windowId: string, payload: StreamTouchPayload): void;
  sendKeyInput(windowId: string, textOrKey: string): void;
  resizeTarget(windowId: string, width: number, height: number): void;
  readonly renderStage?: (input: StreamStageRenderInput) => ReactElement | null;
}
