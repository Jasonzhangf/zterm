// @policy-table
import { matchOrderedRule } from './OrderedTableMatch';
import {
  normalizeHarmonyDeviceType,
  normalizeWindowStatus,
  positiveRoundedVp,
} from './HarmonyFileAndShellHelpers';

export {
  HARMONY_CONTENT_TYPES,
  inferDropMime,
  inferDropName,
  isImageFileName,
  normalizeHarmonyDeviceType,
  resolveCollisionFreeName,
  sanitizeBaseName,
  splitNameAndExtension,
  type FileNameParts,
} from './HarmonyFileAndShellHelpers';

export type SaveFileInputAction = 'REJECT_MISSING_NAME' | 'SAVE';

export interface SaveFileInputFacts {
  isString: boolean;
  trimmedLength: number;
}

export interface SaveFileInputRule {
  validName?: boolean;
  action: SaveFileInputAction;
}

export const FILE_SAVE_INPUT_RULES: readonly SaveFileInputRule[] = [
  { validName: false, action: 'REJECT_MISSING_NAME' },
  { validName: true, action: 'SAVE' },
];

export function decideSaveFileInputAction(
  facts: SaveFileInputFacts,
  rules: readonly SaveFileInputRule[] = FILE_SAVE_INPUT_RULES,
): SaveFileInputAction {
  const matched = matchOrderedRule(rules, {
    validName: facts.isString && facts.trimmedLength > 0,
  });
  return matched?.action ?? 'REJECT_MISSING_NAME';
}

export type OpenOrShareAction =
  | 'REJECT_MISSING_PATH'
  | 'REJECT_INVALID_FILE'
  | 'SHARE_WITH_VIEW_FALLBACK'
  | 'VIEW_ONLY';

export interface OpenOrShareFacts {
  isPathString: boolean;
  trimmedPathLength: number;
  fileSizeValid: boolean;
  mode: string;
}

export interface OpenOrShareRule {
  validPath?: boolean;
  fileSizeValid?: boolean;
  mode?: string;
  action: OpenOrShareAction;
}

export const FILE_OPEN_OR_SHARE_RULES: readonly OpenOrShareRule[] = [
  { validPath: false, action: 'REJECT_MISSING_PATH' },
  { fileSizeValid: false, action: 'REJECT_INVALID_FILE' },
  { mode: 'share', action: 'SHARE_WITH_VIEW_FALLBACK' },
  { action: 'VIEW_ONLY' },
];

export function decideOpenOrShareAction(
  facts: OpenOrShareFacts,
  rules: readonly OpenOrShareRule[] = FILE_OPEN_OR_SHARE_RULES,
): OpenOrShareAction {
  const matched = matchOrderedRule(rules, {
    validPath: facts.isPathString && facts.trimmedPathLength > 0,
    fileSizeValid: facts.fileSizeValid,
    mode: facts.mode,
  });
  return matched?.action ?? 'REJECT_INVALID_FILE';
}

export type UtdLookupPlan = 'MIME_THEN_EXT_THEN_GENERIC' | 'EXT_THEN_GENERIC' | 'GENERIC_ONLY';

export interface UtdLookupFacts {
  mimeType: string;
  hasExtension: boolean;
}

export interface UtdLookupRule {
  hasSpecificMime?: boolean;
  hasExtension?: boolean;
  plan: UtdLookupPlan;
}

export const FILE_UTD_LOOKUP_RULES: readonly UtdLookupRule[] = [
  { hasSpecificMime: true, plan: 'MIME_THEN_EXT_THEN_GENERIC' },
  { hasExtension: true, plan: 'EXT_THEN_GENERIC' },
  { plan: 'GENERIC_ONLY' },
];

export function decideUtdLookupPlan(
  facts: UtdLookupFacts,
  rules: readonly UtdLookupRule[] = FILE_UTD_LOOKUP_RULES,
): UtdLookupPlan {
  const safeMime = facts.mimeType.trim();
  const matched = matchOrderedRule(rules, {
    hasSpecificMime: safeMime.length > 0 && safeMime !== 'application/octet-stream',
    hasExtension: facts.hasExtension,
  });
  return matched?.plan ?? 'GENERIC_ONLY';
}

export type DropRecordKind = 'TEXT' | 'HYPERLINK' | 'IMAGE' | 'FILE' | 'IGNORE';

