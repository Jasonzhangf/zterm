// Runtime projection for WS quota admission decisions; ordered rules live in relay-casdoor-server-policy.ts.
import type { RelayWsQuotaAdmissionDecision, RelayWsQuotaAdmissionRule } from './relay-casdoor-server-policy';

export function projectWsQuotaAdmissionDecision(
  matched: RelayWsQuotaAdmissionRule | undefined,
): RelayWsQuotaAdmissionDecision {
  if (!matched) return { action: 'REJECT_QUOTA', closeCode: 4003, closeReason: 'device quota exceeded' };
  const projected: { action: RelayWsQuotaAdmissionDecision['action']; closeCode?: number; closeReason?: string } = {
    action: matched.action,
  };
  if (matched.closeCode !== undefined) projected.closeCode = matched.closeCode;
  if (matched.closeReason !== undefined) projected.closeReason = matched.closeReason;
  return projected;
}
