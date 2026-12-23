// @policy-table
import type { ControlOutcome } from '@zterm/runtime-contracts';
import type { DesktopCommandResultWire } from './desktop-platform-contracts.js';
import { DESKTOP_COMMAND_PIPELINE } from './operators/command-pipeline.js';

export type DesktopCommandExecutor = (params: unknown) => unknown | Promise<unknown>;

export interface DesktopCommandHandlerState {
  getGeneration(): number;
  setGeneration(generation: number): void;
}

/**
 * Shared control-plane boundary for Electron main processes.
 * Executes all incoming command wires through the compiled DESKTOP_COMMAND_PIPELINE CompositeChip.
 */
export class DesktopCommandHandler {
  private readonly executors = new Map<string, DesktopCommandExecutor>();

  constructor(private readonly state: DesktopCommandHandlerState) {}

  register(commandType: string, executor: DesktopCommandExecutor): void {
return (this.executors.has(commandType)) ? (() => {
      throw new Error(`duplicate desktop command: ${commandType}`);
    })() : (() => {
this.executors.set(commandType, executor);
})();
}

  async execute(wire: unknown): Promise<DesktopCommandResultWire> {
    return DESKTOP_COMMAND_PIPELINE.run(
      { state: this.state, executors: this.executors },
      wire,
    );
  }

  static inspectPipeline() {
    return DESKTOP_COMMAND_PIPELINE.inspect();
  }
}

export type DesktopCommandOutcome<R> = ControlOutcome<R>;
