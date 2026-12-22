// @policy-table
import type {
  ScheduleAlarmRule,
  ScheduleEventPayload,
  ScheduleExecutionPolicy,
  ScheduleJob,
  ScheduleJobDraft,
  ScheduleRule,
} from './types';

const DEFAULT_TIMEZONE = 'UTC';
const WEEKDAY_SET = new Set([1, 2, 3, 4, 5]);
const MIN_INTERVAL_MS = 1000;
const DEFAULT_MAX_RUNS = 3;

function parseIsoDateParts(input: string) {
const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(input.trim());
return (!match) ? (() => {
    return null;
  })() : (() => {
const year = Number.parseInt(match[1], 10);
const month = Number.parseInt(match[2], 10);
const day = Number.parseInt(match[3], 10);
return (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) ? (() => {
    return null;
  })() : (() => {
return { year, month, day };
})();
})();
}

function parseTimeParts(input: string) {
const match = /^(\d{1,2}):(\d{2})$/u.exec(input.trim());
return (!match) ? (() => {
    return null;
  })() : (() => {
const hour = Number.parseInt(match[1], 10);
const minute = Number.parseInt(match[2], 10);
return (!Number.isFinite(hour) || !Number.isFinite(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) ? (() => {
    return null;
  })() : (() => {
return { hour, minute };
})();
})();
}

function getFormatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
}

const WEEKDAY_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

function getZonedParts(date: Date, timeZone: string) {
  const formatter = getFormatter(timeZone);
  const parts = formatter.formatToParts(date);
  const lookup = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const weekday = WEEKDAY_TO_INDEX[lookup.weekday] ?? 0;
  return {
    year: Number.parseInt(lookup.year, 10),
    month: Number.parseInt(lookup.month, 10),
    day: Number.parseInt(lookup.day, 10),
    hour: Number.parseInt(lookup.hour, 10),
    minute: Number.parseInt(lookup.minute, 10),
    second: Number.parseInt(lookup.second, 10),
    weekday,
  };
}

function compareWallDateTime(
  left: { year: number; month: number; day: number; hour: number; minute: number; second?: number },
  right: { year: number; month: number; day: number; hour: number; minute: number; second?: number },
) {
  const leftStamp = Date.UTC(left.year, left.month - 1, left.day, left.hour, left.minute, left.second || 0);
  const rightStamp = Date.UTC(right.year, right.month - 1, right.day, right.hour, right.minute, right.second || 0);
  return leftStamp - rightStamp;
}

function addUtcDays(parts: { year: number; month: number; day: number }, days: number) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days, 0, 0, 0));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function wallTimeToUtc(
  wall: { year: number; month: number; day: number; hour: number; minute: number; second?: number },
  timeZone: string,
) {
let guess = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second || 0);
__policyT1: for (let iteration = 0; iteration < 6; iteration += 1) {
    const parts = getZonedParts(new Date(guess), timeZone);
    const actual = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const desired = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second || 0);
    const delta = desired - actual;
    guess += delta;
    for (let __policyOnce1 = (delta === 0) ? 1 : 0; __policyOnce1-- > 0;) {
      break __policyT1;
    }
  }
const finalParts = getZonedParts(new Date(guess), timeZone);
return (finalParts.year !== wall.year
    || finalParts.month !== wall.month
    || finalParts.day !== wall.day
    || finalParts.hour !== wall.hour
    || finalParts.minute !== wall.minute) ? (() => {
    return null;
  })() : (() => {
return new Date(guess);
})();
}

function normalizeWeekdays(rule: ScheduleAlarmRule) {
return (rule.repeat === 'weekdays') ? (() => {
    return Array.from(WEEKDAY_SET);
  })() : (rule.repeat === 'custom') ? (() => {
    return Array.from(new Set((rule.weekdays || []).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))).sort((a, b) => a - b);
  })() : (rule.repeat === 'weekly') ? (() => {
const dateParts = parseIsoDateParts(rule.date);
return (!dateParts) ? (() => {
      return [];
    })() : (() => {
const weekday = new Date(Date.UTC(dateParts.year, dateParts.month - 1, dateParts.day)).getUTCDay();
return [weekday];
})();
})() : (() => {
return [];
})();
}

