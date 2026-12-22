import { decideRow } from '@zterm/shared';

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

// @table:decisions object=PanelDropPolicy module=panel_drop_policy
export const PANEL_DROP_ACTION_META: readonly PanelDropActionMeta[] = Object.freeze([
  { action: 'pane-reorder', showOverlay: false, labelTemplate: '' },
  { action: 'paste-image', showOverlay: true, labelTemplate: '松开粘贴图片到 {target}' },
  { action: 'paste-text', showOverlay: true, labelTemplate: '松开粘贴文字到 {target}' },
  { action: 'download-and-paste-path', showOverlay: true, labelTemplate: '松开下载并贴入文件路径到 {target}' },
  { action: 'ignore', showOverlay: false, labelTemplate: '' },
]);

// @table:decisions object=PanelDropPolicy module=panel_drop_policy
export const PANEL_DROP_PAYLOAD_RULES: readonly PanelDropPayloadRule[] = Object.freeze([
  {
    ruleId: 'pane-tab-reorder',
    hasPaneTab: true,
    action: 'pane-reorder',
    showOverlay: false,
    labelTemplate: '',
  },
  {
    ruleId: 'transfer-item-image',
    hasPaneTab: false,
    hasTransferItem: true,
    transferKind: 'image',
    action: 'paste-image',
    showOverlay: true,
    labelTemplate: '松开粘贴图片到 {target}',
  },
  {
    ruleId: 'transfer-item-file',
    hasPaneTab: false,
    hasTransferItem: true,
    transferKind: 'file',
    action: 'download-and-paste-path',
    showOverlay: true,
    labelTemplate: '松开下载并贴入文件路径到 {target}',
  },
  {
    ruleId: 'transfer-item-text',
    hasPaneTab: false,
    hasTransferItem: true,
    transferKind: 'text',
    action: 'paste-text',
    showOverlay: true,
    labelTemplate: '松开粘贴文字到 {target}',
  },
  {
    ruleId: 'transfer-item-with-image-type',
    hasPaneTab: false,
    hasTransferItem: true,
    transferKind: null,
    hasImageFile: true,
    action: 'paste-image',
    showOverlay: true,
    labelTemplate: '松开粘贴图片到 {target}',
  },
  {
    ruleId: 'transfer-item-unknown-default',
    hasPaneTab: false,
    hasTransferItem: true,
    transferKind: null,
    hasImageFile: false,
    action: 'paste-text',
    showOverlay: true,
    labelTemplate: '松开粘贴文字到 {target}',
  },
  {
    ruleId: 'external-image-file',
    hasPaneTab: false,
    hasTransferItem: false,
    hasImageFile: true,
    action: 'paste-image',
    showOverlay: true,
    labelTemplate: '松开粘贴图片到 {target}',
  },
  {
    ruleId: 'external-non-image-file',
    hasPaneTab: false,
    hasTransferItem: false,
    hasImageFile: false,
    hasNonImageFile: true,
    action: 'download-and-paste-path',
    showOverlay: true,
    labelTemplate: '松开下载并贴入文件路径到 {target}',
  },
  {
    ruleId: 'external-files-untyped',
    hasPaneTab: false,
    hasTransferItem: false,
    hasImageFile: false,
    hasNonImageFile: false,
    hasFilesType: true,
    action: 'download-and-paste-path',
    showOverlay: true,
    labelTemplate: '松开下载并贴入文件路径到 {target}',
  },
  {
    ruleId: 'external-plain-text',
    hasPaneTab: false,
    hasTransferItem: false,
    hasImageFile: false,
    hasNonImageFile: false,
    hasFilesType: false,
    hasPlainText: true,
    action: 'paste-text',
    showOverlay: true,
    labelTemplate: '松开粘贴文字到 {target}',
  },
  {
    ruleId: 'fallback-ignore',
    hasPaneTab: false,
    hasTransferItem: false,
    hasImageFile: false,
    hasNonImageFile: false,
    hasFilesType: false,
    hasPlainText: false,
    action: 'ignore',
    showOverlay: false,
    labelTemplate: '',
  },
]);

interface NormalizedDragFacts {
  readonly hasPaneTab: boolean;
  readonly hasTransferItem: boolean;
  readonly transferKind: TransferDropKind | null;
  readonly hasImageFile: boolean;
  readonly hasNonImageFile: boolean;
  readonly hasFilesType: boolean;
  readonly hasPlainText: boolean;
}

function matchesRuleField<T>(expected: T | undefined, actual: T): boolean {
  return expected === undefined || expected === actual;
}

