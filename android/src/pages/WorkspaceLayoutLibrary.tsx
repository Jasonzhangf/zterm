import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AndroidWorkspaceState } from '../lib/types';
import { listWorkspaceLayouts, loadWorkspaceLayout, saveWorkspaceLayout } from '../lib/workspace-persistence';
import './WorkspaceLayoutLibrary.css';

type Props = { layout: AndroidWorkspaceState; onLoad: (layout: AndroidWorkspaceState) => void; draftOnly?: boolean };
type Confirmation = { action: 'save' | 'load'; name: string };

export function WorkspaceLayoutLibrary({ layout, onLoad, draftOnly = false }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [names, setNames] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [pending, setPending] = useState<Confirmation | null>(null);

  function run(action: () => void) {
    setError('');
    setSaved('');
    try {
      action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  function save(key: string) {
    saveWorkspaceLayout(key, layout);
    setNames(listWorkspaceLayouts());
    setName('');
    setPending(null);
    setSaved(key);
  }

  function confirm(request: Confirmation) {
    if (request.action === 'save') return save(request.name);
    const next = loadWorkspaceLayout(request.name);
    if (!next) throw new Error('找不到这个布局，请重新打开布局库');
    onLoad(next);
    dialog.current?.close();
  }

  return <>
    <button type="button" aria-haspopup="dialog" onClick={event => {
      event.stopPropagation();
      setPending(null);
      setName('');
      setNames([]);
      dialog.current?.showModal();
      dialog.current?.setAttribute('data-workspace-library-open', '');
      run(() => setNames(listWorkspaceLayouts()));
    }}>布局库</button>
    {createPortal(<dialog ref={dialog} className="workspace-library" aria-label="布局库"
      onClose={event => event.currentTarget.removeAttribute('data-workspace-library-open')}
      onClick={event => {
        // The enclosing workspace menu owns dismissal after a successful load.
        if (event.currentTarget.open) event.stopPropagation();
      }}
      onKeyDown={event => event.stopPropagation()}>
      <div className="workspace-library-body">
        <header><strong>布局库</strong>
          <button type="button" aria-label="关闭布局库" onClick={event => {
            event.stopPropagation();
            dialog.current?.close();
          }}>×</button>
        </header>
        {pending ? <>
          <p>{pending.action === 'save'
            ? `已存在“${pending.name}”。要用当前布局覆盖它吗？`
            : draftOnly ? `加载“${pending.name}”将替换当前草稿。点击应用后才会生效。`
              : `加载“${pending.name}”将替换当前标签的布局，其他标签保持不变。`}</p>
          <footer>
            <button type="button" onClick={() => run(() => setPending(null))}>取消</button>
            <button type="button" className="workspace-library-primary" onClick={() => run(() => confirm(pending))}>
              {pending.action === 'save' ? '确认覆盖' : '确认加载'}
            </button>
          </footer>
        </> : <>
          <form onSubmit={event => {
            event.preventDefault();
            run(() => {
              const key = name.trim();
              if (listWorkspaceLayouts().includes(key)) setPending({ action: 'save', name: key });
              else save(key);
            });
          }}>
            <input aria-label="布局名称" placeholder="当前布局名称" autoComplete="off"
              value={name} onChange={event => setName(event.currentTarget.value)} />
            <button className="workspace-library-primary" type="submit" disabled={!name.trim()}>保存</button>
          </form>
          {saved && <p role="status">已保存“{saved}”</p>}
          {names.length > 0 ? <ul>{names.map(key => (
            <li key={key}>
              <span>{key}</span>
              <button type="button" aria-label={`加载${key}`} onClick={() => run(() => setPending({ action: 'load', name: key }))}>
                加载
              </button>
            </li>
          ))}</ul> : !error && <p>尚未保存布局。保存后可在任意标签中加载。</p>}
        </>}
        {error && <p role="alert">{error}</p>}
      </div>
    </dialog>, document.body)}
  </>;
}
