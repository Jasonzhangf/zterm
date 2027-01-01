// @policy-table
/**
 * Phase 3: typed platform command/event contracts for desktop Electron hosts.
 * Platform-neutral: no React, Electron, Cordis imports.
 * Consumed by Mac/Windows preload bridges and renderer-side gateway adapters.
 */
import type { ControlOutcome, RuntimeEvent } from '@zterm/runtime-contracts';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm-dist';

// ── Platform command types ────────────────────────────────────────────────

/** Discovers available local tmux sessions. */
export interface DesktopListSessionsCommand {
  commandType: 'desktop.listSessions';
}

/** Opens a local tmux session. */
export interface DesktopTmuxConnectCommand {
  commandType: 'desktop.tmuxConnect';
  params: { clientId: string; sessionName: string; cols: number; rows: number };
}

/** Closes an active local tmux session. */
export interface DesktopTmuxDisconnectCommand {
  commandType: 'desktop.tmuxDisconnect';
  params: { clientId: string };
}

/** Resizes an active local tmux session. */
export interface DesktopTmuxResizeCommand {
  commandType: 'desktop.tmuxResize';
  params: { clientId: string; cols: number; rows: number };
}

/** Lists a local directory. */
export interface DesktopListDirCommand {
  commandType: 'desktop.listDir';
  params: { dirPath: string };
}

/** Creates a new window. */
export interface DesktopCreateWindowCommand {
  commandType: 'desktop.createWindow';
}

/** Reads a local file. */
export interface DesktopReadFileCommand {
  commandType: 'desktop.readFile';
  params: { filePath: string };
}

/** Prompts the native OS dialog to select a local directory. */
export interface DesktopSelectDirectoryCommand {
  commandType: 'desktop.selectDirectory';
}

/** Injects streaming voice draft / final text into a local tmux target (never presses Enter). */
export interface DesktopInjectVoiceInputCommand {
  commandType: 'desktop.injectVoiceInput';
  params: {
    sessionName: string;
    text: string;
    phase?: 'draft' | 'final';
    final?: boolean;
    sessionId?: string;
    targetPaneId?: string;
  };
}

export type DesktopPlatformCommand =
  | DesktopListSessionsCommand
  | DesktopTmuxConnectCommand
  | DesktopTmuxDisconnectCommand
  | DesktopTmuxResizeCommand
  | DesktopListDirCommand
  | DesktopCreateWindowCommand
  | DesktopReadFileCommand
  | DesktopSelectDirectoryCommand
  | DesktopInjectVoiceInputCommand;

// ── Response payloads ────────────────────────────────────────────────────────

export interface TmuxSessionListPayload { sessions: string[] }
export interface TmuxConnectPayload { clientId: string }
export interface TmuxDisconnectPayload { clientId: string }
export interface TmuxResizePayload { clientId: string }
export interface ListDirEntry {
  name: string; type: 'file' | 'directory';
  size: number; modified: number; modifiedMs: number; path: string;
}
export interface ListDirPayload { path: string; entries: ListDirEntry[] }
export interface CreateWindowPayload { windowId: string }
export interface ReadFilePayload { dataBase64: string; size: number }
export interface SelectDirectoryPayload { canceled: boolean; path?: string }
export interface InjectVoiceInputPayload {
  ok: boolean;
  sessionName: string;
  phase: 'draft' | 'final';
  final: boolean;
  sessionId?: string;
  textLength: number;
  injectedAtMs: number;
}

export type DesktopCommandResult =
  | TmuxSessionListPayload
  | TmuxConnectPayload
  | TmuxDisconnectPayload
  | TmuxResizePayload
  | ListDirPayload
  | CreateWindowPayload
  | ReadFilePayload
  | SelectDirectoryPayload
  | InjectVoiceInputPayload;

// ── Typed IPC channel names ─────────────────────────────────────────────────

export const DESKTOP_COMMAND_CHANNEL = 'zterm:desktop:command' as const;
export const DESKTOP_SUBSCRIBE_CHANNEL = 'zterm:desktop:event' as const;
export const DESKTOP_GATEWAY_COMMAND_CHANNEL = DESKTOP_COMMAND_CHANNEL;
export const DESKTOP_GATEWAY_EVENT_CHANNEL = DESKTOP_SUBSCRIBE_CHANNEL;