function normalizeMimeSet(types?: Iterable<string> | ArrayLike<string> | null): Set<string> {
  const result = new Set<string>();
  if (!types) return result;
  const list = Array.from(types);
  for (const entry of list) {
    if (typeof entry === 'string') {
      result.add(entry.trim().toLowerCase());
    }
  }
  return result;
}

function extractDragFacts(
  types: Iterable<string> | ArrayLike<string> | null | undefined,
  items?: ArrayLike<DragItemLike> | null,
  transferKind?: TransferDropKind | null,
): NormalizedDragFacts {
  const typeSet = normalizeMimeSet(types);
  let hasImageFile = false;
  let hasNonImageFile = false;
  let hasItemPlainText = false;
  let hasItemPaneTab = false;
  let hasItemTransfer = false;

  if (items) {
    const itemList = Array.from(items);
    for (const item of itemList) {
      const kind = typeof item?.kind === 'string' ? item.kind.trim().toLowerCase() : '';
      const mime = typeof item?.type === 'string' ? item.type.trim().toLowerCase() : '';
      if (mime === ZTERM_PANE_TAB_MIME) {
        hasItemPaneTab = true;
      } else if (mime === ZTERM_TRANSFER_ITEM_MIME) {
        hasItemTransfer = true;
      } else if (kind === 'file') {
        if (mime.startsWith('image/')) {
          hasImageFile = true;
        } else {
          hasNonImageFile = true;
        }
      } else if (kind === 'string' && mime === 'text/plain') {
        hasItemPlainText = true;
      }
    }
  }

  return {
    hasPaneTab: typeSet.has(ZTERM_PANE_TAB_MIME) || hasItemPaneTab,
    hasTransferItem: typeSet.has(ZTERM_TRANSFER_ITEM_MIME) || hasItemTransfer || Boolean(transferKind),
    transferKind: transferKind ?? null,
    hasImageFile,
    hasNonImageFile,
    hasFilesType: typeSet.has('files'),
    hasPlainText: typeSet.has('text/plain') || hasItemPlainText,
  };
}

function matchPanelDropRule(facts: NormalizedDragFacts): PanelDropPayloadRule {
  return decideRow(
    PANEL_DROP_PAYLOAD_RULES,
    (rule) =>
      matchesRuleField(rule.hasPaneTab, facts.hasPaneTab)
      && matchesRuleField(rule.hasTransferItem, facts.hasTransferItem)
      && matchesRuleField(rule.transferKind, facts.transferKind)
      && matchesRuleField(rule.hasImageFile, facts.hasImageFile)
      && matchesRuleField(rule.hasNonImageFile, facts.hasNonImageFile)
      && matchesRuleField(rule.hasFilesType, facts.hasFilesType)
      && matchesRuleField(rule.hasPlainText, facts.hasPlainText),
  );
}

export function classifyPanelDragTypes(
  types: Iterable<string> | ArrayLike<string> | null | undefined,
  items?: ArrayLike<DragItemLike> | null,
  transferKind?: TransferDropKind | null,
): PanelDropAction {
  return matchPanelDropRule(extractDragFacts(types, items, transferKind)).action;
}

export function shouldShowPanelDropOverlay(action: PanelDropAction): boolean {
  return decideRow(PANEL_DROP_ACTION_META, (row) => row.action === action).showOverlay;
}

export function resolvePanelDropLabel(action: PanelDropAction, targetTitle?: string): string {
  const row = decideRow(PANEL_DROP_ACTION_META, (row) => row.action === action);
  if (!row.showOverlay || !row.labelTemplate) {
    return '';
  }
  const target = targetTitle?.trim() || '当前面板';
  return row.labelTemplate.replace('{target}', target);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function parseTransferDropPayload(rawJson: string | null | undefined): TransferDropPayload | null {
  if (typeof rawJson !== 'string' || rawJson.trim().length === 0) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (record.kind === 'text' && isNonEmptyString(record.text)) {
    return { kind: 'text', text: record.text };
  }
  if (record.kind === 'image' && isNonEmptyString(record.imagePngBase64) && record.imagePngBase64.trim().length > 0) {
    return {
      kind: 'image',
      imagePngBase64: record.imagePngBase64,
      ...(typeof record.label === 'string' ? { label: record.label } : {}),
    };
  }
  if (
    record.kind === 'file'
    && isNonEmptyString(record.itemId)
    && record.itemId.trim().length > 0
    && isNonEmptyString(record.fileName)
    && record.fileName.trim().length > 0
  ) {
    return {
      kind: 'file',
      itemId: record.itemId,
      fileName: record.fileName,
      ...(typeof record.bytes === 'number' && Number.isFinite(record.bytes) ? { bytes: record.bytes } : {}),
      ...(typeof record.mimeType === 'string' ? { mimeType: record.mimeType } : {}),
    };
  }
  return null;
}
