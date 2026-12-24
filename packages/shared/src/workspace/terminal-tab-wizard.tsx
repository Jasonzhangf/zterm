// @policy-table
/// <reference path="./workspace-core-wasm.d.ts" />

import { stepWorkspaceNewTab } from 'virtual:zterm-workspace-core';

const Step = { Type: 0, Host: 1, Opened: 2, Cancelled: 3, StreamHost: 4 } as const;
const Action = { Terminal: 0, HostCommitted: 1, Back: 2, Cancel: 3, Stream: 4 } as const;
export { Step as TerminalTabWizardStep, Action as TerminalTabWizardAction, stepWorkspaceNewTab };
