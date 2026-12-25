// @policy-table
import { decideMacExactStrictNull, decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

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

// @table:decisions id=panel_drop_policy.panel_drop_action_meta object=PanelDropPolicy module=panel_drop_policy
export const PANEL_DROP_ACTION_META: readonly PanelDropActionMeta[] = Object.freeze([
  { action: 'pane-reorder', showOverlay: false, labelTemplate: '' },
  { action: 'paste-image', showOverlay: true, labelTemplate: '松开粘贴图片到 {target}' },
  { action: 'paste-text', showOverlay: true, labelTemplate: '松开粘贴文字到 {target}' },
  { action: 'download-and-paste-path', showOverlay: true, labelTemplate: '松开下载并贴入文件路径到 {target}' },
  { action: 'ignore', showOverlay: false, labelTemplate: '' },
]);

// @table:decisions id=panel_drop_policy.panel_drop_payload_rules object=PanelDropPolicy module=panel_drop_policy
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

function normalizeMimeSet(types?: Iterable<string> | ArrayLike<string> | null): Set<string> {
  return new Set(
    types
      ? Array.from(types)
          .filter((entry): entry is string => typeof entry === 'string')
          .map((entry) => entry.trim().toLowerCase())
      : [],
  );
}

function extractDragFacts(
  types: Iterable<string> | ArrayLike<string> | null | undefined,
  items?: ArrayLike<DragItemLike> | null,
  transferKind?: TransferDropKind | null,
): NormalizedDragFacts {
  const typeSet = normalizeMimeSet(types);
  const itemFacts = (items ? Array.from(items) : []).reduce((facts, item) => {
    const kind = typeof item?.kind === 'string' ? item.kind.trim().toLowerCase() : '';
    const mime = typeof item?.type === 'string' ? item.type.trim().toLowerCase() : '';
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
  }, {
    hasItemPaneTab: false,
    hasItemTransfer: false,
    hasImageFile: false,
    hasNonImageFile: false,
    hasItemPlainText: false,
  });

  return {
    hasPaneTab: typeSet.has(ZTERM_PANE_TAB_MIME) || itemFacts.hasItemPaneTab,
    hasTransferItem: typeSet.has(ZTERM_TRANSFER_ITEM_MIME) || itemFacts.hasItemTransfer || Boolean(transferKind),
    transferKind: transferKind ?? null,
    hasImageFile: itemFacts.hasImageFile,
    hasNonImageFile: itemFacts.hasNonImageFile,
    hasFilesType: typeSet.has('files'),
    hasPlainText: typeSet.has('text/plain') || itemFacts.hasItemPlainText,
  };
}

function matchPanelDropRule(facts: NormalizedDragFacts): PanelDropPayloadRule {
  return decideMacExactStrictNull(PANEL_DROP_PAYLOAD_RULES, {
    hasPaneTab: facts.hasPaneTab,
    hasTransferItem: facts.hasTransferItem,
    transferKind: facts.transferKind,
    hasImageFile: facts.hasImageFile,
    hasNonImageFile: facts.hasNonImageFile,
    hasFilesType: facts.hasFilesType,
    hasPlainText: facts.hasPlainText,
  });
}

export function classifyPanelDragTypes(
  types: Iterable<string> | ArrayLike<string> | null | undefined,
  items?: ArrayLike<DragItemLike> | null,
  transferKind?: TransferDropKind | null,
): PanelDropAction {
  return matchPanelDropRule(extractDragFacts(types, items, transferKind)).action;
}

export function shouldShowPanelDropOverlay(action: PanelDropAction): boolean {
  return decideWorkspaceExact(PANEL_DROP_ACTION_META, { action }).showOverlay;
}

export function resolvePanelDropLabel(action: PanelDropAction, targetTitle?: string): string {
  const row = decideWorkspaceExact(PANEL_DROP_ACTION_META, { action });
  const target = targetTitle?.trim() || '当前面板';
  return row.showOverlay && row.labelTemplate ? row.labelTemplate.replace('{target}', target) : '';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function parseTransferDropPayload(rawJson: string | null | undefined): TransferDropPayload | null {
  const parsed = typeof rawJson === 'string' && rawJson.trim().length > 0
    ? (() => {
      try {
        return JSON.parse(rawJson) as unknown;
      } catch {
        return null;
      }
    })()
    : null;
  const record = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  return !record
    ? null
    : record.kind === 'text' && isNonEmptyString(record.text)
      ? { kind: 'text', text: record.text }
      : record.kind === 'image'
        && isNonEmptyString(record.imagePngBase64)
        && record.imagePngBase64.trim().length > 0
        ? {
          kind: 'image',
          imagePngBase64: record.imagePngBase64,
          ...(typeof record.label === 'string' ? { label: record.label } : {}),
        }
        : record.kind === 'file'
          && isNonEmptyString(record.itemId)
          && record.itemId.trim().length > 0
          && isNonEmptyString(record.fileName)
          && record.fileName.trim().length > 0
          ? {
            kind: 'file',
            itemId: record.itemId,
            fileName: record.fileName,
            ...(typeof record.bytes === 'number' && Number.isFinite(record.bytes) ? { bytes: record.bytes } : {}),
            ...(typeof record.mimeType === 'string' ? { mimeType: record.mimeType } : {}),
          }
          : null;
}