export interface DropRecordKindFacts {
  primaryType: string;
  plainTextType: string;
  hyperlinkType: string;
  imageType: string;
  fileType: string;
  fileUriType: string;
}

export type DropRecordMatchKey = 'PLAIN_TEXT' | 'HYPERLINK' | 'IMAGE_OR_CONTAINS' | 'FILE_OR_URI' | 'DEFAULT';

export interface DropRecordKindRule {
  match: DropRecordMatchKey;
  kind: DropRecordKind;
}

export const DROP_RECORD_KIND_RULES: readonly DropRecordKindRule[] = [
  { match: 'PLAIN_TEXT', kind: 'TEXT' },
  { match: 'HYPERLINK', kind: 'HYPERLINK' },
  { match: 'IMAGE_OR_CONTAINS', kind: 'IMAGE' },
  { match: 'FILE_OR_URI', kind: 'FILE' },
  { match: 'DEFAULT', kind: 'IGNORE' },
];

export interface DropRecordTypeRefs {
  plainTextType: string;
  hyperlinkType: string;
  imageType: string;
  fileType: string;
  fileUriType: string;
}

export interface DropRecordMatchRule {
  readonly plainText?: boolean;
  readonly hyperlink?: boolean;
  readonly imageOrContains?: boolean;
  readonly fileOrUri?: boolean;
  readonly match: DropRecordMatchKey;
}

export const DROP_RECORD_MATCH_RULES: readonly DropRecordMatchRule[] = [
  { plainText: true, match: 'PLAIN_TEXT' },
  { hyperlink: true, match: 'HYPERLINK' },
  { imageOrContains: true, match: 'IMAGE_OR_CONTAINS' },
  { fileOrUri: true, match: 'FILE_OR_URI' },
  { match: 'DEFAULT' },
];

export function classifyDropRecordKind(
  primaryType: string,
  facts: DropRecordTypeRefs,
  rules: readonly DropRecordKindRule[] = DROP_RECORD_KIND_RULES,
): DropRecordKind {
  const match = matchOrderedRule(DROP_RECORD_MATCH_RULES, {
    plainText: primaryType === facts.plainTextType,
    hyperlink: primaryType === facts.hyperlinkType,
    imageOrContains: primaryType === facts.imageType || primaryType.indexOf('image') >= 0,
    fileOrUri: primaryType === facts.fileType || primaryType === facts.fileUriType,
    default: true,
  })?.match ?? 'DEFAULT';
  return matchOrderedRule(rules, { match })?.kind ?? 'IGNORE';
}

const ALLOWED_LOCAL_ASSET_RE: RegExp = /^(index\.html|web-meta\.json|assets\/[\w.-]+\.[a-z0-9]+)$/;

export type LocalResourceRoute = 'PASS_THROUGH' | 'SERVE_DROP' | 'NOT_FOUND' | 'SERVE_APP_ASSET';

export interface LocalResourceRouteFacts {
  startsWithAppOrigin: boolean;
  path: string;
  hasDropBridge: boolean;
  hasMime: boolean;
}

export interface LocalResourceRouteRule {
  startsWithAppOrigin?: boolean;
  isDropRoute?: boolean;
  assetAllowed?: boolean;
  route: LocalResourceRoute;
}

export const LOCAL_RESOURCE_ROUTE_RULES: readonly LocalResourceRouteRule[] = [
  { startsWithAppOrigin: false, route: 'PASS_THROUGH' },
  { isDropRoute: true, route: 'SERVE_DROP' },
  { assetAllowed: false, route: 'NOT_FOUND' },
  { route: 'SERVE_APP_ASSET' },
];

export function routeLocalResourceRequest(
  facts: LocalResourceRouteFacts,
  rules: readonly LocalResourceRouteRule[] = LOCAL_RESOURCE_ROUTE_RULES,
): LocalResourceRoute {
  const matched = matchOrderedRule(rules, {
    startsWithAppOrigin: facts.startsWithAppOrigin,
    isDropRoute: facts.path.startsWith('__harmony_drop/') && facts.hasDropBridge,
    assetAllowed:
      facts.hasMime &&
      facts.path.indexOf('..') < 0 &&
      ALLOWED_LOCAL_ASSET_RE.test(facts.path),
  });
  return matched?.route ?? 'NOT_FOUND';
}

