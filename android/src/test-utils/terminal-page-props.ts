import { vi } from 'vitest';
import type { TerminalPageProps } from '../pages/terminal-page-types';

// Shared page props for TerminalPage tests: fresh callbacks per render, with
// scenario-specific props layered on top.
export function createTerminalPageProps(
  overrides: Partial<TerminalPageProps> = {},
): TerminalPageProps {
  return {
    sessions: [],
    activeSession: null,
    onSwitchSession: vi.fn(),
    onMoveSession: vi.fn(),
    onRenameSession: vi.fn(),
    onCloseSession: vi.fn(),
    onOpenConnections: vi.fn(),
    onOpenQuickTabPicker: vi.fn(),
    onResize: vi.fn(),
    onTerminalInput: vi.fn(),
    onTerminalViewportChange: vi.fn(),
    quickActions: [],
    shortcutActions: [],
    sessionDraft: '',
    ...overrides,
  };
}
