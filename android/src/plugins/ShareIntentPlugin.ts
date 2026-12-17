import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface SharedInboxItem {
  fileName: string;
  mimeType: string;
  bytes: number;
  cachePath: string;
}

export interface SharedIntentPayload {
  items: SharedInboxItem[];
  text?: string;
  subject?: string;
  receivedAt?: number;
}

export interface ShareIntentNativePlugin {
  getPendingShare(): Promise<{ share: SharedIntentPayload | null }>;
  pickAnyFiles(): Promise<{ canceled: boolean; items: SharedInboxItem[] }>;
  readSharedFileChunk(options: {
    cachePath: string;
    offset: number;
    length: number;
  }): Promise<{ dataBase64: string; bytesRead: number; eof: boolean }>;
  clearSharedFile(options: { cachePath: string }): Promise<void>;
  addListener(
    eventName: 'shareReceived',
    listenerFunc: (payload: SharedIntentPayload) => void,
  ): Promise<PluginListenerHandle>;
}

export const ShareIntent = registerPlugin<ShareIntentNativePlugin>('ShareIntent');

export function isAndroidShareIntentSupported(): boolean {
  return Capacitor.getPlatform() === 'android';
}