export type BackPressAction = 'DISPATCH_REMOTE_BACK' | 'CANCEL_PASTE' | 'SYSTEM_BACK' | 'WEB_BACKWARD';

export interface BackPressFacts {
  remoteAndroidGestureCaptureActive: boolean;
  controllerAttached: boolean;
  pasteVisible: boolean;
  canGoBack: boolean;
}

export interface BackPressRule {
  remoteCaptureReady?: boolean;
  pasteVisible?: boolean;
  webCanGoBack?: boolean;
  action: BackPressAction;
}

export const BACK_PRESS_RULES: readonly BackPressRule[] = [
  { remoteCaptureReady: true, action: 'DISPATCH_REMOTE_BACK' },
  { pasteVisible: true, action: 'CANCEL_PASTE' },
  { webCanGoBack: false, action: 'SYSTEM_BACK' },
  { action: 'WEB_BACKWARD' },
];

export function decideBackPressAction(
  facts: BackPressFacts,
  rules: readonly BackPressRule[] = BACK_PRESS_RULES,
): BackPressAction {
  const matched = matchOrderedRule(rules, {
    remoteCaptureReady: facts.remoteAndroidGestureCaptureActive && facts.controllerAttached,
    pasteVisible: facts.pasteVisible,
    webCanGoBack: facts.controllerAttached && facts.canGoBack,
  });
  return matched?.action ?? 'SYSTEM_BACK';
}

export type OrientationKey = 'LANDSCAPE' | 'PORTRAIT' | 'FOLLOW_DESKTOP';

export interface OrientationModeRule {
  mode?: string;
  key: OrientationKey;
}

export const ORIENTATION_MODE_RULES: readonly OrientationModeRule[] = [
  { mode: 'landscape', key: 'LANDSCAPE' },
  { mode: 'portrait', key: 'PORTRAIT' },
  { key: 'FOLLOW_DESKTOP' },
];

export function resolveOrientationKey(
  mode: string,
  rules: readonly OrientationModeRule[] = ORIENTATION_MODE_RULES,
): OrientationKey {
  const matched = matchOrderedRule(rules, { mode });
  return matched?.key ?? 'FOLLOW_DESKTOP';
}

export interface BackgroundConnectionTaskFacts {
  required: boolean;
  inForeground: boolean;
}

export interface BackgroundConnectionTaskRule {
  required?: boolean;
  inForeground?: boolean;
  active: boolean;
}

export const BACKGROUND_CONNECTION_TASK_TABLE: readonly BackgroundConnectionTaskRule[] = [
  { required: true, active: true },
  { active: false },
];

export function decideBackgroundConnectionTaskActive(
  facts: BackgroundConnectionTaskFacts,
  rules: readonly BackgroundConnectionTaskRule[] = BACKGROUND_CONNECTION_TASK_TABLE,
): boolean {
  const matched = matchOrderedRule(rules, {
    required: facts.required,
    inForeground: facts.inForeground,
  });
  return matched?.active ?? false;
}

export interface SuspendDelayFallbackFacts {
  required: boolean;
  inForeground: boolean;
  continuousTaskRunning: boolean;
}

export interface SuspendDelayFallbackRule {
  required?: boolean;
  inForeground?: boolean;
  continuousTaskRunning?: boolean;
  active: boolean;
}

export const SUSPEND_DELAY_FALLBACK_TABLE: readonly SuspendDelayFallbackRule[] = [
  { required: true, inForeground: false, continuousTaskRunning: false, active: true },
  { active: false },
];

export function decideSuspendDelayFallbackActive(
  facts: SuspendDelayFallbackFacts,
  rules: readonly SuspendDelayFallbackRule[] = SUSPEND_DELAY_FALLBACK_TABLE,
): boolean {
  const matched = matchOrderedRule(rules, {
    required: facts.required,
    inForeground: facts.inForeground,
    continuousTaskRunning: facts.continuousTaskRunning,
  });
  return matched?.active ?? false;
}

export type PageHideWebSuspendAction = 'NONE' | 'KEEP_ALIVE' | 'SUSPEND_MEDIA_AND_WEB';

export interface PageHideWebSuspendFacts {
  controllerAttached: boolean;
  keepConnectionAlive: boolean;
}

