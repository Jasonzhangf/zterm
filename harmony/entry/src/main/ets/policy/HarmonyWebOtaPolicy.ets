// @policy-table

export const DEFAULT_MANIFEST_URL: string = 'https://relay.codewhisper.cc:18443/relay/updates/harmony-web-latest.json';
export const FOREGROUND_CHECK_COOLDOWN_MS: number = 300_000;
export const LAUNCH_CHECK_DELAY_MS: number = 3_000;
export const SHA256_CHUNK_BYTES: number = 64 * 1024;
export const ALLOWED_ASSET_PATTERN: RegExp = /^(index\.html|web-meta\.json|assets\/[\w.-]+\.[a-z0-9]+)$/;
export const PROGRESS_THROTTLE_MS: number = 300;
export const MAX_BOOT_FAILURES: number = 2;

export type OtaBootReconcileAction =
  | 'CLEAR_BUNDLED_SUPERSEDED'
  | 'CLEAR_MISSING_ACTIVE_DIR'
  | 'ROLLBACK_BOOT_LOOP'
  | 'RECORD_BOOT_ATTEMPT'
  | 'KEEP_ACTIVE';

export interface OtaBootReconcileFacts {
  bundledVersionCode: number;
  activeVersionCode: number;
  hasActiveDir: boolean;
  activeDirHasIndex: boolean;
  pendingVerifyVersionCode: number;
  pendingVerifyFailures: number;
  maxBootFailures: number;
}

export interface OtaBootReconcileRule {
  bundledSuperseded?: boolean;
  activeDirMissing?: boolean;
  pendingVerifyMatches?: boolean;
  failureLimitReached?: boolean;
  minFailuresOverride?: number;
  action: OtaBootReconcileAction;
}

export const OTA_BOOT_RECONCILE_RULES: readonly OtaBootReconcileRule[] = [
  { bundledSuperseded: true, action: 'CLEAR_BUNDLED_SUPERSEDED' },
  { activeDirMissing: true, action: 'CLEAR_MISSING_ACTIVE_DIR' },
  { pendingVerifyMatches: true, failureLimitReached: true, action: 'ROLLBACK_BOOT_LOOP' },
  { pendingVerifyMatches: true, action: 'RECORD_BOOT_ATTEMPT' },
  { action: 'KEEP_ACTIVE' },
];

export function decideBootReconcileAction(
  facts: OtaBootReconcileFacts,
  rules: readonly OtaBootReconcileRule[] = OTA_BOOT_RECONCILE_RULES,
): OtaBootReconcileAction {
  const bundledSuperseded =
    facts.bundledVersionCode > 0 &&
    facts.activeVersionCode > 0 &&
    facts.bundledVersionCode >= facts.activeVersionCode;
  const activeDirMissing = facts.hasActiveDir && !facts.activeDirHasIndex;
  const pendingVerifyMatches =
    facts.hasActiveDir &&
    facts.pendingVerifyVersionCode > 0 &&
    facts.pendingVerifyVersionCode === facts.activeVersionCode;
  const nextFailures = facts.pendingVerifyFailures + 1;
  const matched = rules.find((rule: OtaBootReconcileRule): boolean => {
    const threshold = rule.minFailuresOverride ?? facts.maxBootFailures;
    const failureLimitReached = nextFailures >= threshold;
    return (
      (rule.bundledSuperseded === undefined || rule.bundledSuperseded === bundledSuperseded) &&
      (rule.activeDirMissing === undefined || rule.activeDirMissing === activeDirMissing) &&
      (rule.pendingVerifyMatches === undefined || rule.pendingVerifyMatches === pendingVerifyMatches) &&
      (rule.failureLimitReached === undefined || rule.failureLimitReached === failureLimitReached)
    );
  });
  return matched ? matched.action : 'KEEP_ACTIVE';
}

export type OtaRollbackTargetKind = 'RESTORE_PREVIOUS' | 'RESTORE_BUNDLED' | 'NONE';

export interface OtaRollbackTargetFacts {
  hasActiveDir: boolean;
  hasValidPreviousDir: boolean;
  bundledVersionCode: number;
}

export interface OtaRollbackTargetDecision {
  canRollback: boolean;
  target: OtaRollbackTargetKind;
}

export interface OtaRollbackTargetRule {
  hasActiveDir?: boolean;
  hasValidPreviousDir?: boolean;
  hasBundledVersion?: boolean;
  canRollback: boolean;
  target: OtaRollbackTargetKind;
}

