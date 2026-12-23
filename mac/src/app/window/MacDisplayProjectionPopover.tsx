// @policy-table
import { useEffect, useState } from 'react';
import {
  MAC_DISPLAY_LAYOUT_OPTIONS,
  type MacDisplayPaneLayoutPreset,
  type MacLocalDisplayInfo,
} from './display-projection-operator';

interface MacDisplayProjectionPopoverProps {
  open: boolean;
  displays: readonly MacLocalDisplayInfo[];
  onClose: () => void;
  onRefresh: () => void;
  onProject: (targets: Array<{ displayId: number; layoutPreset?: MacDisplayPaneLayoutPreset }>) => void;
  onCreateWindowOnDisplay?: (displayId: number, layoutPreset?: MacDisplayPaneLayoutPreset) => void;
  onCloseProjectedDisplay: (displayId: number) => void;
}

export function MacDisplayProjectionPopover({
  open,
  displays,
  onClose,
  onRefresh,
  onProject,
  onCreateWindowOnDisplay,
  onCloseProjectedDisplay,
}: MacDisplayProjectionPopoverProps) {
const [selectedIds, setSelectedIds] = useState<number[]>(() => displays.map((d) => d.displayId));
const [layoutOverrides, setLayoutOverrides] = useState<Record<number, MacDisplayPaneLayoutPreset | undefined>>({});
useEffect(() => {
    setSelectedIds((prev) => {
      const valid = new Set(displays.map((d) => d.displayId));
      const kept = prev.filter((id) => valid.has(id));
      return kept.length > 0 ? kept : displays.map((d) => d.displayId);
    });
  }, [displays]);
return (!open) ? (() => { return null; })() : (() => {
const toggleDisplay = (displayId: number) => {
    setSelectedIds((prev) =>
      prev.includes(displayId) ? prev.filter((id) => id !== displayId) : [...prev, displayId],
    );
  };
const buildTargets = (ids: readonly number[]) =>
    ids.map((displayId) => {
      const display = displays.find((d) => d.displayId === displayId);
      return {
        displayId,
        layoutPreset: layoutOverrides[displayId] ?? display?.recommendedLayout ?? 'single',
      };
    });
return (
    <div
      data-testid="mac-display-projection-popover"
      role="dialog"
      aria-label="Mac 多屏独立投影"
      style={{
        position: 'fixed',
        top: 52,
        right: 16,
        zIndex: 80,
        width: 440,
        maxWidth: 'calc(100vw - 24px)',
        maxHeight: 'calc(100vh - 80px)',
        overflowY: 'auto',
        borderRadius: 12,
        border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.28))',
        background: 'var(--shell-panelSurface, #161b26)',
        color: 'var(--shell-panelText, #e2e8f0)',
        boxShadow: '0 18px 44px rgba(0, 0, 0, 0.38)',
        padding: 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>Mac 多屏独立投影</div>
          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>
            按每块屏幕分辨率创建独立窗口，各窗口内自由新建分屏与选源（输入/输出完全解耦）
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="mac-secondary-button"
            onClick={onRefresh}
            style={{ minHeight: 26, fontSize: 11 }}
          >
            刷新
          </button>
          <button
            type="button"
            className="mac-secondary-button"
            aria-label="关闭多屏面板"
            onClick={onClose}
            style={{ minHeight: 26, fontSize: 11 }}
          >
            关闭
          </button>
        </div>
      </div>

      {displays.length === 0 ? (
        <div style={{ fontSize: 12, color: 'var(--shell-panelMuted, #94a3b8)', padding: '12px 4px' }}>
          未检测到可用的本地显示器列表。
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {displays.map((disp) => {
            const checked = selectedIds.includes(disp.displayId);
            const effectivePreset = layoutOverrides[disp.displayId] ?? '';
            return (
              <div
                key={disp.displayId}
                data-testid={`mac-display-item-${disp.displayId}`}
                style={{
                  borderRadius: 9,
                  border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.22))',
                  padding: '8px 10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 12 }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDisplay(disp.displayId)}
                    />
                    <span>{disp.label}</span>
                    {disp.isPrimary ? (
                      <span style={{ fontSize: 10, opacity: 0.78 }}>[主屏]</span>
                    ) : null}
                    {disp.projectedWindowId ? (
                      <span style={{ fontSize: 10, color: '#34d399' }}>已投影</span>
                    ) : null}
                  </label>
                  <span style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                    {disp.workArea.width}×{disp.workArea.height} · 物理 {disp.physicalWidth}×{disp.physicalHeight}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <select
                    aria-label={`${disp.label} 窗格布局`}
                    value={effectivePreset}
                    onChange={(e) => {
                      const val = e.currentTarget.value as MacDisplayPaneLayoutPreset | '';
                      setLayoutOverrides((prev) => ({
                        ...prev,
                        [disp.displayId]: val || undefined,
                      }));
                    }}
                    style={{
                      flex: 1,
                      minHeight: 26,
                      fontSize: 11,
                      borderRadius: 6,
                      border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.25))',
                      background: 'var(--shell-panelSurface, #161b26)',
                      color: 'var(--shell-panelText, #e2e8f0)',
                      padding: '2px 6px',
                    }}
                  >
                    <option value="">
                      自动（推荐：{MAC_DISPLAY_LAYOUT_OPTIONS.find((o) => o.value === disp.recommendedLayout)?.label ?? '单窗格'}）
                    </option>
                    {MAC_DISPLAY_LAYOUT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {onCreateWindowOnDisplay ? (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid={`mac-display-new-window-${disp.displayId}`}
                        onClick={() => {
                          const preset = layoutOverrides[disp.displayId] ?? disp.recommendedLayout;
                          onCreateWindowOnDisplay(disp.displayId, preset);
                        }}
                        style={{ minHeight: 26, fontSize: 11 }}
                      >
                        + 新开窗口
                      </button>
                    ) : null}
                    {disp.projectedWindowId ? (
                      <>
                        <button
                          type="button"
                          className="mac-secondary-button"
                          onClick={() => onProject(buildTargets([disp.displayId]))}
                          style={{ minHeight: 26, fontSize: 11 }}
                        >
                          聚焦
                        </button>
                        <button
                          type="button"
                          className="mac-secondary-button"
                          onClick={() => onCloseProjectedDisplay(disp.displayId)}
                          style={{ minHeight: 26, fontSize: 11 }}
                        >
                          关闭
                        </button>
                      </>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-display-project-selected"
          disabled={selectedIds.length === 0}
          onClick={() => {
            onProject(buildTargets(selectedIds));
            onClose();
          }}
          style={{ minHeight: 28, fontSize: 12 }}
        >
          投影所选屏幕 ({selectedIds.length})
        </button>
        <button
          type="button"
          className="mac-primary-button"
          data-testid="mac-display-project-all"
          disabled={displays.length === 0}
          onClick={() => {
            onProject(buildTargets(displays.map((d) => d.displayId)));
            onClose();
          }}
          style={{ minHeight: 28, fontSize: 12 }}
        >
          一键投影全部 {displays.length} 屏
        </button>
      </div>
    </div>
  );
})();
}