export interface PageHideWebSuspendRule {
  controllerAttached?: boolean;
  keepConnectionAlive?: boolean;
  action: PageHideWebSuspendAction;
}

export const PAGE_HIDE_WEB_SUSPEND_TABLE: readonly PageHideWebSuspendRule[] = [
  { controllerAttached: false, action: 'NONE' },
  { controllerAttached: true, keepConnectionAlive: true, action: 'KEEP_ALIVE' },
  { action: 'SUSPEND_MEDIA_AND_WEB' },
];

export function decidePageHideWebSuspendAction(
  facts: PageHideWebSuspendFacts,
  rules: readonly PageHideWebSuspendRule[] = PAGE_HIDE_WEB_SUSPEND_TABLE,
): PageHideWebSuspendAction {
  const matched = matchOrderedRule(rules, {
    controllerAttached: facts.controllerAttached,
    keepConnectionAlive: facts.keepConnectionAlive,
  });
  return matched?.action ?? 'SUSPEND_MEDIA_AND_WEB';
}

export type HarmonyDeviceFormFactor = 'phone' | 'foldable-wide' | 'tablet' | 'desktop';

export interface HarmonyDeviceProfile {
  deviceType: string;
  formFactor: HarmonyDeviceFormFactor;
  widthVp: number;
  heightVp: number;
  landscape: boolean;
  windowStatus: string;
}

export interface HarmonyDeviceFormFactorFacts {
  deviceType: string;
  widthVp: number;
  heightVp: number;
}

export interface HarmonyDeviceFormFactorRule {
  match: 'DESKTOP_DEVICE' | 'WIDE_DESKTOP_VP' | 'TABLET_DEVICE' | 'TABLET_VP' | 'FOLDABLE_WIDE_VP' | 'DEFAULT';
  formFactor: HarmonyDeviceFormFactor;
}

export const HARMONY_DEVICE_FORM_FACTOR_RULES: readonly HarmonyDeviceFormFactorRule[] = [
  { match: 'DESKTOP_DEVICE', formFactor: 'desktop' },
  { match: 'WIDE_DESKTOP_VP', formFactor: 'desktop' },
  { match: 'TABLET_DEVICE', formFactor: 'tablet' },
  { match: 'TABLET_VP', formFactor: 'tablet' },
  { match: 'FOLDABLE_WIDE_VP', formFactor: 'foldable-wide' },
  { match: 'DEFAULT', formFactor: 'phone' },
];

export interface HarmonyDeviceFormFactorMatchRule {
  readonly desktopDevice?: boolean;
  readonly wideDesktopVp?: boolean;
  readonly tabletDevice?: boolean;
  readonly tabletVp?: boolean;
  readonly foldableWideVp?: boolean;
  readonly match: HarmonyDeviceFormFactorRule['match'];
}

export const HARMONY_DEVICE_FORM_FACTOR_MATCH_RULES: readonly HarmonyDeviceFormFactorMatchRule[] = [
  { desktopDevice: true, match: 'DESKTOP_DEVICE' },
  { wideDesktopVp: true, match: 'WIDE_DESKTOP_VP' },
  { tabletDevice: true, match: 'TABLET_DEVICE' },
  { tabletVp: true, match: 'TABLET_VP' },
  { foldableWideVp: true, match: 'FOLDABLE_WIDE_VP' },
  { match: 'DEFAULT' },
];

export function decideHarmonyDeviceFormFactor(
  facts: HarmonyDeviceFormFactorFacts,
  rules: readonly HarmonyDeviceFormFactorRule[] = HARMONY_DEVICE_FORM_FACTOR_RULES,
): HarmonyDeviceFormFactor {
  const deviceType = normalizeHarmonyDeviceType(facts.deviceType);
  const widthVp = positiveRoundedVp(facts.widthVp, 0);
  const heightVp = positiveRoundedVp(facts.heightVp, 0);
  const match = matchOrderedRule(HARMONY_DEVICE_FORM_FACTOR_MATCH_RULES, {
    desktopDevice: deviceType === '2in1' || deviceType === 'tv',
    wideDesktopVp: widthVp >= 1024,
    tabletDevice: deviceType === 'tablet',
    tabletVp: widthVp >= 768,
    foldableWideVp: widthVp >= 560 && heightVp >= 420,
    default: true,
  })?.match ?? 'DEFAULT';
  return matchOrderedRule(rules, { match })?.formFactor ?? 'phone';
}

