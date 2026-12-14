import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import './workspace.css';

export interface WorkspaceTabItem { id: string; title: string; active: boolean }
export function WorkspaceTabStrip({ tabs, onSelect, onAdd, actions }: {
  tabs: WorkspaceTabItem[];
  onSelect: (id: string) => void;
  onAdd: () => void;
  actions?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const active = useRef<HTMLButtonElement>(null);
  const current = tabs.find(tab => tab.active);
  useEffect(() => { active.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [current?.id]);
  return <nav aria-label="工作区标签" className="workspace-strip">
    <div className="workspace-tabs">{tabs.map(tab => <button ref={tab.active ? active : null} key={tab.id} type="button"
      aria-current={tab.active ? 'page' : undefined} onClick={() => onSelect(tab.id)}>{tab.title}</button>)}</div>
    <button type="button" aria-label="新建工作区" onClick={onAdd}>＋</button>
    {actions && <button type="button" aria-label="工作区菜单" aria-expanded={open} onClick={() => setOpen(true)}>•••</button>}
    {open && createPortal(<div className="workspace-backdrop" onClick={() => setOpen(false)}>
      <section role="dialog" aria-label="工作区菜单" className="workspace-menu">
        {tabs.map(tab => <button type="button" key={tab.id} onClick={() => onSelect(tab.id)} aria-current={tab.active ? 'page' : undefined}>{tab.title}</button>)}
        {actions}
        <button type="button" onClick={() => setOpen(false)}>取消</button>
      </section>
    </div>, document.body)}
  </nav>;
}