export const OTA_ROLLBACK_TARGET_RULES: readonly OtaRollbackTargetRule[] = [
  { hasActiveDir: false, canRollback: false, target: 'NONE' },
  { hasActiveDir: true, hasValidPreviousDir: true, canRollback: true, target: 'RESTORE_PREVIOUS' },
  { hasActiveDir: true, hasBundledVersion: true, canRollback: true, target: 'RESTORE_BUNDLED' },
  { canRollback: false, target: 'NONE' },
];

export function decideRollbackTarget(
  facts: OtaRollbackTargetFacts,
  rules: readonly OtaRollbackTargetRule[] = OTA_ROLLBACK_TARGET_RULES,
): OtaRollbackTargetDecision {
  const hasBundledVersion = facts.bundledVersionCode > 0;
  const matched = rules.find((rule: OtaRollbackTargetRule): boolean => (
    (rule.hasActiveDir === undefined || rule.hasActiveDir === facts.hasActiveDir) &&
    (rule.hasValidPreviousDir === undefined || rule.hasValidPreviousDir === facts.hasValidPreviousDir) &&
    (rule.hasBundledVersion === undefined || rule.hasBundledVersion === hasBundledVersion)
  ));
  return matched
    ? { canRollback: matched.canRollback, target: matched.target }
    : { canRollback: false, target: 'NONE' };
}

export type OtaAutoCheckAction = 'SKIP' | 'SCHEDULE_LAUNCH_DELAY' | 'CHECK_IMMEDIATE';

export interface OtaAutoCheckFacts {
  disposed: boolean;
  autoCheck: boolean;
  reason: string;
  elapsedSinceForegroundCheckMs: number;
  cooldownMs: number;
}

export interface OtaAutoCheckRule {
  disposed?: boolean;
  autoCheck?: boolean;
  reason?: string;
  cooldownSatisfied?: boolean;
  action: OtaAutoCheckAction;
}

export const OTA_AUTO_CHECK_RULES: readonly OtaAutoCheckRule[] = [
  { disposed: true, action: 'SKIP' },
  { autoCheck: false, action: 'SKIP' },
  { reason: 'launch', action: 'SCHEDULE_LAUNCH_DELAY' },
  { cooldownSatisfied: false, action: 'SKIP' },
  { action: 'CHECK_IMMEDIATE' },
];

export function decideAutoCheckAction(
  facts: OtaAutoCheckFacts,
  rules: readonly OtaAutoCheckRule[] = OTA_AUTO_CHECK_RULES,
): OtaAutoCheckAction {
  const cooldownSatisfied = facts.elapsedSinceForegroundCheckMs >= facts.cooldownMs;
  const matched = rules.find((rule: OtaAutoCheckRule): boolean => (
    (rule.disposed === undefined || rule.disposed === facts.disposed) &&
    (rule.autoCheck === undefined || rule.autoCheck === facts.autoCheck) &&
    (rule.reason === undefined || rule.reason === facts.reason) &&
    (rule.cooldownSatisfied === undefined || rule.cooldownSatisfied === cooldownSatisfied)
  ));
  return matched ? matched.action : 'SKIP';
}

export type OtaManifestCheckOutcome =
  | 'HTTP_ERROR'
  | 'INVALID_MANIFEST'
  | 'AVAILABLE_AUTO_DOWNLOAD'
  | 'AVAILABLE_NOTIFY_ONLY'
  | 'UP_TO_DATE';

export interface OtaManifestCheckFacts {
  statusCode: number;
  manifestValid: boolean;
  manifestVersionCode: number;
  currentVersionCode: number;
  autoDownload: boolean;
  alreadyReady: boolean;
}

export interface OtaManifestCheckRule {
  httpOk?: boolean;
  manifestValid?: boolean;
  isNewer?: boolean;
  autoDownload?: boolean;
  alreadyReady?: boolean;
  outcome: OtaManifestCheckOutcome;
}

export const OTA_MANIFEST_CHECK_RULES: readonly OtaManifestCheckRule[] = [
  { httpOk: false, outcome: 'HTTP_ERROR' },
  { manifestValid: false, outcome: 'INVALID_MANIFEST' },
  { isNewer: true, autoDownload: true, alreadyReady: false, outcome: 'AVAILABLE_AUTO_DOWNLOAD' },
  { isNewer: true, outcome: 'AVAILABLE_NOTIFY_ONLY' },
  { outcome: 'UP_TO_DATE' },
];

