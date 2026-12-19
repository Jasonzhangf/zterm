import { Capacitor, registerPlugin } from '@capacitor/core';

export interface DownloadAndInstallOptions {
  url: string;
  sha256?: string;
  expectedPackageName?: string;
  expectedVersionCode?: number;
  expectedVersionName?: string;
  silent?: boolean;
}

export interface RollbackBackupInfo {
  versionCode: number;
  versionName: string;
  filePath: string;
  sha256: string;
  backedUpAt: number;
}

export interface UpdateDownloadProgressEvent {
  status: 'idle' | 'downloading' | 'verifying' | 'ready' | 'error';
  versionCode?: number;
  versionName?: string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  resumed?: boolean;
  silent?: boolean;
  stagedFromDisk?: boolean;
  filePath?: string;
  sha256?: string;
  error?: string;
}

export interface AppUpdatePlugin {
  canRequestPackageInstalls(): Promise<{ allowed: boolean }>;
  openInstallPermissionSettings(): Promise<void>;
  downloadAndInstall(options: DownloadAndInstallOptions): Promise<{
    filePath: string;
    sha256: string;
    versionCode?: number;
    versionName?: string;
    packageName?: string;
  }>;
  startBackgroundDownload(options: DownloadAndInstallOptions): Promise<{
    started: boolean;
    alreadyDownloading?: boolean;
  }>;
  installDownloadedApk(options?: { filePath?: string; sha256?: string }): Promise<void>;
  getBackgroundDownloadState(): Promise<UpdateDownloadProgressEvent>;
  addListener?(
    eventName: 'updateDownloadProgress',
    listenerFunc: (event: UpdateDownloadProgressEvent) => void,
  ): Promise<{ remove: () => Promise<void> }>;
  backupCurrentApk(): Promise<RollbackBackupInfo>;
  rollbackToBackup(options: { filePath: string; sha256?: string }): Promise<void>;
  getRollbackBackupInfo(): Promise<RollbackBackupInfo | null>;
  downloadRollbackApk(options: DownloadAndInstallOptions): Promise<{
    filePath: string;
    sha256: string;
    versionCode: number;
    versionName: string;
    packageName?: string;
  }>;
  getRollbackApkBaseInfo(): Promise<{
    baseVersionCode: number;
    baseVersionName: string;
  } | null>;
}

const AppUpdateNative = registerPlugin<AppUpdatePlugin>('AppUpdate');

export function isNativeAppUpdateSupported() {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export const AppUpdatePlugin = AppUpdateNative;
