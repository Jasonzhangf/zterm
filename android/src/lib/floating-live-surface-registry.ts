export interface FloatingLiveSurfaceSessionContext {
  readonly sessionId: string;
  readonly streamId: string;
  readonly targetId: string;
  readonly pasteShortcut?: 'cmd+v' | 'ctrl+v';
}

export interface FloatingLiveSurfaceProvider {
  readonly getDrawable: () => HTMLVideoElement | HTMLCanvasElement | null;
  readonly getSourceAspect?: () => number | null;
  readonly getSessionContext: () => FloatingLiveSurfaceSessionContext | null;
}

const floatingLiveSurfaceRegistry = new Map<string, FloatingLiveSurfaceProvider>();

export function registerFloatingLiveSurface(
  paneKey: string,
  provider: FloatingLiveSurfaceProvider,
): () => void {
  floatingLiveSurfaceRegistry.set(paneKey, provider);
  return () => {
    const current = floatingLiveSurfaceRegistry.get(paneKey);
    if (current === provider) {
      floatingLiveSurfaceRegistry.delete(paneKey);
    }
  };
}

export function getFloatingLiveSurface(paneKey: string): FloatingLiveSurfaceProvider | null {
  return floatingLiveSurfaceRegistry.get(paneKey) ?? null;
}
