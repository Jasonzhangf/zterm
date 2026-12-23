// @policy-table
type ForegroundResumeHandler = () => void;

export interface NativeLifecycleChannel {
  notifyForegroundResume(): void;
  notifyNetworkChange?(): void;
}

declare global {
  interface Window {
    ZTermNativeLifecycle?: NativeLifecycleChannel;
  }
}

const handlers = new Set<ForegroundResumeHandler>();
const networkHandlers = new Set<ForegroundResumeHandler>();
let pendingForegroundResume = false;

function notifyForegroundResume(): void {
return (handlers.size === 0) ? (() => {
    pendingForegroundResume = true;
    return;
  })() : (() => {
handlers.forEach((handler) => handler());
})();
}

function notifyNetworkChange(): void {
  networkHandlers.forEach((handler) => handler());
}

const channel: NativeLifecycleChannel = { notifyForegroundResume, notifyNetworkChange };
((typeof window !== 'undefined') ? (() => {
  ((window.ZTermNativeLifecycle && window.ZTermNativeLifecycle !== channel) ? (() => {
    throw new Error('Native lifecycle channel already has an owner');
  })() : undefined);
  window.ZTermNativeLifecycle = channel;
})() : undefined);

export function subscribeNativeForegroundResume(handler: ForegroundResumeHandler): () => void {
  handlers.add(handler);
  ((pendingForegroundResume) ? (() => {
    pendingForegroundResume = false;
    handler();
  })() : undefined);
  return () => handlers.delete(handler);
}

export function subscribeNativeNetworkChange(handler: ForegroundResumeHandler): () => void {
  networkHandlers.add(handler);
  return () => networkHandlers.delete(handler);
}
