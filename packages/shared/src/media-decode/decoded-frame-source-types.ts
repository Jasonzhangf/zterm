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
