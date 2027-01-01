import { PANEL_DROP_ACTION_META, PANEL_DROP_PAYLOAD_RULES } from './panel-drop-policy.tables.generated';
// @policy-table
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

export const ZTERM_TRANSFER_ITEM_MIME = 'application/x-zterm-transfer-item';
export const ZTERM_PANE_TAB_MIME = 'application/x-zterm-pane-tab';

export type PanelDropAction =
  | 'pane-reorder'
  | 'paste-text'
  | 'paste-image'
  | 'download-and-paste-path'
  | 'ignore';

export type TransferDropKind = 'text' | 'image' | 'file';

export type TransferDropPayload =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'image'; readonly imagePngBase64: string; readonly label?: string }
  | {
      readonly kind: 'file';
      readonly itemId: string;
      readonly fileName: string;
      readonly bytes?: number;
      readonly mimeType?: string;
    };

export interface DragItemLike {
  readonly kind?: string;
  readonly type?: string;
}

export interface PanelDropPayloadRule {
  readonly ruleId: string;
  readonly hasPaneTab?: boolean;
  readonly hasTransferItem?: boolean;
  readonly transferKind?: TransferDropKind | null;
  readonly hasImageFile?: boolean;
  readonly hasNonImageFile?: boolean;
  readonly hasFilesType?: boolean;
  readonly hasPlainText?: boolean;
  readonly action: PanelDropAction;
  readonly showOverlay: boolean;
  readonly labelTemplate: string;
}

export interface PanelDropActionMeta {
  readonly action: PanelDropAction;
  readonly showOverlay: boolean;
  readonly labelTemplate: string;
}

function evalMacOps<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_ops_eval', req);
}

function collectNormalizedMime(acc: string[], entry: unknown): string[] {
  const push = typeof entry === 'string' && acc.push(entry.trim().toLowerCase());
  void push;
  return acc;
}

function normalizeMimeSet(types?: Iterable<string> | ArrayLike<string> | null): Set<string> {
  const list = (types && Array.from(types)) || [];
  return new Set(list.reduce(collectNormalizedMime, []));
}

interface ItemFacts {
  readonly hasItemPaneTab: boolean;
  readonly hasItemTransfer: boolean;
  readonly hasImageFile: boolean;
  readonly hasNonImageFile: boolean;
  readonly hasItemPlainText: boolean;
}

function foldDragItem(facts: ItemFacts, item: DragItemLike): ItemFacts {
  const kind = (typeof item?.kind === 'string' && item.kind.trim().toLowerCase()) || '';
  const mime = (typeof item?.type === 'string' && item.type.trim().toLowerCase()) || '';
  const isPaneTab = mime === ZTERM_PANE_TAB_MIME;
  const isTransfer = mime === ZTERM_TRANSFER_ITEM_MIME;
  const isFile = !isPaneTab && !isTransfer && kind === 'file';
  return {
    hasItemPaneTab: facts.hasItemPaneTab || isPaneTab,
    hasItemTransfer: facts.hasItemTransfer || isTransfer,
    hasImageFile: facts.hasImageFile || (isFile && mime.startsWith('image/')),
    hasNonImageFile: facts.hasNonImageFile || (isFile && !mime.startsWith('image/')),
    hasItemPlainText: facts.hasItemPlainText || (kind === 'string' && mime === 'text/plain'),
  };
}

export function classifyPanelDragTypes(
  types: Iterable<string> | ArrayLike<string> | null | undefined,
  items?: ArrayLike<DragItemLike> | null,
  transferKind?: TransferDropKind | null,
): PanelDropAction {
  const typeSet = normalizeMimeSet(types);
  const itemList = (items && Array.from(items)) || [];
  const itemFacts = itemList.reduce(foldDragItem, {
    hasItemPaneTab: false,
    hasItemTransfer: false,
    hasImageFile: false,
    hasNonImageFile: false,
    hasItemPlainText: false,
  });
  return evalMacOps<{ action: PanelDropAction }>({
    op: 'classify-panel-drag',
    hasPaneTab: typeSet.has(ZTERM_PANE_TAB_MIME) || itemFacts.hasItemPaneTab,
    hasTransferItem: typeSet.has(ZTERM_TRANSFER_ITEM_MIME) || itemFacts.hasItemTransfer || Boolean(transferKind),
    transferKind: transferKind ?? 'none',
    hasImageFile: itemFacts.hasImageFile,
    hasNonImageFile: itemFacts.hasNonImageFile,
    hasFilesType: typeSet.has('files'),
    hasPlainText: typeSet.has('text/plain') || itemFacts.hasItemPlainText,
  }).action;
}

export function shouldShowPanelDropOverlay(action: PanelDropAction): boolean {
  return evalMacOps<{ show: boolean }>({ op: 'panel-drop-meta', action }).show;
}

export function resolvePanelDropLabel(action: PanelDropAction, targetTitle?: string): string {
  return evalMacOps<{ label: string }>({
    op: 'panel-drop-label',
    action,
    targetTitle: targetTitle ?? null,
  }).label;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function safeParseDropJson(rawJson: string | null | undefined): unknown {
  try {
    return (typeof rawJson === 'string' && rawJson.trim().length > 0 && JSON.parse(rawJson)) || null;
  } catch {
    return null;
  }
}

export function parseTransferDropPayload(rawJson: string | null | undefined): TransferDropPayload | null {
  const parsed = safeParseDropJson(rawJson);
  const record = ((parsed && typeof parsed === 'object' && parsed) || null) as Record<string, unknown> | null;
  const textPayload = (record && record.kind === 'text' && isNonEmptyString(record.text)
    && { kind: 'text' as const, text: record.text }) || null;
  const imagePayload = (record && record.kind === 'image'
    && isNonEmptyString(record.imagePngBase64) && record.imagePngBase64.trim().length > 0
    && {
      kind: 'image' as const,
      imagePngBase64: record.imagePngBase64,
      ...((typeof record.label === 'string' && { label: record.label }) || {}),
    }) || null;
  const filePayload = (record && record.kind === 'file'
    && isNonEmptyString(record.itemId) && record.itemId.trim().length > 0
    && isNonEmptyString(record.fileName) && record.fileName.trim().length > 0
    && {
      kind: 'file' as const,
      itemId: record.itemId,
      fileName: record.fileName,
      ...((typeof record.bytes === 'number' && Number.isFinite(record.bytes) && { bytes: record.bytes }) || {}),
      ...((typeof record.mimeType === 'string' && { mimeType: record.mimeType }) || {}),
    }) || null;
  return textPayload || imagePayload || filePayload || null;
}

export { PANEL_DROP_ACTION_META, PANEL_DROP_PAYLOAD_RULES };
