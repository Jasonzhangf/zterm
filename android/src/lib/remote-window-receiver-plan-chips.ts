// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

export interface ReceiverMediaPlanReconcileInput {
  downgraded: boolean;
  startedPlan: string;
  expectedPlan: string;
}

export interface ReceiverMediaPlanReconcileOutput {
  matched: boolean;
  ruleId: 'serverDowngradedToSingleFocus' | 'exactMatch' | null;
  downgraded: boolean;
}

// @table:decisions object=ReceiverMediaPlan module=android.remote_window
export const RECEIVER_MEDIA_PLAN_RECONCILE_RULES = Object.freeze([
  {
    when: { $get: 'downgraded' },
    result: {
      matched: true,
      ruleId: 'serverDowngradedToSingleFocus',
      downgraded: { $get: 'downgraded' },
    },
  },
  {
    when: { $eq: [{ $get: 'startedPlan' }, { $get: 'expectedPlan' }] },
    result: {
      matched: true,
      ruleId: 'exactMatch',
      downgraded: { $get: 'downgraded' },
    },
  },
  {
    result: {
      matched: false,
      ruleId: null,
      downgraded: { $get: 'downgraded' },
    },
  },
] as const);

export function reconcileReceiverMediaPlanChip(
  input: ReceiverMediaPlanReconcileInput,
): ReceiverMediaPlanReconcileOutput {
  return evalNetworkWasm<
    { input: ReceiverMediaPlanReconcileInput; rules: typeof RECEIVER_MEDIA_PLAN_RECONCILE_RULES },
    ReceiverMediaPlanReconcileOutput
  >('android_remote_window_receiver_plan_reconcile', {
    input,
    rules: RECEIVER_MEDIA_PLAN_RECONCILE_RULES,
  });
}
