// @policy-table
import { matchOrderedRule } from './ordered-table-match';

export interface HarmonyManifestUrlRule {
  kind: 'EMPTY' | 'EXACT_SUFFIX' | 'REPLACE_SUFFIX' | 'APPEND_SUFFIX' | 'DEFAULT';
  matchSuffix?: string;
  replacementSuffix?: string;
}

export const HARMONY_MANIFEST_URL_RULES: readonly HarmonyManifestUrlRule[] = [
  { kind: 'EMPTY' },
  { kind: 'EXACT_SUFFIX', matchSuffix: '/harmony-web-latest.json' },
  { kind: 'REPLACE_SUFFIX', matchSuffix: '/latest.json', replacementSuffix: '/harmony-web-latest.json' },
  { kind: 'APPEND_SUFFIX', matchSuffix: '/updates', replacementSuffix: '/harmony-web-latest.json' },
  { kind: 'DEFAULT', replacementSuffix: '/updates/harmony-web-latest.json' },
];

export interface HarmonyManifestUrlMatchRule {
  readonly isEmpty?: boolean;
  readonly endsWithHarmonyLatest?: boolean;
  readonly endsWithLatest?: boolean;
  readonly endsWithUpdates?: boolean;
  readonly kind: HarmonyManifestUrlRule['kind'];
}

export const HARMONY_MANIFEST_URL_MATCH_RULES: readonly HarmonyManifestUrlMatchRule[] = Object.freeze([
  { isEmpty: true, kind: 'EMPTY' },
  { endsWithHarmonyLatest: true, kind: 'EXACT_SUFFIX' },
  { endsWithLatest: true, kind: 'REPLACE_SUFFIX' },
  { endsWithUpdates: true, kind: 'APPEND_SUFFIX' },
  { kind: 'DEFAULT' },
]);

export function normalizeHarmonyManifestUrl(
  relayBaseOrUrl: string,
  rules: readonly HarmonyManifestUrlRule[] = HARMONY_MANIFEST_URL_RULES,
): string {
  const trimmed = relayBaseOrUrl
    .trim()
    .split('#')[0]
    .split('?')[0]
    .replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://')
    .replace(/\/ws\/.*$/, '')
    .replace(/\/ws$/, '')
    .replace(/\/+$/, '');
  const kind = matchOrderedRule(HARMONY_MANIFEST_URL_MATCH_RULES, {
    isEmpty: trimmed.length === 0,
    endsWithHarmonyLatest: trimmed.endsWith('/harmony-web-latest.json'),
    endsWithLatest: trimmed.endsWith('/latest.json'),
    endsWithUpdates: trimmed.endsWith('/updates'),
    default: true,
  })?.kind ?? 'DEFAULT';
  const matched = matchOrderedRule(rules, { kind }) ?? HARMONY_MANIFEST_URL_RULES[HARMONY_MANIFEST_URL_RULES.length - 1];
  const matchSuffix = matched.matchSuffix ?? '';
  const replacementSuffix = matched.replacementSuffix ?? '/updates/harmony-web-latest.json';
  const outputs: Record<HarmonyManifestUrlRule['kind'], string> = {
    EMPTY: '',
    EXACT_SUFFIX: trimmed,
    REPLACE_SUFFIX: `${trimmed.slice(0, trimmed.length - matchSuffix.length)}${replacementSuffix}`,
    APPEND_SUFFIX: `${trimmed}${replacementSuffix}`,
    DEFAULT: `${trimmed}${replacementSuffix}`,
  };
  return outputs[kind];
}

export type HarmonyOtaUiStage = 'downloading' | 'ready' | 'checking' | 'idle';
export type HarmonyOtaDownloadStatus = 'downloading' | 'ready' | 'error' | 'idle';
export type HarmonyOtaButtonAction = 'none' | 'downloadAndInstall' | 'check';
export type HarmonyOtaButtonTone = 'neutral' | 'info';

export interface HarmonyOtaUiFacts {
  hasBridge: boolean;
  checking: boolean;
  downloading: boolean;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  readyVersionCode: number;
  readyVersionName: string;
  hasNewVersion: boolean;
  availableVersionCode?: number;
  availableVersionName: string;
  dismissedAvailable?: boolean;
  lastCheckedAt: number;
  hasError: boolean;
}

export interface HarmonyOtaUiRule {
  downloading?: boolean;
  ready?: boolean;
  hasNewVersion?: boolean;
  checking?: boolean;
  hasError?: boolean;
  stage: HarmonyOtaUiStage;
  downloadStatus: HarmonyOtaDownloadStatus;
  buttonAction: HarmonyOtaButtonAction;
  buttonTone: HarmonyOtaButtonTone;
  buttonDisabled: boolean;
  showAvailableModal?: boolean;
  labelKind: 'DOWNLOADING' | 'APPLY_READY' | 'DOWNLOAD_AVAILABLE' | 'CHECKING' | 'CHECK';
  tooltip: string;
}