function resolveNextAlarmFireAt(rule: ScheduleAlarmRule, now: Date) {
const timezone = rule.timezone || DEFAULT_TIMEZONE;
const dateParts = parseIsoDateParts(rule.date);
const timeParts = parseTimeParts(rule.time);
return (!dateParts || !timeParts) ? (() => {
    return undefined;
  })() : (rule.repeat === 'once') ? (() => {
    const candidate = wallTimeToUtc({ ...dateParts, ...timeParts, second: 0 }, timezone);
    return candidate && candidate.getTime() > now.getTime() ? candidate.toISOString() : undefined;
  })() : (() => {
const zonedNow = getZonedParts(now, timezone);
const allowedWeekdays = normalizeWeekdays(rule);
__policyT2: for (let dayOffset = 0; dayOffset <= 14; dayOffset += 1) {
    const candidateDate = addUtcDays(
      { year: zonedNow.year, month: zonedNow.month, day: zonedNow.day },
      dayOffset,
    );
    const weekday = new Date(Date.UTC(candidateDate.year, candidateDate.month - 1, candidateDate.day)).getUTCDay();

    for (const __policyCond1 of [(rule.repeat === 'daily')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      // no weekday filter
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (let __policyOnce1 = (rule.repeat === 'weekdays' || rule.repeat === 'custom' || rule.repeat === 'weekly') ? 1 : 0; __policyOnce1-- > 0;) {
      for (let __policyOnce2 = (!allowedWeekdays.includes(weekday)) ? 1 : 0; __policyOnce2-- > 0;) {
        continue __policyT2;
      }
    } } }

    const candidateWall = { ...candidateDate, ...timeParts, second: 0 };
    for (let __policyOnce3 = (dayOffset === 0 && compareWallDateTime(candidateWall, zonedNow) <= 0) ? 1 : 0; __policyOnce3-- > 0;) {
      continue __policyT2;
    }

    const candidate = wallTimeToUtc(candidateWall, timezone);
    for (let __policyOnce4 = (candidate && candidate.getTime() > now.getTime()) ? 1 : 0; __policyOnce4-- > 0;) {
      return candidate!.toISOString();
    }
  }
return undefined;
})();
}

function resolveNextIntervalFireAt(job: ScheduleJob, now: Date) {
return (job.rule.kind !== 'interval') ? (() => {
    return undefined;
  })() : (() => {
const intervalMs = Math.max(MIN_INTERVAL_MS, Math.floor(job.rule.intervalMs || 0));
const startAtMs = Date.parse(job.rule.startAt);
return (!Number.isFinite(startAtMs)) ? (() => {
    return undefined;
  })() : (job.lastFiredAt) ? (() => {
const lastFiredAtMs = Date.parse(job.lastFiredAt);
return (!Number.isFinite(lastFiredAtMs)) ? (() => {
      return undefined;
    })() : (() => {
let nextMs = lastFiredAtMs + intervalMs;
while (nextMs <= now.getTime()) {
      nextMs += intervalMs;
    }
return new Date(nextMs).toISOString();
})();
})() : (job.rule.fireImmediately) ? (() => {
return (startAtMs > now.getTime()) ? (() => {
      return new Date(startAtMs).toISOString();
    })() : (() => {
return now.toISOString();
})();
})() : (() => {
let nextMs = startAtMs + intervalMs;
while (nextMs <= now.getTime()) {
    nextMs += intervalMs;
  }
return new Date(nextMs).toISOString();
})();
})();
}

export function computeNextFireAtForRule(
  rule: ScheduleRule,
  now: Date,
  lastFiredAt?: string,
) {
  const pseudoJob: ScheduleJob = {
    id: 'preview',
    targetSessionName: 'preview',
    label: 'preview',
    enabled: true,
    payload: { text: '', appendEnter: true },
    rule,
    execution: { maxRuns: DEFAULT_MAX_RUNS, firedCount: 0 },
    lastFiredAt,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  return computeNextFireAtForJob(pseudoJob, now);
}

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
    ...(endAt ? { endAt } : {}),
  };
}

