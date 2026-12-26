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
const floatingLiveSurfaceListeners = new Map<string, Set<() => void>>();

function notifyFloatingLiveSurfaceListeners(paneKey: string): void {
  const listeners = floatingLiveSurfaceListeners.get(paneKey);
  if (!listeners) {
    return;
  }
  listeners.forEach((listener) => {
    listener();
  });
}

export function registerFloatingLiveSurface(
  paneKey: string,
  provider: FloatingLiveSurfaceProvider,
): () => void {
  floatingLiveSurfaceRegistry.set(paneKey, provider);
  notifyFloatingLiveSurfaceListeners(paneKey);
  return () => {
    const current = floatingLiveSurfaceRegistry.get(paneKey);
    if (current === provider) {
      floatingLiveSurfaceRegistry.delete(paneKey);
      notifyFloatingLiveSurfaceListeners(paneKey);
    }
  };
}

export function subscribeFloatingLiveSurface(
  paneKey: string,
  listener: () => void,
): () => void {
  let listeners = floatingLiveSurfaceListeners.get(paneKey);
  if (!listeners) {
    listeners = new Set();
    floatingLiveSurfaceListeners.set(paneKey, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = floatingLiveSurfaceListeners.get(paneKey);
    if (current) {
      current.delete(listener);
      if (current.size === 0) {
        floatingLiveSurfaceListeners.delete(paneKey);
      }
    }
  };
}

export function getFloatingLiveSurface(paneKey: string): FloatingLiveSurfaceProvider | null {
  return floatingLiveSurfaceRegistry.get(paneKey) ?? null;
}