export function buildHarmonyDeviceProfile(
  deviceType: string,
  widthVp: number,
  heightVp: number,
  windowStatus: string = '',
): HarmonyDeviceProfile {
  const normalizedDeviceType = normalizeHarmonyDeviceType(deviceType);
  const safeWidthVp = positiveRoundedVp(widthVp, 0);
  const safeHeightVp = positiveRoundedVp(heightVp, 0);
  return {
    deviceType: normalizedDeviceType,
    formFactor: decideHarmonyDeviceFormFactor({
      deviceType: normalizedDeviceType,
      widthVp: safeWidthVp,
      heightVp: safeHeightVp,
    }),
    widthVp: safeWidthVp,
    heightVp: safeHeightVp,
    landscape: safeWidthVp > safeHeightVp,
    windowStatus: normalizeWindowStatus(windowStatus),
  };
}

export type HarmonyKeyboardShowAction = 'KEEP_NATIVE_ATTACHED' | 'TRY_ARKWEB_THEN_FALLBACK';

export interface HarmonyKeyboardShowFacts {
  nativeAttached: boolean;
  keyboardHeightPx: number;
  isRemoteIme: boolean;
}

export interface HarmonyKeyboardShowRule {
  nativeAttached?: boolean;
  keyboardVisible?: boolean;
  isRemoteIme?: boolean;
  action: HarmonyKeyboardShowAction;
}

export const HARMONY_KEYBOARD_SHOW_TABLE: readonly HarmonyKeyboardShowRule[] = [
  { nativeAttached: true, keyboardVisible: true, isRemoteIme: true, action: 'KEEP_NATIVE_ATTACHED' },
  { action: 'TRY_ARKWEB_THEN_FALLBACK' },
];

export function decideHarmonyKeyboardShowAction(
  facts: HarmonyKeyboardShowFacts,
  rules: readonly HarmonyKeyboardShowRule[] = HARMONY_KEYBOARD_SHOW_TABLE,
): HarmonyKeyboardShowAction {
  const matched = matchOrderedRule(rules, {
    nativeAttached: facts.nativeAttached,
    keyboardVisible: facts.keyboardHeightPx > 0,
    isRemoteIme: facts.isRemoteIme,
  });
  return matched?.action ?? 'TRY_ARKWEB_THEN_FALLBACK';
}

export type RenderExitedRecoveryAction = 'REFRESH_NOW' | 'DEFER_TO_FOREGROUND' | 'COOLDOWN_SKIP' | 'EXHAUSTED_SKIP';

export interface RenderExitedRecoveryFacts {
  controllerAttached: boolean;
  inForeground: boolean;
  attemptsInWindow: number;
  maxAttempts: number;
  elapsedSinceLastMs: number;
  cooldownMs: number;
}

export interface RenderExitedRecoveryRule {
  controllerAttached?: boolean;
  exhausted?: boolean;
  inForeground?: boolean;
  coolingDown?: boolean;
  action: RenderExitedRecoveryAction;
}

export const RENDER_EXITED_RECOVERY_TABLE: readonly RenderExitedRecoveryRule[] = [
  { controllerAttached: false, action: 'COOLDOWN_SKIP' },
  { exhausted: true, action: 'EXHAUSTED_SKIP' },
  { inForeground: false, action: 'DEFER_TO_FOREGROUND' },
  { coolingDown: true, action: 'COOLDOWN_SKIP' },
  { action: 'REFRESH_NOW' },
];

export function decideRenderExitedRecoveryAction(
  facts: RenderExitedRecoveryFacts,
  rules: readonly RenderExitedRecoveryRule[] = RENDER_EXITED_RECOVERY_TABLE,
): RenderExitedRecoveryAction {
  const matched = matchOrderedRule(rules, {
    controllerAttached: facts.controllerAttached,
    exhausted: facts.attemptsInWindow >= facts.maxAttempts,
    inForeground: facts.inForeground,
    coolingDown: facts.elapsedSinceLastMs >= 0 && facts.elapsedSinceLastMs < facts.cooldownMs,
  });
  return matched?.action ?? 'REFRESH_NOW';
}
