import { RECEIVER_MEDIA_PLAN_RECONCILE_RULES } from './remote-window-receiver-plan-chips.tables.generated';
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

export { RECEIVER_MEDIA_PLAN_RECONCILE_RULES };
