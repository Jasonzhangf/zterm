import { describe, expect, it } from 'vitest';
import {
  classifyPanelDragTypes,
  PANEL_DROP_PAYLOAD_RULES,
  parseTransferDropPayload,
  resolvePanelDropLabel,
  shouldShowPanelDropOverlay,
  ZTERM_PANE_TAB_MIME,
  ZTERM_TRANSFER_ITEM_MIME,
} from './panel-drop-policy';

describe('panel-drop-policy', () => {
  it('defines declarative decision rules for all panel drop actions', () => {
    expect(ZTERM_TRANSFER_ITEM_MIME).toBe('application/x-zterm-transfer-item');
    expect(ZTERM_PANE_TAB_MIME).toBe('application/x-zterm-pane-tab');
    expect(PANEL_DROP_PAYLOAD_RULES.length).toBeGreaterThanOrEqual(8);
    expect(shouldShowPanelDropOverlay('pane-reorder')).toBe(false);
    expect(shouldShowPanelDropOverlay('ignore')).toBe(false);
    expect(shouldShowPanelDropOverlay('paste-text')).toBe(true);
    expect(shouldShowPanelDropOverlay('paste-image')).toBe(true);
    expect(shouldShowPanelDropOverlay('download-and-paste-path')).toBe(true);
  });

  it('always gives pane-reorder priority so pane tab dragging stays untouched', () => {
    expect(classifyPanelDragTypes([ZTERM_PANE_TAB_MIME])).toBe('pane-reorder');
    expect(classifyPanelDragTypes([ZTERM_PANE_TAB_MIME, 'text/plain'])).toBe('pane-reorder');
    expect(
      classifyPanelDragTypes([ZTERM_PANE_TAB_MIME, ZTERM_TRANSFER_ITEM_MIME, 'Files'], [
        { kind: 'file', type: 'image/png' },
      ]),
    ).toBe('pane-reorder');
    expect(
      classifyPanelDragTypes([], [{ kind: 'string', type: ZTERM_PANE_TAB_MIME }]),
    ).toBe('pane-reorder');
  });

  it('classifies transfer items by explicit kind and falls back gracefully during dragover', () => {
    expect(classifyPanelDragTypes([ZTERM_TRANSFER_ITEM_MIME], null, 'text')).toBe('paste-text');
    expect(classifyPanelDragTypes([ZTERM_TRANSFER_ITEM_MIME], null, 'image')).toBe('paste-image');
    expect(classifyPanelDragTypes([ZTERM_TRANSFER_ITEM_MIME], null, 'file')).toBe('download-and-paste-path');
    expect(classifyPanelDragTypes([ZTERM_TRANSFER_ITEM_MIME])).toBe('paste-text');
    expect(
      classifyPanelDragTypes([ZTERM_TRANSFER_ITEM_MIME], [{ kind: 'file', type: 'image/png' }]),
    ).toBe('paste-image');
  });

  it('classifies external files and text payloads accurately', () => {
    expect(
      classifyPanelDragTypes(['Files'], [{ kind: 'file', type: 'image/png' }]),
    ).toBe('paste-image');
    expect(
      classifyPanelDragTypes([], [{ kind: 'file', type: 'image/jpeg' }]),
    ).toBe('paste-image');
    expect(
      classifyPanelDragTypes(['Files'], [{ kind: 'file', type: 'application/pdf' }]),
    ).toBe('download-and-paste-path');
    expect(
      classifyPanelDragTypes(['Files'], [{ kind: 'file', type: '' }]),
    ).toBe('download-and-paste-path');
    expect(classifyPanelDragTypes(['Files'])).toBe('download-and-paste-path');
    expect(
      classifyPanelDragTypes(['Files', 'text/plain'], [{ kind: 'file', type: 'image/webp' }]),
    ).toBe('paste-image');
    expect(classifyPanelDragTypes(['text/plain'])).toBe('paste-text');
    expect(
      classifyPanelDragTypes([], [{ kind: 'string', type: 'text/plain' }]),
    ).toBe('paste-text');
    expect(classifyPanelDragTypes(['text/uri-list'])).toBe('ignore');
    expect(classifyPanelDragTypes(['text/html'])).toBe('ignore');
    expect(classifyPanelDragTypes([])).toBe('ignore');
  });

  it('resolves localized drop labels with target fallback', () => {
    expect(resolvePanelDropLabel('paste-image', 'WeChat')).toBe('松开粘贴图片到 WeChat');
    expect(resolvePanelDropLabel('paste-text', 'Terminal')).toBe('松开粘贴文字到 Terminal');
    expect(resolvePanelDropLabel('download-and-paste-path', 'Claude')).toBe(
      '松开下载并贴入文件路径到 Claude',
    );
    expect(resolvePanelDropLabel('paste-image', '   ')).toBe('松开粘贴图片到 当前面板');
    expect(resolvePanelDropLabel('paste-text')).toBe('松开粘贴文字到 当前面板');
    expect(resolvePanelDropLabel('pane-reorder', 'Terminal')).toBe('');
    expect(resolvePanelDropLabel('ignore', 'Terminal')).toBe('');
  });

  it('parses transfer drop payloads strictly and preserves exact text whitespace', () => {
    expect(
      parseTransferDropPayload(JSON.stringify({ kind: 'text', text: '  hello world \n' })),
    ).toEqual({ kind: 'text', text: '  hello world \n' });

    expect(
      parseTransferDropPayload(
        JSON.stringify({ kind: 'image', imagePngBase64: 'iVBORw0KGgo=', label: 'Shot 1' }),
      ),
    ).toEqual({ kind: 'image', imagePngBase64: 'iVBORw0KGgo=', label: 'Shot 1' });

    expect(
      parseTransferDropPayload(
        JSON.stringify({
          kind: 'file',
          itemId: 'hub-42',
          fileName: 'report.pdf',
          bytes: 1024,
          mimeType: 'application/pdf',
        }),
      ),
    ).toEqual({
      kind: 'file',
      itemId: 'hub-42',
      fileName: 'report.pdf',
      bytes: 1024,
      mimeType: 'application/pdf',
    });

    expect(parseTransferDropPayload('')).toBeNull();
    expect(parseTransferDropPayload('{bad-json')).toBeNull();
    expect(parseTransferDropPayload(JSON.stringify({ kind: 'text', text: '' }))).toBeNull();
    expect(parseTransferDropPayload(JSON.stringify({ kind: 'image', imagePngBase64: '   ' }))).toBeNull();
    expect(parseTransferDropPayload(JSON.stringify({ kind: 'file', itemId: 'hub-1', fileName: '' }))).toBeNull();
    expect(parseTransferDropPayload(JSON.stringify({ kind: 'unknown', value: 1 }))).toBeNull();
  });
});
