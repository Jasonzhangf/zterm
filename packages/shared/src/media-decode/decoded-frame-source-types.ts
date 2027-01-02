export interface DecodedCropRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
}

export interface DecodedNormalizedCropRect {
  readonly nx: number;
  readonly ny: number;
  readonly nw: number;
  readonly nh: number;
}

export interface DecodedPixelSlotRect {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
}

export interface DecodedSourceSessionMeta {
  readonly sessionId: string;
  readonly streamId: string;
  readonly targetId: string;
  readonly pasteShortcut?: 'cmd+v' | 'ctrl+v';
}

export interface DecodedFrameView {
  readonly sourceKey: string;
  readonly streamId: string;
  readonly targetId: string;
  readonly drawable: HTMLVideoElement | HTMLCanvasElement;
  readonly crop: DecodedCropRect;
  readonly intrinsicWidth: number;
  readonly intrinsicHeight: number;
  readonly aspect: number;
  readonly frameSeq: number;
  readonly generation: number;
}

export type DecodedConsumerKind = 'panel' | 'preview' | 'floating';

export interface DecodedFrameConsumerLease {
  readonly leaseId: number;
  readonly consumerKind: DecodedConsumerKind;
  readonly sourceKey: string;
  readonly release: () => void;
}

export interface DecodedLeaseSummary {
  readonly panel: number;
  readonly preview: number;
  readonly floating: number;
  readonly total: number;
}

export interface DecodedFramePublisher {
  readonly streamId: string;
  readonly targetId: string;
  readonly getDrawable: () => HTMLVideoElement | HTMLCanvasElement | null;
  readonly getCropRect?: (drawableW: number, drawableH: number) => DecodedCropRect | null;
  readonly getIntrinsicAspect?: () => number | null;
  readonly getSessionMeta?: () => DecodedSourceSessionMeta | null;
}

export type DecodedSourceLeaseDisposition = 'active' | 'retain-floating' | 'releasable';

export type DecodedSourceLeaseFacts = {
  readonly hasPanelLease: boolean;
  readonly hasPreviewLease: boolean;
  readonly hasFloatingLease: boolean;
  readonly tabMounted: boolean;
};

export type DecodedSourceLeasePolicyRow = DecodedSourceLeaseFacts & {
  readonly disposition: DecodedSourceLeaseDisposition;
};

export type DecoderBackendKind = 'html-video-webrtc' | 'webcodecs-video-decoder' | 'none';

export type DecoderBackendFacts = {
  readonly hasMediaStream: boolean;
  readonly hasEncodedChunkSource: boolean;
  readonly webCodecsSupported: boolean;
};

export type DecoderBackendPolicyRow = DecoderBackendFacts & {
  readonly backend: DecoderBackendKind;
};

export interface MediaDecoderPoolSlotLayout {
  readonly windows: readonly {
    readonly windowId: string;
    readonly offsetX: number;
    readonly offsetY: number;
    readonly width: number;
    readonly height: number;
  }[];
  readonly canvasWidth: number;
  readonly canvasHeight: number;
}

export interface MediaDecoderPoolAttachOptions {
  readonly hostKey: string;
  readonly targetId: string;
  readonly sessionId?: string | null;
  readonly pasteShortcut?: 'cmd+v' | 'ctrl+v';
  readonly canvasLayout?: MediaDecoderPoolSlotLayout | null;
}

export interface MediaDecoderPoolDetachOptions {
  readonly force?: boolean;
}

export interface MediaDecoderPoolEntrySnapshot {
  readonly streamId: string;
  readonly hostKey: string;
  readonly targetId: string;
  readonly sourceKeys: readonly string[];
  readonly detachedPendingLeaseRelease: boolean;
  readonly backend: DecoderBackendKind;
}

export interface MediaDecoderPoolHandle {
  readonly streamId: string;
  readonly sourceKeys: readonly string[];
  readonly video: HTMLVideoElement;
  readonly updateLayout: (canvasLayout: MediaDecoderPoolSlotLayout | null) => readonly string[];
  readonly detach: (options?: MediaDecoderPoolDetachOptions) => boolean;
}
