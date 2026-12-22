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
  return evalNetworkWasm<ReceiverMediaPlanReconcileInput, ReceiverMediaPlanReconcileOutput>(
    'android_remote_window_receiver_plan_reconcile',
    input,
  );
}
