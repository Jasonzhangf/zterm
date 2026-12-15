import { useEffect, useState } from 'react';
import { decideRow } from '@zterm/shared';
import type { AndroidWorkspaceState } from '../lib/types';
import { listWorkspaceLayouts, loadWorkspaceLayout, saveWorkspaceLayout } from '../lib/workspace-persistence';
import './WorkspaceLayoutLibrary.css';

type Props = { layout: AndroidWorkspaceState; onLoad: (layout: AndroidWorkspaceState) => void; disabled?: boolean };

// @table:decisions object=WorkspaceLayoutSave module=workspace_layout_editor
const SAVE_ROWS = [
  { exists: false, action: 'save' },
  { exists: true, action: 'confirm' },
] as const;

export function WorkspaceLayoutLibrary({ layout, onLoad, disabled = false }: Props) {
  const [names, setNames] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [pending, setPending] = useState<string | null>(null);

  function run(action: () => void) {
    setError('');
    setSaved('');
    try {
      action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  useEffect(() => { run(() => setNames(listWorkspaceLayouts())); }, []);
  useEffect(() => { setPending(null); }, [layout]);

  function save(key: string) {
    saveWorkspaceLayout(key, layout);
    setNames(listWorkspaceLayouts());
    setName('');
    setPending(null);
    setSaved(key);
  }

  function load(key: string) {
    const next = loadWorkspaceLayout(key);
    if (!next) {
      setNames(listWorkspaceLayouts());
      throw new Error('此布局已不存在，请重新选择');
    }
    onLoad(next);
  }

  return <div className="workspace-library" role="group" aria-label="保存和加载布局">
    {pending ? <div className="workspace-library-confirm">
      <span>已存在“{pending}”。要用当前布局覆盖它吗？</span>
      <button type="button" disabled={disabled} onClick={() => run(() => setPending(null))}>取消覆盖</button>
      <button type="button" disabled={disabled} onClick={() => run(() => save(pending))}>确认覆盖</button>
    </div> : <>
      <form onSubmit={event => {
        event.preventDefault();
        if (disabled) return;
        run(() => {
          const key = name.trim();
          const exists = listWorkspaceLayouts().includes(key);
          const plan = decideRow(SAVE_ROWS, row => row.exists === exists);
          if (plan.action === 'confirm') setPending(key);
          else save(key);
        });
      }}>
        <input aria-label="布局名称" placeholder="布局名称" autoComplete="off" disabled={disabled}
          value={name} onChange={event => { setName(event.currentTarget.value); setSaved(''); }} />
        <button type="submit" disabled={disabled || !name.trim()}>保存布局</button>
      </form>
      {names.length > 0 && <div className="workspace-library-presets">
        <span>一键应用</span>
        <div role="group" aria-label="已保存的布局">
          {names.map(key => <button key={key} type="button" title={key} disabled={disabled}
            onClick={() => run(() => load(key))}>{key}</button>)}
        </div>
      </div>}
    </>}
    {saved && <span role="status">已保存“{saved}”</span>}
    {error && <span role="alert">{error}</span>}
  </div>;
}