export function decideManifestCheckOutcome(
  facts: OtaManifestCheckFacts,
  rules: readonly OtaManifestCheckRule[] = OTA_MANIFEST_CHECK_RULES,
): OtaManifestCheckOutcome {
  const httpOk = facts.statusCode >= 200 && facts.statusCode < 300;
  const isNewer = facts.manifestVersionCode > facts.currentVersionCode;
  const matched = rules.find((rule: OtaManifestCheckRule): boolean => (
    (rule.httpOk === undefined || rule.httpOk === httpOk) &&
    (rule.manifestValid === undefined || rule.manifestValid === facts.manifestValid) &&
    (rule.isNewer === undefined || rule.isNewer === isNewer) &&
    (rule.autoDownload === undefined || rule.autoDownload === facts.autoDownload) &&
    (rule.alreadyReady === undefined || rule.alreadyReady === facts.alreadyReady)
  ));
  return matched ? matched.outcome : 'UP_TO_DATE';
}

export type OtaStageGateAction = 'HTTP_ERROR' | 'SHA_MISMATCH' | 'MISSING_INDEX_HTML' | 'ACTIVATE';

export interface OtaStageGateFacts {
  statusCode: number;
  shaMatches: boolean;
  stageHasIndexHtml: boolean;
}

export interface OtaStageGateRule {
  httpOk?: boolean;
  shaMatches?: boolean;
  stageHasIndexHtml?: boolean;
  action: OtaStageGateAction;
}

export const OTA_STAGE_GATE_RULES: readonly OtaStageGateRule[] = [
  { httpOk: false, action: 'HTTP_ERROR' },
  { shaMatches: false, action: 'SHA_MISMATCH' },
  { stageHasIndexHtml: false, action: 'MISSING_INDEX_HTML' },
  { action: 'ACTIVATE' },
];

export function decideStageGateAction(
  facts: OtaStageGateFacts,
  rules: readonly OtaStageGateRule[] = OTA_STAGE_GATE_RULES,
): OtaStageGateAction {
  const httpOk = facts.statusCode >= 200 && facts.statusCode < 300;
  const matched = rules.find((rule: OtaStageGateRule): boolean => (
    (rule.httpOk === undefined || rule.httpOk === httpOk) &&
    (rule.shaMatches === undefined || rule.shaMatches === facts.shaMatches) &&
    (rule.stageHasIndexHtml === undefined || rule.stageHasIndexHtml === facts.stageHasIndexHtml)
  ));
  return matched ? matched.action : 'HTTP_ERROR';
}

export interface OtaAssetServeFacts {
  hasActiveDir: boolean;
  hasBaseDir: boolean;
  hasTraversal: boolean;
  matchesAllowedPattern: boolean;
  path: string;
}

export interface OtaAssetServeDecision {
  allow: boolean;
  noStore: boolean;
}

export interface OtaAssetServeRule {
  eligible?: boolean;
  noStorePath?: boolean;
  allow: boolean;
  noStore: boolean;
}

export const OTA_ASSET_SERVE_RULES: readonly OtaAssetServeRule[] = [
  { eligible: false, allow: false, noStore: false },
  { eligible: true, noStorePath: true, allow: true, noStore: true },
  { eligible: true, noStorePath: false, allow: true, noStore: false },
];

export function decideAssetServePolicy(
  facts: OtaAssetServeFacts,
  rules: readonly OtaAssetServeRule[] = OTA_ASSET_SERVE_RULES,
): OtaAssetServeDecision {
  const eligible =
    facts.hasActiveDir &&
    facts.hasBaseDir &&
    !facts.hasTraversal &&
    facts.matchesAllowedPattern;
  const noStorePath = facts.path === 'index.html' || facts.path === 'web-meta.json';
  const matched = rules.find((rule: OtaAssetServeRule): boolean => (
    (rule.eligible === undefined || rule.eligible === eligible) &&
    (rule.noStorePath === undefined || rule.noStorePath === noStorePath)
  ));
  return matched
    ? { allow: matched.allow, noStore: matched.noStore }
    : { allow: false, noStore: false };
}

export interface OtaEffectiveSourceFacts {
  activeVersionCode: number;
  bundledVersionCode: number;
  hasActiveName: boolean;
  hasActiveDir: boolean;
}

export interface OtaEffectiveSourceDecision {
  source: 'ota' | 'bundled';
  useActiveCode: boolean;
  useActiveName: boolean;
}

export interface OtaEffectiveSourceRule {
  activeNewer?: boolean;
  hasActiveDir?: boolean;
  hasActiveName?: boolean;
  source: 'ota' | 'bundled';
  useActiveCode: boolean;
  useActiveName: boolean;
}

export const OTA_EFFECTIVE_SOURCE_RULES: readonly OtaEffectiveSourceRule[] = [
  { activeNewer: true, hasActiveDir: true, hasActiveName: true, source: 'ota', useActiveCode: true, useActiveName: true },
  { activeNewer: true, hasActiveDir: true, hasActiveName: false, source: 'ota', useActiveCode: true, useActiveName: false },
  { activeNewer: true, hasActiveDir: false, hasActiveName: true, source: 'bundled', useActiveCode: true, useActiveName: true },
  { activeNewer: true, hasActiveDir: false, hasActiveName: false, source: 'bundled', useActiveCode: true, useActiveName: false },
  { source: 'bundled', useActiveCode: false, useActiveName: false },
];

