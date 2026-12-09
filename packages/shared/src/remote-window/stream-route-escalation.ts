export type StreamRoutePolicy = 'auto' | 'direct-only' | 'relay-only';

export interface StreamRouteEscalationStep {
  step: number;
  iceTransportPolicy: 'all' | 'relay';
  effectiveRoutePolicy: StreamRoutePolicy;
  reconnectControlTransport: boolean;
  offerTimeoutMs: number;
  watchdogTimeoutMs: number;
  retryDelayMs: number;
  label: string;
}

const AUTO_ESCALATION_STEPS: readonly Omit<StreamRouteEscalationStep, 'step'>[] = [
  {
    iceTransportPolicy: 'all',
    effectiveRoutePolicy: 'auto',
    reconnectControlTransport: false,
    offerTimeoutMs: 4_000,
    watchdogTimeoutMs: 6_000,
    retryDelayMs: 0,
    label: '自动路径（局域网/直连/打洞/中继并行）',
  },
  {
    iceTransportPolicy: 'all',
    effectiveRoutePolicy: 'auto',
    reconnectControlTransport: true,
    offerTimeoutMs: 5_000,
    watchdogTimeoutMs: 6_000,
    retryDelayMs: 250,
    label: '重建底层传输后重试自动路径（优先局域网/直连）',
  },
  {
    iceTransportPolicy: 'all',
    effectiveRoutePolicy: 'auto',
    reconnectControlTransport: false,
    offerTimeoutMs: 5_000,
    watchdogTimeoutMs: 8_000,
    retryDelayMs: 250,
    label: '延长等待重试自动路径（保留直连与中继候选）',
  },
  {
    iceTransportPolicy: 'relay',
    effectiveRoutePolicy: 'relay-only',
    reconnectControlTransport: false,
    offerTimeoutMs: 5_000,
    watchdogTimeoutMs: 8_000,
    retryDelayMs: 250,
    label: '直连三次未通，兜底强制 TURN 中继',
  },
  {
    iceTransportPolicy: 'relay',
    effectiveRoutePolicy: 'relay-only',
    reconnectControlTransport: true,
    offerTimeoutMs: 5_000,
    watchdogTimeoutMs: 9_000,
    retryDelayMs: 500,
    label: '再次重建底层传输 + 强制 TURN 中继',
  },
];

const RELAY_ONLY_ESCALATION_STEPS: readonly Omit<StreamRouteEscalationStep, 'step'>[] = [
  {
    iceTransportPolicy: 'relay',
    effectiveRoutePolicy: 'relay-only',
    reconnectControlTransport: false,
    offerTimeoutMs: 4_000,
    watchdogTimeoutMs: 7_000,
    retryDelayMs: 0,
    label: '强制 TURN 中继路径',
  },
  {
    iceTransportPolicy: 'relay',
    effectiveRoutePolicy: 'relay-only',
    reconnectControlTransport: true,
    offerTimeoutMs: 5_000,
    watchdogTimeoutMs: 8_000,
    retryDelayMs: 250,
    label: '重建底层传输 + 强制 TURN 中继',
  },
  {
    iceTransportPolicy: 'relay',
    effectiveRoutePolicy: 'relay-only',
    reconnectControlTransport: true,
    offerTimeoutMs: 5_000,
    watchdogTimeoutMs: 9_000,
    retryDelayMs: 500,
    label: '再次重建底层传输 + 强制 TURN 中继',
  },
];

const DIRECT_ONLY_ESCALATION_STEPS: readonly Omit<StreamRouteEscalationStep, 'step'>[] = [
  {
    iceTransportPolicy: 'all',
    effectiveRoutePolicy: 'direct-only',
    reconnectControlTransport: false,
    offerTimeoutMs: 4_000,
    watchdogTimeoutMs: 6_000,
    retryDelayMs: 0,
    label: '仅直连路径',
  },
  {
    iceTransportPolicy: 'all',
    effectiveRoutePolicy: 'direct-only',
    reconnectControlTransport: true,
    offerTimeoutMs: 5_000,
    watchdogTimeoutMs: 6_000,
    retryDelayMs: 250,
    label: '重建底层传输 + 仅直连路径',
  },
  {
    iceTransportPolicy: 'all',
    effectiveRoutePolicy: 'direct-only',
    reconnectControlTransport: true,
    offerTimeoutMs: 5_000,
    watchdogTimeoutMs: 7_000,
    retryDelayMs: 500,
    label: '再次重建底层传输 + 仅直连路径',
  },
];

export function listStreamRouteEscalationSteps(
  userRoutePolicy: StreamRoutePolicy = 'auto',
): readonly StreamRouteEscalationStep[] {
  const base = userRoutePolicy === 'relay-only'
    ? RELAY_ONLY_ESCALATION_STEPS
    : userRoutePolicy === 'direct-only'
      ? DIRECT_ONLY_ESCALATION_STEPS
      : AUTO_ESCALATION_STEPS;
  return base.map((entry, index) => ({
    step: index,
    ...entry,
  }));
}

/**
 * Resolve the active route escalation plan for a 0-based retry attempt.
 * Returns `null` only after every path in the policy's exhaustive plan has been tried.
 */
export function resolveStreamRouteEscalationStep(
  attempt: number,
  userRoutePolicy: StreamRoutePolicy = 'auto',
): StreamRouteEscalationStep | null {
  const steps = listStreamRouteEscalationSteps(userRoutePolicy);
  if (attempt < 0 || attempt >= steps.length) {
    return null;
  }
  return steps[attempt]!;
}
