// @policy-table
import {
  asyncChip,
  bindAsyncTypedChips,
  errorOutcome,
  okOutcome,
  type AsyncCompositeChip,
} from '@zterm/runtime-contracts';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm-dist';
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

interface GatewayAdmissionDecision {
  readonly kind: string;
  readonly admitted: boolean;
  readonly advanceGeneration: boolean;
  readonly commandId: string;
  readonly generation: number;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

function admitAndAdvanceGeneration(
  ctx: DesktopGatewayChipContext,
  rawWire: unknown,
): ValidatedGatewayStage {
  const wireValid = isDesktopCommandWire(rawWire);
  const wire = (wireValid && rawWire) || null;
  const currentGeneration = ctx.state.getGeneration();
  const executor = (wire && ctx.executors.get(wire.commandType)) || undefined;
  const decision = evalV3ChipCold<Record<string, unknown>, GatewayAdmissionDecision>(
    'desktop_gateway_policy_eval',
    {
      op: 'command-admission',
      wireValid,
      commandType: (wire && wire.commandType) || '',
      commandId: (wire && wire.commandId) || '',
      generation: (wire && wire.generation) || 0,
      generationIsSafeInt: Boolean(wire && Number.isSafeInteger(wire.generation)),
      currentGeneration,
      hasExecutor: Boolean(executor),
    },
  );
  const advance = decision.advanceGeneration && ctx.state.setGeneration(decision.generation);
  void advance;
  const admittedStage = decision.admitted && wire && executor && { wire, executor };
  return admittedStage || {
    shortCircuit: {
      commandId: decision.commandId,
      generation: decision.generation,
      outcome: errorOutcome(decision.errorCode || 'INVALID_COMMAND', decision.errorMessage || 'invalid command'),
    },
  };
}

async function runActiveWire(
  active: Extract<ValidatedGatewayStage, { wire: DesktopCommandWire }>,
): Promise<DesktopCommandResultWire> {
  const { commandId, params, generation } = active.wire;
  try {
    const value = await active.executor(params);
    return { commandId, generation, outcome: okOutcome(value as DesktopCommandResult) };
  } catch (error) {
    const isGatewayError = error instanceof DesktopGatewayError;
    const codeOut = evalV3ChipCold<Record<string, unknown>, { code: string }>(
      'desktop_gateway_policy_eval',
      {
        op: 'gateway-error-code',
        isGatewayError,
        gatewayCode: (isGatewayError && error.code) || null,
      },
    );
    const message = (error instanceof Error && error.message) || String(error);
    return { commandId, generation, outcome: errorOutcome(codeOut.code, message) };
  }
}

async function invokeRegisteredExecutor(stage: ValidatedGatewayStage): Promise<DesktopCommandResultWire> {
  const hasShortCircuit = 'shortCircuit' in stage;
  return (hasShortCircuit && stage.shortCircuit) || runActiveWire(stage as Extract<ValidatedGatewayStage, { wire: DesktopCommandWire }>);
}

function stepInvokeExecutor(
  _ctx: DesktopGatewayChipContext,
  stage: ValidatedGatewayStage,
): Promise<DesktopCommandResultWire> {
  return invokeRegisteredExecutor(stage);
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
    asyncChip('invoke_registered_executor', 'admitted', 'result_wire', 'External', stepInvokeExecutor),
  ],
);