// ── Wire format ─────────────────────────────────────────────────────────────

export interface DesktopCommandWire {
  readonly commandType: string;
  readonly commandId: string;
  readonly correlationId: string;
  readonly params?: unknown;
  readonly generation: number;
}

export interface DesktopCommandResultWire {
  readonly commandId: string;
  readonly generation: number;
  readonly outcome: ControlOutcome<DesktopCommandResult>;
}

interface DesktopEventListener {
  (event: RuntimeEvent): void;
}

interface DesktopUnsubscribeFn {
  (): void;
}

export interface DesktopGatewayPreloadApi {
  execute<R>(
    commandType: string,
    commandId: string,
    correlationId: string,
    params?: unknown,
  ): Promise<DesktopCommandResultWire>;
  subscribe(listener: DesktopEventListener): DesktopUnsubscribeFn;
}

interface DesktopIpcListener {
  (event: unknown, payload: RuntimeEvent): void;
}

export interface DesktopGatewayInvoke {
  (channel: string, wire: DesktopCommandWire): Promise<DesktopCommandResultWire>;
}
export interface DesktopGatewayOn {
  (channel: string, listener: DesktopIpcListener): void;
}
export interface DesktopGatewayOff {
  (channel: string, listener: DesktopIpcListener): void;
}

export function createDesktopGatewayPreloadApi(
  invoke: DesktopGatewayInvoke,
  on: DesktopGatewayOn,
  off: DesktopGatewayOff,
): DesktopGatewayPreloadApi {
  let generation = 0;
  function execute(
    commandType: string,
    commandId: string,
    correlationId: string,
    params?: unknown,
  ) {
    generation += 1;
    return invoke(DESKTOP_COMMAND_CHANNEL, {
      commandType,
      commandId,
      correlationId,
      params,
      generation,
    });
  }
  function subscribe(listener: DesktopEventListener): DesktopUnsubscribeFn {
    function handler(_event: unknown, payload: RuntimeEvent) {
      listener(payload);
    }
    on(DESKTOP_SUBSCRIBE_CHANNEL, handler);
    function unsubscribe() {
      off(DESKTOP_SUBSCRIBE_CHANNEL, handler);
    }
    return unsubscribe;
  }
  return { execute, subscribe };
}

/**
 * Positive gate: valid command round-trips with typed result.
 * Negative gate: invalid payload gets explicit error, no silent fallback.
 * Stale gate: response with old generation is rejected, does not update state.
 */
export function isDesktopCommandWire(cmd: unknown): cmd is DesktopCommandWire {
  const hasObject = typeof cmd === 'object' && cmd !== null;
  const candidate = (hasObject && (cmd as Record<string, unknown>)) || null;
  const out = evalV3ChipCold<Record<string, unknown>, { valid: boolean }>(
    'desktop_gateway_policy_eval',
    {
      op: 'command-wire-valid',
      hasObject,
      commandType: (candidate && typeof candidate.commandType === 'string' && candidate.commandType) || null,
      commandId: (candidate && typeof candidate.commandId === 'string' && candidate.commandId) || null,
      correlationId: (candidate && typeof candidate.correlationId === 'string' && candidate.correlationId) || null,
      generationIsNumber: Boolean(candidate && typeof candidate.generation === 'number'),
    },
  );
  return out.valid;
}

export function isDesktopResultWire(res: unknown): res is DesktopCommandResultWire {
  const hasObject = typeof res === 'object' && res !== null;
  const candidate = (hasObject && (res as Record<string, unknown>)) || null;
  const outcome = candidate && candidate.outcome;
  const hasOutcomeObject = typeof outcome === 'object' && outcome !== null;
  const out = evalV3ChipCold<Record<string, unknown>, { valid: boolean }>(
    'desktop_gateway_policy_eval',
    {
      op: 'result-wire-valid',
      hasObject,
      hasStringCommandId: Boolean(candidate && typeof candidate.commandId === 'string'),
      generationIsSafeNonnegInt: Boolean(
        candidate
        && Number.isSafeInteger(candidate.generation)
        && (candidate.generation as number) >= 0,
      ),
      hasOutcomeObject,
      hasBoolOk: Boolean(hasOutcomeObject && typeof (outcome as Record<string, unknown>).ok === 'boolean'),
    },
  );
  return out.valid;
}