export const HARMONY_OTA_UI_STAGE_RULES: readonly HarmonyOtaUiRule[] = [
  {
    downloading: true,
    stage: 'downloading',
    downloadStatus: 'downloading',
    buttonAction: 'none',
    buttonTone: 'neutral',
    buttonDisabled: true,
    showAvailableModal: false,
    labelKind: 'DOWNLOADING',
    tooltip: '正在后台下载鸿蒙热更新包',
  },
  {
    ready: true,
    stage: 'ready',
    downloadStatus: 'ready',
    buttonAction: 'downloadAndInstall',
    buttonTone: 'info',
    buttonDisabled: false,
    showAvailableModal: false,
    labelKind: 'APPLY_READY',
    tooltip: '重载以应用已校验的热更新',
  },
  {
    hasNewVersion: true,
    checking: true,
    stage: 'checking',
    downloadStatus: 'idle',
    buttonAction: 'downloadAndInstall',
    buttonTone: 'info',
    buttonDisabled: false,
    showAvailableModal: true,
    labelKind: 'DOWNLOAD_AVAILABLE',
    tooltip: '下载并校验鸿蒙热更新包',
  },
  {
    hasNewVersion: true,
    hasError: true,
    stage: 'idle',
    downloadStatus: 'error',
    buttonAction: 'downloadAndInstall',
    buttonTone: 'info',
    buttonDisabled: false,
    showAvailableModal: true,
    labelKind: 'DOWNLOAD_AVAILABLE',
    tooltip: '下载并校验鸿蒙热更新包',
  },
  {
    hasNewVersion: true,
    stage: 'idle',
    downloadStatus: 'idle',
    buttonAction: 'downloadAndInstall',
    buttonTone: 'info',
    buttonDisabled: false,
    showAvailableModal: true,
    labelKind: 'DOWNLOAD_AVAILABLE',
    tooltip: '下载并校验鸿蒙热更新包',
  },
  {
    checking: true,
    stage: 'checking',
    downloadStatus: 'idle',
    buttonAction: 'check',
    buttonTone: 'neutral',
    buttonDisabled: true,
    showAvailableModal: false,
    labelKind: 'CHECKING',
    tooltip: '检查 Relay 热更新清单',
  },
  {
    hasError: true,
    stage: 'idle',
    downloadStatus: 'error',
    buttonAction: 'check',
    buttonTone: 'neutral',
    buttonDisabled: false,
    showAvailableModal: false,
    labelKind: 'CHECK',
    tooltip: '检查 Relay 热更新清单',
  },
  {
    stage: 'idle',
    downloadStatus: 'idle',
    buttonAction: 'check',
    buttonTone: 'neutral',
    buttonDisabled: false,
    showAvailableModal: false,
    labelKind: 'CHECK',
    tooltip: '检查 Relay 热更新清单',
  },
];

export interface HarmonyOtaUiProjection {
  updateStage: HarmonyOtaUiStage;
  showAvailableModal: boolean;
  backgroundDownload: {
    status: HarmonyOtaDownloadStatus;
    downloadedBytes: number;
    totalBytes: number;
    percent: number;
    versionCode?: number;
    versionName?: string;
  };
  otaButtonView: {
    label: string;
    tone: HarmonyOtaButtonTone;
    disabled: boolean;
    action: HarmonyOtaButtonAction;
    tooltip: string;
  };
  isUpToDate: boolean;
}

export function projectHarmonyOtaUi(
  facts: HarmonyOtaUiFacts,
  rules: readonly HarmonyOtaUiRule[] = HARMONY_OTA_UI_STAGE_RULES,
): HarmonyOtaUiProjection {
  const ready = facts.readyVersionCode > 0;
  const matched = matchOrderedRule(rules, {
    downloading: facts.downloading,
    ready,
    hasNewVersion: facts.hasNewVersion,
    checking: facts.checking,
    hasError: facts.hasError,
  }) ?? HARMONY_OTA_UI_STAGE_RULES[HARMONY_OTA_UI_STAGE_RULES.length - 1];

  const labels: Record<HarmonyOtaUiRule['labelKind'], string> = {
    DOWNLOADING: `下载更新中 ${facts.percent}%`,
    APPLY_READY: `立即应用 ${facts.readyVersionName}`.trim(),
    DOWNLOAD_AVAILABLE: `下载更新 ${facts.availableVersionName}`.trim(),
    CHECKING: '检查中…',
    CHECK: '检查更新',
  };

  const progressByStatus: Record<HarmonyOtaDownloadStatus, { downloadedBytes: number; totalBytes: number; percent: number }> = {
    downloading: {
      downloadedBytes: facts.downloadedBytes,
      totalBytes: facts.totalBytes,
      percent: facts.percent,
    },
    ready: {
      downloadedBytes: facts.totalBytes,
      totalBytes: facts.totalBytes,
      percent: 100,
    },
    error: { downloadedBytes: 0, totalBytes: 0, percent: 0 },
    idle: { downloadedBytes: 0, totalBytes: 0, percent: 0 },
  };

  const progress = progressByStatus[matched.downloadStatus];
  const versionMetaByStatus: Record<HarmonyOtaDownloadStatus, { versionCode?: number; versionName?: string }> = {
    downloading: {
      versionCode: facts.availableVersionCode || undefined,
      versionName: facts.availableVersionName || undefined,
    },
    ready: {
      versionCode: facts.readyVersionCode || undefined,
      versionName: facts.readyVersionName || undefined,
    },
    error: {},
    idle: {},
  };
  const versionMeta = versionMetaByStatus[matched.downloadStatus];
  const showAvailableModal = Boolean(matched.showAvailableModal) && !Boolean(facts.dismissedAvailable);
  const isUpToDate =
    facts.hasBridge &&
    facts.lastCheckedAt > 0 &&
    !facts.checking &&
    !facts.downloading &&
    !facts.hasNewVersion &&
    facts.readyVersionName.length === 0 &&
    !facts.hasError;

  return {
    updateStage: matched.stage,
    showAvailableModal,
    backgroundDownload: {
      status: matched.downloadStatus,
      downloadedBytes: progress.downloadedBytes,
      totalBytes: progress.totalBytes,
      percent: progress.percent,
      ...versionMeta,
    },
    otaButtonView: {
      label: labels[matched.labelKind],
      tone: matched.buttonTone,
      disabled: matched.buttonDisabled,
      action: matched.buttonAction,
      tooltip: matched.tooltip,
    },
    isUpToDate,
  };
}
