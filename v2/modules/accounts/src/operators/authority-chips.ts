import { decideRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";
import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from "../../../../../packages/runtime-contracts/dist/operators/chips.js";
import {
  ACCOUNTS_AUTHORITY_OUTCOME_ROWS,
  type AccountsAuthorityOutcomeFact,
} from "../config/tables.ts";

export interface AccountsAuthorityPolicy {
  readonly outcomeRows: typeof ACCOUNTS_AUTHORITY_OUTCOME_ROWS;
  readonly malformedErrorCode: string;
}

export const DEFAULT_ACCOUNTS_AUTHORITY_POLICY: AccountsAuthorityPolicy = Object.freeze({
  outcomeRows: ACCOUNTS_AUTHORITY_OUTCOME_ROWS,
  malformedErrorCode: "INVALID_REQUEST",
});

export interface AccountsAuthorityRequest {
  readonly accountId: string;
  readonly action: string;
  readonly observedOutcome?: "confirmed" | "rejected" | "failure" | "unknown";
}

interface ValidatedAccountsStage {
  readonly wellFormed: boolean;
  readonly accountId: string;
  readonly action: string;
  readonly observedOutcome: "confirmed" | "rejected" | "failure" | "unknown";
}

interface ClassifiedAccountsStage {
  readonly fact: AccountsAuthorityOutcomeFact;
  readonly authorityExecuted: boolean;
  readonly accountId: string;
  readonly action: string;
}

export interface AccountsAuthorityProjection {
  readonly status: string;
  readonly operator: string;
  readonly escalation: string;
  readonly authorityExecuted: boolean;
  readonly errorCode: string | null;
}

export const ACCOUNTS_AUTHORITY_CHIP: CompositeChip<
  AccountsAuthorityPolicy,
  AccountsAuthorityRequest,
  AccountsAuthorityProjection
> = bindTypedChips(
  "v2.accounts.authority_circuit",
  "arc.request",
  "arc.accounts_result",
  [
    chip(
      "accounts.request.validate",
      "arc.request",
      "arc.validated_request",
      "Pure",
      (_ctx: AccountsAuthorityPolicy, req: AccountsAuthorityRequest): ValidatedAccountsStage => {
        const accountId = typeof req?.accountId === "string" ? req.accountId.trim() : "";
        const action = typeof req?.action === "string" ? req.action.trim() : "";
        const outcome = req?.observedOutcome;
        const validOutcome =
          outcome === "confirmed" ||
          outcome === "rejected" ||
          outcome === "failure" ||
          outcome === "unknown"
            ? outcome
            : "unknown";
        return {
          wellFormed: accountId.length > 0 && action.length > 0,
          accountId,
          action,
          observedOutcome: validOutcome,
        };
      },
    ),
    chip(
      "accounts.authority.execute",
      "arc.validated_request",
      "arc.classified_outcome",
      "Read",
      (_ctx: AccountsAuthorityPolicy, stage: ValidatedAccountsStage): ClassifiedAccountsStage => {
        if (!stage.wellFormed) {
          return {
            fact: "malformed_request",
            authorityExecuted: false,
            accountId: stage.accountId,
            action: stage.action,
          };
        }
        return {
          fact: stage.observedOutcome,
          authorityExecuted: true,
          accountId: stage.accountId,
          action: stage.action,
        };
      },
    ),
    chip(
      "accounts.result.project",
      "arc.classified_outcome",
      "arc.accounts_result",
      "Pure",
      (ctx: AccountsAuthorityPolicy, stage: ClassifiedAccountsStage): AccountsAuthorityProjection => {
        const row = decideRow(ctx.outcomeRows, (candidate) => candidate.fact === stage.fact);
        return {
          status: row.status,
          operator: row.op,
          escalation: row.escalation,
          authorityExecuted: stage.authorityExecuted && row.executeAuthority,
          errorCode: stage.fact === "malformed_request" ? ctx.malformedErrorCode : null,
        };
      },
    ),
  ],
);
