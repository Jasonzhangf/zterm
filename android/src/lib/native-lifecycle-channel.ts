import { notifyDecodedSurfaceForegroundResume } from '@zterm/shared';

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
  notifyDecodedSurfaceForegroundResume();
if ((handlers.size === 0)) {
pendingForegroundResume = true;
return;
}
handlers.forEach((handler) => {
  try { handler(); } catch (err) { console.warn('[NativeLifecycle] foreground subscriber failed:', err); }
});
return undefined;
}

function notifyNetworkChange(): void {
  networkHandlers.forEach((handler) => {
    try { handler(); } catch (err) { console.warn('[NativeLifecycle] network subscriber failed:', err); }
  });
}

const channel: NativeLifecycleChannel = { notifyForegroundResume, notifyNetworkChange };
if ((typeof window !== 'undefined')) {
    if ((window.ZTermNativeLifecycle && window.ZTermNativeLifecycle !== channel)) throw new Error('Native lifecycle channel already has an owner');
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
