import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './workspace.css';

export interface WorkspaceTabItem { id: string; title: string; active: boolean }
export function WorkspaceTabStrip({
  tabs,
  onSelect,
  onAdd,
  onClose,
  onSplit,
  actions,
  onOpenMore,
  moreOpen = false,
  networkHudOpen = false,
  onToggleNetworkHud,
}: {
  tabs: WorkspaceTabItem[];
  onSelect: (id: string) => void;
  onAdd: () => void;
  onClose?: (id: string) => void;
  onSplit?: (direction: 'right' | 'down') => void;
  actions?: React.ReactNode;
  onOpenMore?: () => void;
  moreOpen?: boolean;
  networkHudOpen?: boolean;
  onToggleNetworkHud?: () => void;
}) {
  const [open, setOpen] = useState<'split' | 'menu' | null>(null);
  const active = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLElement>(null);
  const current = tabs.find(tab => tab.active);
  useEffect(() => { active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [current?.id, current?.title]);
  useEffect(() => {
    if (!open) return;
    const dismiss = () => setOpen(null);
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', key);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);
  const bounds = open && strip.current?.getBoundingClientRect();
  return <nav ref={strip} aria-label="工作区标签" className="workspace-strip">
    <div className="workspace-tabs">{tabs.map(tab => (
      onClose ? (
        <span key={tab.id} className="workspace-tab-item" data-active={tab.active ? 'true' : 'false'}>
          <button
            ref={tab.active ? active : null}
            type="button"
            className="workspace-tab-select"
            title={tab.title}
            aria-current={tab.active ? 'page' : undefined}
            onClick={() => onSelect(tab.id)}
          >
            {tab.title}
          </button>
          <button
            type="button"
            className="workspace-tab-close"
            data-testid={`workspace-tab-close-${tab.id}`}
            aria-label={`关闭标签 ${tab.title}`}
            title={`关闭标签 ${tab.title}`}
            onClick={(event) => {
              event.stopPropagation();
              onClose(tab.id);
            }}
          >
            ×
          </button>
        </span>
      ) : (
        <button ref={tab.active ? active : null} key={tab.id} type="button"
          title={tab.title} aria-current={tab.active ? 'page' : undefined} onClick={() => onSelect(tab.id)}>{tab.title}</button>
      )
    ))}</div>
    <div className="workspace-stream-status" />
    <div className="workspace-tab-actions">
      <button type="button" aria-label="新建工作区" onClick={onAdd}>＋</button>
      {onSplit && <button type="button" aria-label="分屏" aria-expanded={open === 'split'} onClick={() => setOpen('split')}>
        <svg width="19" height="16" viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="1" y="1" width="18" height="14" rx="3"/><path d="M1 8h18"/>
        </svg><span className="workspace-split-label">分屏</span>
      </button>}
      {onToggleNetworkHud && (
        <button
          type="button"
          data-testid="workspace-network-hud-toggle"
          aria-label={networkHudOpen ? '隐藏网络状态浮窗' : '显示网络状态浮窗'}
          aria-pressed={Boolean(networkHudOpen)}
          title={networkHudOpen ? '隐藏网络状态浮窗' : '显示网络状态浮窗'}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 3,
            padding: '0 8px',
            fontSize: 12,
            ...(networkHudOpen ? {
              background: 'var(--zterm-settings-accent)',
              color: 'var(--zterm-settings-accent-text)',
              borderColor: 'transparent',
            } : {}),
          }}
          onClick={onToggleNetworkHud}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1.5 9.5h2.5l1.6-4.5 2.4 7 2.1-5 1.4 2.5H14.5"/>
          </svg>
          <span>网络</span>
        </button>
      )}
      {(actions || onOpenMore) && (
        <button
          type="button"
          aria-label="工作区菜单"
          aria-expanded={onOpenMore ? Boolean(moreOpen) : open === 'menu'}
          onClick={() => {
            if (onOpenMore) {
              setOpen(null);
              onOpenMore();
              return;
            }
            setOpen('menu');
          }}
        >
          •••
        </button>
      )}
    </div>
    {open && bounds && createPortal(<div className="workspace-backdrop"
      onPointerDown={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) setOpen(null); }}>
      <section role="dialog" aria-label={open === 'split' ? '选择分屏方向' : '工作区菜单'}
        className={open === 'split' ? 'workspace-menu workspace-popover workspace-split-options' : 'workspace-menu workspace-popover'}
        style={{ right: Math.max(6, Math.min(innerWidth - bounds.right, innerWidth - (open === 'split' ? 162 : 250))),
          top: Math.min(bounds.bottom + 4, innerHeight / 2) }}
        onClick={event => { if ((event.target as Element).closest('button')) setOpen(null); }}>
        {open === 'split' ? <>
          <button type="button" onClick={() => onSplit?.('down')}>上下分屏</button>
          <button type="button" onClick={() => onSplit?.('right')}>左右分屏</button>
        </> : <>
          {tabs.map(tab => <button type="button" key={tab.id} onClick={() => onSelect(tab.id)} aria-current={tab.active ? 'page' : undefined}>{tab.title}</button>)}
          {actions}
        </>}
        <button type="button" onClick={() => setOpen(null)}>取消</button>
      </section>
    </div>, document.body)}
  </nav>;
}
