// @policy-table

export const HARMONY_CONTENT_TYPES: Record<string, string> = {
  'html': 'text/html',
  'js': 'text/javascript',
  'css': 'text/css',
  'png': 'image/png',
  'svg': 'image/svg+xml',
  'wasm': 'application/wasm',
  'woff2': 'font/woff2',
  'jpg': 'image/jpeg',
  'jpeg': 'image/jpeg',
  'webp': 'image/webp',
  'gif': 'image/gif',
  'bmp': 'image/bmp',
  'pdf': 'application/pdf',
  'txt': 'text/plain',
  'json': 'application/json',
};

const INVALID_FILENAME_CHARS_RE: RegExp = new RegExp('[\\x00-\\x1f<>:\\x22|?*]', 'g');
const IMAGE_FILE_NAME_RE: RegExp = /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i;
const ALLOWED_LOCAL_ASSET_RE: RegExp = /^(index\.html|web-meta\.json|assets\/[\w.-]+\.[a-z0-9]+)$/;
const COLLISION_CANDIDATES: readonly number[] = Array.from({ length: 9998 }, (_value: number, idx: number): number => idx + 2);

export interface FileNameParts {
  stem: string;
  ext: string;
}

export function sanitizeBaseName(raw: string): string {
  const normalized = raw.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const cleaned = base.replace(INVALID_FILENAME_CHARS_RE, '_').trim();
  const invalid = cleaned.length === 0 || cleaned === '.' || cleaned === '..';
  return invalid ? 'download.bin' : cleaned;
}

export function splitNameAndExtension(fileName: string): FileNameParts {
  const dot = fileName.lastIndexOf('.');
  const hasExt = dot > 0 && dot < fileName.length - 1;
  return hasExt
    ? { stem: fileName.slice(0, dot), ext: fileName.slice(dot) }
    : { stem: fileName, ext: '' };
}

export function resolveCollisionFreeName(existingNames: readonly string[], fileName: string): string {
  const safeName = sanitizeBaseName(fileName);
  const taken = new Set<string>(existingNames.map((name: string): string => name.toLowerCase()));
  const parts = splitNameAndExtension(safeName);
  const freeCounter = COLLISION_CANDIDATES.find((counter: number): boolean => (
    !taken.has(`${parts.stem} (${counter})${parts.ext}`.toLowerCase())
  ));
  const fallbackName = freeCounter !== undefined
    ? `${parts.stem} (${freeCounter})${parts.ext}`
    : `${parts.stem} (${Date.now()})${parts.ext}`;
  return taken.has(safeName.toLowerCase()) ? fallbackName : safeName;
}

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
  const validName = facts.isString && facts.trimmedLength > 0;
  const matched = rules.find((rule: SaveFileInputRule): boolean => (
    rule.validName === undefined || rule.validName === validName
  ));
  return matched ? matched.action : 'REJECT_MISSING_NAME';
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
  const validPath = facts.isPathString && facts.trimmedPathLength > 0;
  const matched = rules.find((rule: OpenOrShareRule): boolean => (
    (rule.validPath === undefined || rule.validPath === validPath) &&
    (rule.fileSizeValid === undefined || rule.fileSizeValid === facts.fileSizeValid) &&
    (rule.mode === undefined || rule.mode === facts.mode)
  ));
  return matched ? matched.action : 'REJECT_INVALID_FILE';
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
  const hasSpecificMime = safeMime.length > 0 && safeMime !== 'application/octet-stream';
  const matched = rules.find((rule: UtdLookupRule): boolean => (
    (rule.hasSpecificMime === undefined || rule.hasSpecificMime === hasSpecificMime) &&
    (rule.hasExtension === undefined || rule.hasExtension === facts.hasExtension)
  ));
  return matched ? matched.plan : 'GENERIC_ONLY';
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