function hasReachedExecutionLimit(job: ScheduleJob) {
  const execution = normalizeScheduleExecutionPolicy(job.execution, job);
  return execution.maxRuns > 0 && execution.firedCount >= execution.maxRuns;
}

export function computeNextFireAtForJob(job: ScheduleJob, now = new Date()) {
const execution = normalizeScheduleExecutionPolicy(job.execution, job);
return (!job.enabled) ? (() => {
    return undefined;
  })() : (hasReachedExecutionLimit(job)) ? (() => {
    return undefined;
  })() : (() => {
for (let __policyOnce2 = (execution.endAt) ? 1 : 0; __policyOnce2-- > 0;) {
    const endAtMs = Date.parse(execution.endAt!);
    for (let __policyOnce5 = (!Number.isFinite(endAtMs) || endAtMs <= now.getTime()) ? 1 : 0; __policyOnce5-- > 0;) {
      return undefined;
    }
  }
const nextCandidate = job.rule.kind === 'interval'
    ? resolveNextIntervalFireAt(job, now)
    : resolveNextAlarmFireAt(job.rule, now);
return (!nextCandidate) ? (() => {
    return undefined;
  })() : (() => {
for (let __policyOnce3 = (execution.endAt) ? 1 : 0; __policyOnce3-- > 0;) {
    const endAtMs = Date.parse(execution.endAt!);
    const nextCandidateMs = Date.parse(nextCandidate);
    for (let __policyOnce6 = (!Number.isFinite(endAtMs) || !Number.isFinite(nextCandidateMs) || nextCandidateMs > endAtMs) ? 1 : 0; __policyOnce6-- > 0;) {
      return undefined;
    }
  }
return nextCandidate;
})();
})();
}

export function resolveScheduleTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIMEZONE;
  } catch (error) {
    console.warn('[schedule] Failed to resolve timezone, using default UTC:', error);
    return DEFAULT_TIMEZONE;
  }
}

export function normalizeScheduleDraft(
  draft: ScheduleJobDraft,
  options?: { now?: Date; existing?: ScheduleJob | null },
) {
  const now = options?.now || new Date();
  const existing = options?.existing || null;
  const targetSessionName = draft.targetSessionName.trim();
  const enabled = draft.enabled ?? existing?.enabled ?? true;
  const label = (draft.label || '').trim() || targetSessionName || 'Scheduled message';
  const payload = {
    text: draft.payload.text,
    appendEnter: Boolean(draft.payload.appendEnter),
  };
  const baseJob: ScheduleJob = {
    id: draft.id || existing?.id || '',
    targetSessionName,
    label,
    enabled,
    payload,
    rule: draft.rule,
    execution: normalizeScheduleExecutionPolicy(draft.execution, existing),
    nextFireAt: existing?.nextFireAt,
    lastFiredAt: existing?.lastFiredAt,
    lastResult: existing?.lastResult,
    lastError: existing?.lastError,
    createdAt: existing?.createdAt || now.toISOString(),
    updatedAt: now.toISOString(),
  };
  return {
    ...baseJob,
    nextFireAt: computeNextFireAtForJob(baseJob, now),
  };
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
    custom: '自定义周几',
  } satisfies Record<ScheduleAlarmRule['repeat'], string>)[job.rule.repeat];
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
    timeZone: options?.timeZone,
  }).format(date);
})();
})();
}

export function buildEmptyScheduleState(sessionName: string) {
  return {
    sessionName,
    jobs: [],
    loading: false,
  };
}

export function formatScheduleExecution(job: Pick<ScheduleJob, 'execution'>) {
  const execution = normalizeScheduleExecutionPolicy(job.execution);
  const maxRuns = execution.maxRuns;
  const firedCount = execution.firedCount;
  return maxRuns === 0
    ? `已执行 ${firedCount} 次 / 无限次`
    : `已执行 ${firedCount}/${maxRuns} 次`;
}

export function mergeScheduleEventState(
  jobs: ScheduleJob[],
  event?: ScheduleEventPayload,
) {
  return {
    jobs,
    lastEvent: event,
  };
}
