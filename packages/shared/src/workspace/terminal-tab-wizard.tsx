// @policy-table
/// <reference path="./workspace-core-wasm.d.ts" />

import { useRef, useState } from 'react';
import { stepWorkspaceNewTab } from 'virtual:zterm-workspace-core';
import './terminal-tab-wizard.css';

export interface SavedTerminalTabHost {
  id: string;
  name: string;
  sessionName: string;
}

export interface TerminalTabWizardEntry {
  hosts: readonly SavedTerminalTabHost[];
  openHost(hostId: string): boolean;
}

interface TerminalTabWizardProps extends TerminalTabWizardEntry {
  openStreamHost?(hostId: string): boolean;
  locale: 'en' | 'zh';
  buttonClassName: string;
  onClose(outcome: 'opened' | 'cancelled'): void;
}

const Step = { Type: 0, Host: 1, Opened: 2, Cancelled: 3, StreamHost: 4 } as const;
const Action = { Terminal: 0, HostCommitted: 1, Back: 2, Cancel: 3, Stream: 4 } as const;
type WizardStep = (typeof Step)[keyof typeof Step];
type WizardAction = (typeof Action)[keyof typeof Action];
export { Step as TerminalTabWizardStep, Action as TerminalTabWizardAction, stepWorkspaceNewTab };

const labels = {
  en: {
    title: 'New Tab', type: 'Choose a type', host: 'Choose a host', terminal: 'Terminal', stream: 'Remote Desktop Stream',
    back: 'Back', cancel: 'Cancel', empty: 'Save a host with a terminal session to continue.',
    openFailed: 'Could not open this tab. Try again or choose another saved host.',
  },
  zh: {
    title: '新建 Tab', type: '选择类型', host: '选择主机', terminal: '终端', stream: '远程桌面串流',
    back: '返回', cancel: '取消', empty: '请先保存一台已指定终端会话的主机。',
    openFailed: '无法打开此 Tab。请重试或选择其他已保存主机。',
  },
};

export function TerminalTabWizard({ hosts, locale, buttonClassName, openHost, openStreamHost, onClose }: TerminalTabWizardProps) {
  const copy = labels[locale];
  const [step, setStep] = useState<WizardStep>(Step.Type);
  const currentStep = useRef<WizardStep>(Step.Type);
  const [openError, setOpenError] = useState('');

  function dispatch(action: WizardAction) {
const next = stepWorkspaceNewTab(currentStep.current, action);
return (next === currentStep.current) ? (() => { return undefined; })() : (() => {
currentStep.current = next;
setStep(next);
return next;
})();
}

  function chooseHost(hostId: string) {
const open = currentStep.current === Step.Host ? openHost
      : currentStep.current === Step.StreamHost ? openStreamHost : undefined;
return (!open) ? (() => { return; })() : (() => {
let accepted: boolean;
try {
      accepted = open(hostId);
    } catch (error) {
      setOpenError(error instanceof Error ? `${copy.openFailed} ${error.message}` : copy.openFailed);
      return;
    }
return (!accepted) ? (() => {
      setOpenError(copy.openFailed);
      return;
    })() : (() => {
((dispatch(Action.HostCommitted) === Step.Opened) ? (() => { onClose('opened'); })() : undefined);
})();
})();
}

  function cancel() {
    ((dispatch(Action.Cancel) === Step.Cancelled) ? (() => { onClose('cancelled'); })() : undefined);
  }

  return (
    <section className="zterm-new-tab-wizard" aria-label={copy.title}>
      <h2>{copy.title}</h2>
      {step === Step.Type ? (
        <>
          <h3>{copy.type}</h3>
          <button autoFocus type="button" className={buttonClassName} onClick={() => dispatch(Action.Terminal)}>
            {copy.terminal}
          </button>
          {openStreamHost && (
            <button type="button" className={buttonClassName} onClick={() => dispatch(Action.Stream)}>
              {copy.stream}
            </button>
          )}
        </>
      ) : step === Step.Host || step === Step.StreamHost ? (
        <>
          <h3>{copy.host}</h3>
          {hosts.map((host, index) => (
            <button
              key={host.id}
              autoFocus={index === 0}
              type="button"
              className={buttonClassName}
              onClick={() => chooseHost(host.id)}
            >
              {host.name} · {host.sessionName}
            </button>
          ))}
          {hosts.length === 0 && <p>{copy.empty}</p>}
          {openError && <p role="status">{openError}</p>}
        </>
      ) : null}
      <div className="zterm-new-tab-actions">
        {(step === Step.Host || step === Step.StreamHost) && (
          <button type="button" className={buttonClassName} onClick={() => {
            setOpenError('');
            dispatch(Action.Back);
          }}>
            {copy.back}
          </button>
        )}
        <button type="button" className={buttonClassName} onClick={cancel}>{copy.cancel}</button>
      </div>
    </section>
  );
}
