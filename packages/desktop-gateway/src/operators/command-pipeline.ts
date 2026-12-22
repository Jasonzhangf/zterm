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

export const DESKTOP_COMMAND_PIPELINE: AsyncCompositeChip<
  DesktopGatewayChipContext,
  unknown,
  DesktopCommandResultWire
> = bindAsyncTypedChips(
  'desktop_gateway.command_execute',
  'raw_wire',
  'result_wire',
  [
    asyncChip('admit_and_advance_generation', 'raw_wire', 'admitted', 'Write', (ctx, rawWire: unknown): ValidatedGatewayStage => {
return (!isDesktopCommandWire(rawWire)) ? (() => {
        return {
          shortCircuit: {
            commandId: '',
            generation: 0,
            outcome: errorOutcome(
              'INVALID_COMMAND',
              'commandType, commandId, correlationId, and generation are required',
            ),
          },
        };
      })() : (() => {
const { commandType, commandId, generation } = rawWire;
return (!Number.isSafeInteger(generation) || generation < 1) ? (() => {
        return {
          shortCircuit: {
            commandId,
            generation,
            outcome: errorOutcome('INVALID_GENERATION', 'generation must be a positive integer'),
          },
        };
      })() : (() => {
const currentGeneration = ctx.state.getGeneration();
return (generation < currentGeneration) ? (() => {
        return {
          shortCircuit: {
            commandId,
            generation,
            outcome: errorOutcome(
              'STALE_GENERATION',
              `stale generation ${generation} < current ${currentGeneration}`,
            ),
          },
        };
      })() : (() => {
ctx.state.setGeneration(generation);
const executor = ctx.executors.get(commandType);
return (!executor) ? (() => {
        return {
          shortCircuit: {
            commandId,
            generation,
            outcome: errorOutcome('UNKNOWN_COMMAND', `unknown command: ${commandType}`),
          },
        };
      })() : (() => {
return { wire: rawWire, executor };
})();
})();
})();
})();
}),
    asyncChip('invoke_registered_executor', 'admitted', 'result_wire', 'External', async (_ctx, stage: ValidatedGatewayStage): Promise<DesktopCommandResultWire> => {
return ('shortCircuit' in stage) ? (() => {
        return stage.shortCircuit;
      })() : (async () => {
const { commandId, params, generation } = stage.wire;
try {
        const value = await stage.executor(params);
        return {
          commandId,
          generation,
          outcome: okOutcome(value as DesktopCommandResult),
        };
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
})();
}),
  ],
);
