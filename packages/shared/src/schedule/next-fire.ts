// @policy-table
import type {
  ScheduleAlarmRule,
  ScheduleExecutionPolicy,
  ScheduleJob } from './types';

const DEFAULT_TIMEZONE = 'UTC';
const MIN_INTERVAL_MS = 1000;
const DEFAULT_MAX_RUNS = 3;

export function normalizeScheduleExecutionPolicy(
  execution?: Partial<ScheduleExecutionPolicy> | null,
  existing?: ScheduleJob | null,
): ScheduleExecutionPolicy {
  const rawMaxRuns = execution?.maxRuns ?? existing?.execution?.maxRuns ?? DEFAULT_MAX_RUNS;
  const safeMaxRuns =
    Number.isFinite(rawMaxRuns) && typeof rawMaxRuns === 'number'
      ? Math.max(0, Math.floor(rawMaxRuns))
      : DEFAULT_MAX_RUNS;
  const rawFiredCount = execution?.firedCount ?? existing?.execution?.firedCount ?? 0;
  const safeFiredCount =
    Number.isFinite(rawFiredCount) && typeof rawFiredCount === 'number'
      ? Math.max(0, Math.floor(rawFiredCount))
      : 0;
  const endAt =
    typeof execution?.endAt === 'string' && execution.endAt.trim()
      ? execution.endAt
      : typeof existing?.execution?.endAt === 'string' && existing.execution.endAt.trim()
        ? existing.execution.endAt
        : undefined;
  return {
    maxRuns: safeMaxRuns,
    firedCount: safeFiredCount,
    ...(endAt ? { endAt } : {}) };
}

export function resolveScheduleTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIMEZONE;
  } catch (error) {
    console.warn('[schedule] Failed to resolve timezone, using default UTC:', error);
    return DEFAULT_TIMEZONE;
  }
}

function pluralize(label: string, count: number) {
  return count === 1 ? label : `${label}s`;
}

export function formatIntervalMs(intervalMs: number) {
const safeMs = Math.max(MIN_INTERVAL_MS, Math.floor(intervalMs || 0));
return (safeMs % (60 * 60 * 1000) === 0) ? (() => {
    const hours = safeMs / (60 * 60 * 1000);
    return `每 ${hours} ${pluralize('hour', hours)}`;
  })() : (safeMs % (60 * 1000) === 0) ? (() => {
    const minutes = safeMs / (60 * 1000);
    return `每 ${minutes} ${pluralize('minute', minutes)}`;
  })() : (() => {
const seconds = safeMs / 1000;
return `每 ${seconds} ${pluralize('second', seconds)}`;
})();
}

export function describeScheduleRule(job: Pick<ScheduleJob, 'rule'>) {
return (job.rule.kind === 'interval') ? (() => {
    return formatIntervalMs(job.rule.intervalMs);
  })() : (() => {
const repeatLabel = ({
    once: '仅一次',
    daily: '每天',
    weekdays: '工作日',
    weekly: '每周',
    custom: '自定义周几' } satisfies Record<ScheduleAlarmRule['repeat'], string>)[job.rule.repeat];
return `${repeatLabel} ${job.rule.time}`;
})();
}

export function formatScheduleDateTime(input?: string, options?: { locale?: string; timeZone?: string }) {
return (!input) ? (() => {
    return '-';
  })() : (() => {
const date = new Date(input);
return (Number.isNaN(date.getTime())) ? (() => {
    return '-';
  })() : (() => {
return new Intl.DateTimeFormat(options?.locale || 'zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: options?.timeZone }).format(date);
})();
})();
}

export function buildEmptyScheduleState(sessionName: string) {
  return {
    sessionName,
    jobs: [],
    loading: false };
}

export function formatScheduleExecution(job: Pick<ScheduleJob, 'execution'>) {
  const execution = normalizeScheduleExecutionPolicy(job.execution);
  const maxRuns = execution.maxRuns;
  const firedCount = execution.firedCount;
  return maxRuns === 0
    ? `已执行 ${firedCount} 次 / 无限次`
    : `已执行 ${firedCount}/${maxRuns} 次`;
}