export function resolveEffectiveOtaSource(
  facts: OtaEffectiveSourceFacts,
  rules: readonly OtaEffectiveSourceRule[] = OTA_EFFECTIVE_SOURCE_RULES,
): OtaEffectiveSourceDecision {
  const activeNewer = facts.activeVersionCode > facts.bundledVersionCode;
  const matched = rules.find((rule: OtaEffectiveSourceRule): boolean => (
    (rule.activeNewer === undefined || rule.activeNewer === activeNewer) &&
    (rule.hasActiveDir === undefined || rule.hasActiveDir === facts.hasActiveDir) &&
    (rule.hasActiveName === undefined || rule.hasActiveName === facts.hasActiveName)
  ));
  return matched
    ? {
      source: matched.source,
      useActiveCode: matched.useActiveCode,
      useActiveName: matched.useActiveName,
    }
    : { source: 'bundled', useActiveCode: false, useActiveName: false };
}

export type OtaDownloadUrlMode = 'AS_IS' | 'JOIN_TRIM_LEADING_SLASH' | 'JOIN_DIRECT';

export interface OtaDownloadUrlFacts {
  zipUrl: string;
  hasBaseSlash: boolean;
}

export interface OtaDownloadUrlRule {
  isAbsoluteHttp?: boolean;
  hasBaseSlash?: boolean;
  startsWithSlash?: boolean;
  mode: OtaDownloadUrlMode;
}

export const OTA_DOWNLOAD_URL_RULES: readonly OtaDownloadUrlRule[] = [
  { isAbsoluteHttp: true, mode: 'AS_IS' },
  { hasBaseSlash: false, mode: 'AS_IS' },
  { startsWithSlash: true, mode: 'JOIN_TRIM_LEADING_SLASH' },
  { mode: 'JOIN_DIRECT' },
];

export function resolveDownloadUrlMode(
  facts: OtaDownloadUrlFacts,
  rules: readonly OtaDownloadUrlRule[] = OTA_DOWNLOAD_URL_RULES,
): OtaDownloadUrlMode {
  const isAbsoluteHttp = facts.zipUrl.startsWith('https://') || facts.zipUrl.startsWith('http://');
  const startsWithSlash = facts.zipUrl.startsWith('/');
  const matched = rules.find((rule: OtaDownloadUrlRule): boolean => (
    (rule.isAbsoluteHttp === undefined || rule.isAbsoluteHttp === isAbsoluteHttp) &&
    (rule.hasBaseSlash === undefined || rule.hasBaseSlash === facts.hasBaseSlash) &&
    (rule.startsWithSlash === undefined || rule.startsWithSlash === startsWithSlash)
  ));
  return matched ? matched.mode : 'AS_IS';
}

export interface OtaManifestValidationFacts {
  versionName: string;
  versionCode: number;
  zipUrl: string;
  sha256: string;
}

export interface OtaManifestValidationRule {
  hasVersionName?: boolean;
  validVersionCode?: boolean;
  hasZipUrl?: boolean;
  validSha256Length?: boolean;
  valid: boolean;
}

export const OTA_MANIFEST_VALIDATION_RULES: readonly OtaManifestValidationRule[] = [
  { hasVersionName: false, valid: false },
  { validVersionCode: false, valid: false },
  { hasZipUrl: false, valid: false },
  { validSha256Length: false, valid: false },
  { valid: true },
];

export function isManifestPayloadValid(
  facts: OtaManifestValidationFacts,
  rules: readonly OtaManifestValidationRule[] = OTA_MANIFEST_VALIDATION_RULES,
): boolean {
  const hasVersionName = facts.versionName.length > 0;
  const validVersionCode = Number.isFinite(facts.versionCode) && facts.versionCode > 0;
  const hasZipUrl = facts.zipUrl.length > 0;
  const validSha256Length = facts.sha256.length === 64;
  const matched = rules.find((rule: OtaManifestValidationRule): boolean => (
    (rule.hasVersionName === undefined || rule.hasVersionName === hasVersionName) &&
    (rule.validVersionCode === undefined || rule.validVersionCode === validVersionCode) &&
    (rule.hasZipUrl === undefined || rule.hasZipUrl === hasZipUrl) &&
    (rule.validSha256Length === undefined || rule.validSha256Length === validSha256Length)
  ));
  return matched ? matched.valid : false;
}
