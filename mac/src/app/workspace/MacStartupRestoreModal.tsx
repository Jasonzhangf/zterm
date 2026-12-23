// @policy-table
import { useEffect, useState } from 'react';
import type { MacRestorableItem } from './layout-profile-operator';

interface MacStartupRestoreModalProps {
  items: MacRestorableItem[];
  onConfirm: (selectedTabIds: Set<string>, rememberAsDefault: boolean) => void;
  onLayoutOnly: () => void;
}

export function MacStartupRestoreModal({
  items,
  onConfirm,
  onLayoutOnly,
}: MacStartupRestoreModalProps) {
const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(items.filter((i) => i.defaultChecked).map((i) => i.tabId)),
  );
const [remember, setRemember] = useState(true);
useEffect(() => {
    setSelectedIds(new Set(items.filter((i) => i.defaultChecked).map((i) => i.tabId)));
  }, [items]);
return (items.length === 0) ? (() => { return null; })() : (() => {
const toggle = (tabId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      ((next.has(tabId)) ? (() => { next.delete(tabId); })() : (() => { next.add(tabId); })());
      return next;
    });
  };
return (
    <div
      data-testid="mac-startup-restore-modal"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1500,
        background: 'rgba(2, 6, 23, 0.72)',
        display: 'grid',
        placeItems: 'center',
      }}
    >
      <div
        style={{
          width: 440,
          maxWidth: '92vw',
          maxHeight: '80vh',
          overflowY: 'auto',
          background: '#0f172a',
          border: '1px solid rgba(148, 163, 184, 0.28)',
          borderRadius: 14,
          padding: 18,
          color: '#f8fafc',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          boxShadow: '0 24px 60px rgba(0,0,0,0.7)',
        }}
      >
        <div style={{ fontSize: 15, fontWeight: 600 }}>恢复上次布局的连接</div>
        <div style={{ fontSize: 12, color: '#94a3b8' }}>
          布局已恢复。请勾选需要立刻建立的连接或串流，未勾选的面板会保持暂停，稍后点击即可恢复。
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {items.map((item) => {
            const checked = selectedIds.has(item.tabId);
            return (
              <label
                key={item.tabId}
                data-testid={`mac-restore-item-${item.tabId}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 8,
                  cursor: 'pointer',
                  background: checked ? 'rgba(59,130,246,0.16)' : 'rgba(255,255,255,0.04)',
                  border: checked ? '1px solid rgba(59,130,246,0.45)' : '1px solid rgba(255,255,255,0.08)',
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(item.tabId)}
                />
                <span
                  style={{
                    fontSize: 11,
                    padding: '2px 6px',
                    borderRadius: 999,
                    background: item.kind === 'remote-stream' ? 'rgba(168,85,247,0.22)' : 'rgba(34,197,94,0.18)',
                    color: item.kind === 'remote-stream' ? '#d8b4fe' : '#86efac',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {item.kind === 'remote-stream' ? '桌面串流' : 'TUI'}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.title}
                  </div>
                  <div style={{ fontSize: 11, color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.appTabTitle} · {item.hostLabel}
                  </div>
                </div>
              </label>
            );
          })}
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: '#cbd5e1' }}>
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          <span>自动保存本次筛选作为下次启动默认</span>
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-restore-layout-only-btn"
            onClick={onLayoutOnly}
          >
            仅恢复布局
          </button>
          <button
            type="button"
            className="mac-primary-button"
            data-testid="mac-restore-confirm-btn"
            onClick={() => onConfirm(selectedIds, remember)}
          >
            恢复已选 ({selectedIds.size})
          </button>
        </div>
      </div>
    </div>
  );
})();
}
