import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface StoragePermissionStatus {
  granted: boolean;
  mode: 'manage-external-storage' | 'legacy-read-write';
}

export interface StorageFileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified: number;
  uri: string;
}

export type StorageDownloadDestination = 'downloads' | 'cache' | 'media';

export interface StorageDownloadUrlOptions {
  url: string;
  token?: string;
  fileName: string;
  destination: StorageDownloadDestination;
  mimeType?: string;
  totalBytes?: number;
  requestId?: string;
  targetPath?: string;
}

export interface StorageDownloadUrlResult {
  path: string;
  uri: string;
  bytes: number;
  fileName: string;
}

export interface StorageDownloadProgressEvent {
  requestId?: string;
  fileName: string;
  receivedBytes: number;
  totalBytes: number;
}

export interface StoragePermissionPluginInterface {
  check(): Promise<StoragePermissionStatus>;
  request(): Promise<StoragePermissionStatus>;
  readdir(options: { path: string }): Promise<{ files: StorageFileEntry[] }>;
  stat(options: { path: string }): Promise<{ size: number; modified: number; uri: string; type: 'file' | 'directory' }>;
  readFile(options: { path: string }): Promise<{ data: string }>;
  readFileChunk(options: { path: string; offset: number; length: number }): Promise<{ data: string; bytesRead: number; eof: boolean }>;
  writeFile(options: { path: string; data: string }): Promise<void>;
  writeFileChunks(options: { path: string; chunks: string[]; append: boolean }): Promise<{ bytesWritten: number }>;
  publishFile(options: {
    sourcePath: string;
    targetPath: string;
    expectedBytes: number;
  }): Promise<{ bytesPublished: number }>;
  copyFile(options: { sourcePath: string; targetPath: string }): Promise<{ bytesWritten: number }>;
  createStableFileSnapshot(options: { sourcePath: string; snapshotPath: string }): Promise<{ path: string; size: number; modified: number }>;
  deleteFile(options: { path: string }): Promise<void>;
  openFile(options: { path: string; mimeType?: string; mode?: 'open' | 'share' }): Promise<void>;
  mkdir(options: { path: string; recursive?: boolean }): Promise<void>;
  saveToDownloads(options: { dataBase64: string; fileName: string; mimeType?: string }): Promise<{ path: string }>;
  downloadUrlToFile(options: StorageDownloadUrlOptions): Promise<StorageDownloadUrlResult>;
  addListener(
    eventName: 'fileDownloadProgress',
    listenerFunc: (event: StorageDownloadProgressEvent) => void,
  ): Promise<PluginListenerHandle>;
}

export const StoragePermissionPlugin = registerPlugin<StoragePermissionPluginInterface>('StoragePermission');

export function isAndroidNativeDownloadSupported(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}
