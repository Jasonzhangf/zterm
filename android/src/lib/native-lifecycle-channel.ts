// @policy-pep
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
if ((handlers.size === 0)) {
  pendingForegroundResume = true;
  return;
}
handlers.forEach((handler) => handler());
}

function notifyNetworkChange(): void {
  networkHandlers.forEach((handler) => handler());
}

const channel: NativeLifecycleChannel = { notifyForegroundResume, notifyNetworkChange };
if ((typeof window !== 'undefined')) {
    if ((window.ZTermNativeLifecycle && window.ZTermNativeLifecycle !== channel)) {
  throw new Error('Native lifecycle channel already has an owner');
  }
  window.ZTermNativeLifecycle = channel;
}

export function subscribeNativeForegroundResume(handler: ForegroundResumeHandler): () => void {
  handlers.add(handler);
    if ((pendingForegroundResume)) {
  pendingForegroundResume = false;
  handler();
  }
  return () => handlers.delete(handler);
}

export function subscribeNativeNetworkChange(handler: ForegroundResumeHandler): () => void {
  networkHandlers.add(handler);
  return () => networkHandlers.delete(handler);
}
