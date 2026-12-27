// @policy-table
import {
  asyncChip,
  bindAsyncTypedChips,
  errorOutcome,
  okOutcome,
  type AsyncCompositeChip,
} from '@zterm/runtime-contracts';
import { DesktopGatewayError } from '../desktop-gateway-errors.js';
import {
  isDesktopCommandWire,
  type DesktopCommandResult,
  type DesktopCommandResultWire,
  type DesktopCommandWire,
} from '../desktop-platform-contracts.js';
import type {
  DesktopCommandExecutor,
  DesktopCommandHandlerState,
} from '../desktop-gateway-handler.js';

export interface DesktopGatewayChipContext {
  readonly state: DesktopCommandHandlerState;
  readonly executors: ReadonlyMap<string, DesktopCommandExecutor>;
}

type ValidatedGatewayStage =
  | { readonly shortCircuit: DesktopCommandResultWire }
  | {
      readonly wire: DesktopCommandWire;
      readonly executor: DesktopCommandExecutor;
    };

function admitAndAdvanceGeneration(
  ctx: DesktopGatewayChipContext,
  rawWire: unknown,
): ValidatedGatewayStage {
  const shortCircuit = (
    commandId: string,
    generation: number,
    code: string,
    message: string,
  ): ValidatedGatewayStage => ({
    shortCircuit: { commandId, generation, outcome: errorOutcome(code, message) },
  });
  const wire = isDesktopCommandWire(rawWire) ? rawWire : null;
  const currentGeneration = ctx.state.getGeneration();
  const executor = wire ? ctx.executors.get(wire.commandType) : undefined;
  const admitValid = (): ValidatedGatewayStage => {
    ctx.state.setGeneration(wire!.generation);
    return executor
      ? { wire: wire!, executor }
      : shortCircuit(wire!.commandId, wire!.generation, 'UNKNOWN_COMMAND', 'unknown command: ' + wire!.commandType);
  };
  return !wire
    ? shortCircuit('', 0, 'INVALID_COMMAND', 'commandType, commandId, correlationId, and generation are required')
    : !Number.isSafeInteger(wire.generation) || wire.generation < 1
      ? shortCircuit(wire.commandId, wire.generation, 'INVALID_GENERATION', 'generation must be a positive integer')
      : wire.generation < currentGeneration
        ? shortCircuit(
            wire.commandId,
            wire.generation,
            'STALE_GENERATION',
            'stale generation ' + String(wire.generation) + ' < current ' + String(currentGeneration),
          )
        : admitValid();
}

async function invokeRegisteredExecutor(stage: ValidatedGatewayStage): Promise<DesktopCommandResultWire> {
  const runWire = async (active: Extract<ValidatedGatewayStage, { wire: DesktopCommandWire }>): Promise<DesktopCommandResultWire> => {
    const { commandId, params, generation } = active.wire;
    try {
      const value = await active.executor(params);
      return { commandId, generation, outcome: okOutcome(value as DesktopCommandResult) };
    } catch (error) {
      return {
        commandId,
        generation,
        outcome: errorOutcome(
          error instanceof DesktopGatewayError ? error.code : 'EXECUTION_ERROR',
          error instanceof Error ? error.message : String(error),
        ),
      };
    }
  };
  return 'shortCircuit' in stage ? stage.shortCircuit : runWire(stage);
}

export const DESKTOP_COMMAND_PIPELINE: AsyncCompositeChip<
  DesktopGatewayChipContext,
  unknown,
  DesktopCommandResultWire
> = bindAsyncTypedChips(
  'desktop_gateway.command_execute',
  'raw_wire',
  'result_wire',
  [
    asyncChip('admit_and_advance_generation', 'raw_wire', 'admitted', 'Write', admitAndAdvanceGeneration),
    asyncChip('invoke_registered_executor', 'admitted', 'result_wire', 'External', (_ctx, stage: ValidatedGatewayStage) => invokeRegisteredExecutor(stage)),
  ],
);
