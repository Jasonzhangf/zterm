import { describe, expect, it } from 'vitest';
import {
  bindPanelContent,
  isPanelEmpty,
  resolvePanelActiveTab,
  resolvePanelContent,
  resolvePanelSessionId,
} from './panel-binding';

describe('panel-binding', () => {
  it('resolves exact active tab and honors fallbackToFirst option', () => {
    const pane = {
      activeTabId: 'missing',
      tabs: [
        { id: 't1', sessionId: 's1', content: { kind: 'tui', title: 'one' } },
        { id: 't2', sessionId: 's2', content: { kind: 'stream', title: 'two' } },
      ],
    };
    expect(resolvePanelActiveTab(pane)?.id).toBe('t1');
    expect(resolvePanelActiveTab(pane, { fallbackToFirst: false })).toBeNull();
    expect(resolvePanelActiveTab({ ...pane, activeTabId: 't2' }, { fallbackToFirst: false })?.id).toBe('t2');
    expect(resolvePanelActiveTab(null)).toBeNull();
  });

  it('resolves content and sessionId from active tab', () => {
    const pane = {
      activeTabId: 't2',
      tabs: [
        { id: 't1', sessionId: 's1', content: { kind: 'tui', title: 'one' } },
        { id: 't2', sessionId: '', content: { kind: 'stream', title: 'two' } },
      ],
    };
    expect(resolvePanelContent(pane, { fallbackToFirst: false })).toEqual({ kind: 'stream', title: 'two' });
    expect(resolvePanelSessionId(pane, { fallbackToFirst: false })).toBeNull();
    expect(resolvePanelSessionId({ ...pane, activeTabId: 't1' }, { fallbackToFirst: false })).toBe('s1');
  });

  it('detects empty panels across tab.kind and tab.content.kind', () => {
    expect(isPanelEmpty(null)).toBe(true);
    expect(isPanelEmpty({ activeTabId: '', tabs: [] })).toBe(true);
    expect(isPanelEmpty({ activeTabId: 'e1', tabs: [{ id: 'e1', kind: 'empty' }] })).toBe(true);
    expect(isPanelEmpty({ activeTabId: 'e2', tabs: [{ id: 'e2', content: { kind: 'empty' } }] })).toBe(true);
    expect(isPanelEmpty({ activeTabId: 's1', tabs: [{ id: 's1', kind: 'remote-stream' }] })).toBe(false);
  });

  it('binds a single tab to a panel immutably while preserving wire tabs[] shape', () => {
    const original = {
      id: 'p1',
      size: 1,
      activeTabId: 'old',
      tabs: [
        { id: 'old', kind: 'empty' },
        { id: 'extra', kind: 'tui' },
      ],
    };
    const next = bindPanelContent(original, { id: 'new', kind: 'remote-stream' });
    expect(next).toEqual({
      id: 'p1',
      size: 1,
      activeTabId: 'new',
      tabs: [{ id: 'new', kind: 'remote-stream' }],
    });
    expect(original.tabs).toHaveLength(2);
    expect(original.activeTabId).toBe('old');
  });
});