export function classifyDropRecordKind(
  primaryType: string,
  facts: DropRecordTypeRefs,
  rules: readonly DropRecordKindRule[] = DROP_RECORD_KIND_RULES,
): DropRecordKind {
  const matchPredicates = new Map<DropRecordMatchKey, boolean>([
    ['PLAIN_TEXT', primaryType === facts.plainTextType],
    ['HYPERLINK', primaryType === facts.hyperlinkType],
    ['IMAGE_OR_CONTAINS', primaryType === facts.imageType || primaryType.indexOf('image') >= 0],
    ['FILE_OR_URI', primaryType === facts.fileType || primaryType === facts.fileUriType],
    ['DEFAULT', true],
  ]);
  const matched = rules.find((rule: DropRecordKindRule): boolean => matchPredicates.get(rule.match) === true);
  return matched ? matched.kind : 'IGNORE';
}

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
  const isDropRoute = facts.path.startsWith('__harmony_drop/') && facts.hasDropBridge;
  const assetAllowed =
    facts.hasMime &&
    facts.path.indexOf('..') < 0 &&
    ALLOWED_LOCAL_ASSET_RE.test(facts.path);
  const matched = rules.find((rule: LocalResourceRouteRule): boolean => (
    (rule.startsWithAppOrigin === undefined || rule.startsWithAppOrigin === facts.startsWithAppOrigin) &&
    (rule.isDropRoute === undefined || rule.isDropRoute === isDropRoute) &&
    (rule.assetAllowed === undefined || rule.assetAllowed === assetAllowed)
  ));
  return matched ? matched.route : 'NOT_FOUND';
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
  const remoteCaptureReady = facts.remoteAndroidGestureCaptureActive && facts.controllerAttached;
  const webCanGoBack = facts.controllerAttached && facts.canGoBack;
  const matched = rules.find((rule: BackPressRule): boolean => (
    (rule.remoteCaptureReady === undefined || rule.remoteCaptureReady === remoteCaptureReady) &&
    (rule.pasteVisible === undefined || rule.pasteVisible === facts.pasteVisible) &&
    (rule.webCanGoBack === undefined || rule.webCanGoBack === webCanGoBack)
  ));
  return matched ? matched.action : 'SYSTEM_BACK';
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
  const matched = rules.find((rule: OrientationModeRule): boolean => (
    rule.mode === undefined || rule.mode === mode
  ));
  return matched ? matched.key : 'FOLLOW_DESKTOP';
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
  const matched = rules.find((rule: BackgroundConnectionTaskRule): boolean => (
    (rule.required === undefined || rule.required === facts.required) &&
    (rule.inForeground === undefined || rule.inForeground === facts.inForeground)
  ));
  return matched ? matched.active : false;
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
  const matched = rules.find((rule: SuspendDelayFallbackRule): boolean => (
    (rule.required === undefined || rule.required === facts.required) &&
    (rule.inForeground === undefined || rule.inForeground === facts.inForeground) &&
    (rule.continuousTaskRunning === undefined || rule.continuousTaskRunning === facts.continuousTaskRunning)
  ));
  return matched ? matched.active : false;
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
  const matched = rules.find((rule: PageHideWebSuspendRule): boolean => (
    (rule.controllerAttached === undefined || rule.controllerAttached === facts.controllerAttached) &&
    (rule.keepConnectionAlive === undefined || rule.keepConnectionAlive === facts.keepConnectionAlive)
  ));
  return matched ? matched.action : 'SUSPEND_MEDIA_AND_WEB';
}

export function inferDropName(uri: string, fallback: string): string {
  const clean = uri.split(/[?#]/)[0];
  const slash = clean.lastIndexOf('/');
  const segment = slash >= 0 && slash + 1 < clean.length ? clean.slice(slash + 1) : '';
  try {
    return segment.length > 0 ? decodeURIComponent(segment) : fallback;
  } catch {
    return segment.length > 0 ? segment : fallback;
  }
}

export function inferDropMime(name: string, fallbackMime: string): string {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 && dot + 1 < name.length ? name.slice(dot + 1).toLowerCase() : '';
  return HARMONY_CONTENT_TYPES[ext] ?? fallbackMime;
}

export function isImageFileName(name: string): boolean {
  return IMAGE_FILE_NAME_RE.test(name);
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

const KNOWN_HARMONY_DEVICE_TYPES: Record<string, string> = {
  'phone': 'phone',
  'tablet': 'tablet',
  '2in1': '2in1',
  'car': 'car',
  'tv': 'tv',
  'wearable': 'wearable',
  'default': 'default',
};

export const HARMONY_DEVICE_FORM_FACTOR_RULES: readonly HarmonyDeviceFormFactorRule[] = [
  { match: 'DESKTOP_DEVICE', formFactor: 'desktop' },
  { match: 'WIDE_DESKTOP_VP', formFactor: 'desktop' },
  { match: 'TABLET_DEVICE', formFactor: 'tablet' },
  { match: 'TABLET_VP', formFactor: 'tablet' },
  { match: 'FOLDABLE_WIDE_VP', formFactor: 'foldable-wide' },
  { match: 'DEFAULT', formFactor: 'phone' },
];

export function normalizeHarmonyDeviceType(raw: string): string {
  const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return KNOWN_HARMONY_DEVICE_TYPES[key] ?? 'default';
}

export function decideHarmonyDeviceFormFactor(
  facts: HarmonyDeviceFormFactorFacts,
  rules: readonly HarmonyDeviceFormFactorRule[] = HARMONY_DEVICE_FORM_FACTOR_RULES,
): HarmonyDeviceFormFactor {
  const deviceType = normalizeHarmonyDeviceType(facts.deviceType);
  const widthVp = Number.isFinite(facts.widthVp) && facts.widthVp > 0 ? Math.round(facts.widthVp) : 0;
  const heightVp = Number.isFinite(facts.heightVp) && facts.heightVp > 0 ? Math.round(facts.heightVp) : 0;
  const predicates = new Map<string, boolean>([
    ['DESKTOP_DEVICE', deviceType === '2in1' || deviceType === 'tv'],
    ['WIDE_DESKTOP_VP', widthVp >= 1024],
    ['TABLET_DEVICE', deviceType === 'tablet'],
    ['TABLET_VP', widthVp >= 768],
    ['FOLDABLE_WIDE_VP', widthVp >= 560 && heightVp >= 420],
    ['DEFAULT', true],
  ]);
  const matched = rules.find((rule: HarmonyDeviceFormFactorRule): boolean => predicates.get(rule.match) === true);
  return matched ? matched.formFactor : 'phone';
}

export function buildHarmonyDeviceProfile(
  deviceType: string,
  widthVp: number,
  heightVp: number,
  windowStatus: string = '',
): HarmonyDeviceProfile {
  const normalizedDeviceType = normalizeHarmonyDeviceType(deviceType);
  const safeWidthVp = Number.isFinite(widthVp) && widthVp > 0 ? Math.round(widthVp) : 0;
  const safeHeightVp = Number.isFinite(heightVp) && heightVp > 0 ? Math.round(heightVp) : 0;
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
    windowStatus: typeof windowStatus === 'string' ? windowStatus : '',
  };
}
