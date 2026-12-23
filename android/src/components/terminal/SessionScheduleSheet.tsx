// @policy-table
import { useEffect, useMemo, useState } from 'react';
import {
  describeScheduleRule,
  formatScheduleExecution,
  formatScheduleDateTime,
  resolveScheduleTimeZone,
} from '../../../../packages/shared/src/schedule/next-fire';
import type {
  ScheduleJob,
  ScheduleJobDraft,
  SessionScheduleState,
} from '../../../../packages/shared/src/schedule/types';
import { mobileTheme } from '../../lib/mobile-ui';
import { AmbientButton, AmbientInput, AmbientSelect, AmbientTextarea } from '../ambient';

interface SessionScheduleSheetProps {
  open: boolean;
  sessionName: string;
  scheduleState: SessionScheduleState;
  composerSeedText?: string;
  composerSeedNonce?: number;
  onClose: () => void;
  onRefresh: () => void;
  onSave: (job: ScheduleJobDraft) => void;
  onDelete: (jobId: string) => void;
  onToggle: (jobId: string, enabled: boolean) => void;
  onRunNow: (jobId: string) => void;
  keyboardInset?: number;
}

type IntervalUnit = 'seconds' | 'minutes' | 'hours';

function toDateInputValue(date = new Date()) {
  return `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, '0')}-${`${date.getDate()}`.padStart(2, '0')}`;
}

function toTimeInputValue(date = new Date()) {
  return `${`${date.getHours()}`.padStart(2, '0')}:${`${date.getMinutes()}`.padStart(2, '0')}`;
}

function toDateTimeLocalValue(input?: string) {
  const date = input ? new Date(input) : new Date();
  return `${toDateInputValue(date)}T${toTimeInputValue(date)}`;
}

function resolveIntervalUnit(intervalMs: number): { value: number; unit: IntervalUnit } {
return (intervalMs % (60 * 60 * 1000) === 0) ? (() => {
    return { value: Math.max(1, intervalMs / (60 * 60 * 1000)), unit: 'hours' };
  })() : (intervalMs % (60 * 1000) === 0) ? (() => {
    return { value: Math.max(1, intervalMs / (60 * 1000)), unit: 'minutes' };
  })() : (() => {
return { value: Math.max(1, intervalMs / 1000), unit: 'seconds' };
})();
}

function intervalToMs(value: number, unit: IntervalUnit) {
const safeValue = Math.max(1, Math.floor(value || 1));
return (unit === 'hours') ? (() => {
    return safeValue * 60 * 60 * 1000;
  })() : (unit === 'minutes') ? (() => {
    return safeValue * 60 * 1000;
  })() : (() => {
return safeValue * 1000;
})();
}

function createDefaultDraft(sessionName: string, seededText = ''): ScheduleJobDraft {
  const now = new Date();
  return {
    targetSessionName: sessionName,
    enabled: true,
    label: '',
    payload: {
      text: seededText,
      appendEnter: true,
    },
    rule: {
      kind: 'interval',
      intervalMs: 30 * 60 * 1000,
      startAt: now.toISOString(),
      fireImmediately: false,
    },
    execution: {
      maxRuns: 3,
      endAt: '',
    },
  };
}

function createDraftFromJob(job: ScheduleJob): ScheduleJobDraft {
  return {
    id: job.id,
    targetSessionName: job.targetSessionName,
    enabled: job.enabled,
    label: job.label,
    payload: {
      ...job.payload,
    },
    execution: {
      maxRuns: job.execution.maxRuns,
      endAt: job.execution.endAt || '',
    },
    rule: {
      ...job.rule,
      ...(job.rule.kind === 'alarm'
        ? { weekdays: Array.isArray(job.rule.weekdays) ? [...job.rule.weekdays] : undefined }
        : {}),
    },
  };
}

export function SessionScheduleSheet({
  open,
  sessionName,
  scheduleState,
  composerSeedText = '',
  composerSeedNonce = 0,
  onClose,
  onRefresh,
  onSave,
  onDelete,
  onToggle,
  onRunNow,
  keyboardInset = 0,
}: SessionScheduleSheetProps) {
const [editingJobId, setEditingJobId] = useState<string | null>(null);
const [draft, setDraft] = useState<ScheduleJobDraft>(() => createDefaultDraft(sessionName, composerSeedText));
const [intervalValue, setIntervalValue] = useState(30);
const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>('minutes');
const [validationError, setValidationError] = useState('');
useEffect(() => {
return (!open) ? (() => {
      return;
    })() : (() => {
setEditingJobId(null);
setDraft(createDefaultDraft(sessionName, composerSeedText));
setIntervalValue(30);
setIntervalUnit('minutes');
setValidationError('');
})();
}, [open, sessionName, composerSeedNonce, composerSeedText]);
const editingJob = useMemo(
    () => scheduleState.jobs.find((job) => job.id === editingJobId) || null,
    [editingJobId, scheduleState.jobs],
  );
const busy = Boolean(scheduleState.loading);
const startEditing = (job?: ScheduleJob) => {
    const nextDraft = job ? createDraftFromJob(job) : createDefaultDraft(sessionName, composerSeedText);
    setDraft(nextDraft);
    setEditingJobId(job?.id || null);
    ((nextDraft.rule.kind === 'interval') ? (() => {
      const normalized = resolveIntervalUnit(nextDraft.rule.intervalMs);
      setIntervalValue(normalized.value);
      setIntervalUnit(normalized.unit);
    })() : undefined);
  };
const submitDraft = () => {
return (!draft.payload.text.trim()) ? (() => {
      setValidationError('先填写要发送的文本。');
      return;
    })() : (busy) ? (() => {
      return;
    })() : (() => {
setValidationError('');
const nextDraft: ScheduleJobDraft = {
      ...draft,
      targetSessionName: sessionName,
      label: draft.label?.trim() || sessionName,
      payload: {
        text: draft.payload.text,
        appendEnter: draft.payload.appendEnter,
      },
      rule: draft.rule.kind === 'interval'
        ? {
            ...draft.rule,
            intervalMs: intervalToMs(intervalValue, intervalUnit),
            startAt: draft.rule.startAt || new Date().toISOString(),
          }
        : draft.rule,
      execution: {
        maxRuns:
          typeof draft.execution?.maxRuns === 'number' && Number.isFinite(draft.execution.maxRuns)
            ? Math.max(0, Math.floor(draft.execution.maxRuns))
            : 3,
        endAt: typeof draft.execution?.endAt === 'string' ? draft.execution.endAt : '',
      },
    };
onSave(nextDraft);
setEditingJobId(null);
setDraft(createDefaultDraft(sessionName, composerSeedText));
})();
};
return (!open) ? (() => {
    return null;
  })() : (() => {
return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        background: 'var(--zterm-sheet-overlay)',
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'stretch',
        paddingBottom: keyboardInset > 0 ? `${keyboardInset}px` : undefined,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxHeight: keyboardInset > 0 ? `calc(88vh - ${keyboardInset}px)` : '88vh',
          overflow: 'auto',
          borderTopLeftRadius: '20px',
          borderTopRightRadius: '20px',
          border: `1px solid ${mobileTheme.colors.cardBorder}`,
          background: mobileTheme.colors.shell,
          padding: '12px 14px 24px',
          boxShadow: 'var(--zterm-settings-shadow)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
          <div>
            <div style={{ fontSize: '17px', fontWeight: 800, color: mobileTheme.colors.textPrimary }}>
              Session Schedule
            </div>
            <div style={{ marginTop: '4px', fontSize: '12px', color: mobileTheme.colors.textSecondary }}>
              {sessionName}
            </div>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <AmbientButton type="button" onClick={onRefresh} disabled={busy} style={ghostButtonStyle}>Refresh</AmbientButton>
            <AmbientButton type="button" onClick={onClose} style={ghostButtonStyle}>Done</AmbientButton>
          </div>
        </div>

        {validationError ? (
          <div
            data-testid="schedule-validation-error"
            role="alert"
            style={{
              marginTop: '10px',
              borderRadius: '12px',
              border: '1px solid var(--zterm-settings-danger-border)',
              background: 'var(--zterm-settings-danger-soft)',
              color: 'var(--zterm-settings-danger)',
              padding: '8px 10px',
              fontSize: '12px',
              lineHeight: 1.35,
            }}
          >
            {validationError}
          </div>
        ) : null}

        {busy || scheduleState.error ? (
          <div
            role={scheduleState.error ? 'alert' : 'status'}
            style={{
              marginTop: '10px',
              borderRadius: '12px',
              border: scheduleState.error
                ? '1px solid var(--zterm-settings-danger-border)'
                : `1px solid ${mobileTheme.colors.cardBorder}`,
              background: scheduleState.error
                ? 'var(--zterm-settings-danger-soft)'
                : mobileTheme.colors.shellMuted,
              color: scheduleState.error
                ? 'var(--zterm-settings-danger)'
                : mobileTheme.colors.textSecondary,
              padding: '8px 10px',
              fontSize: '12px',
              lineHeight: 1.35,
            }}
          >
            {scheduleState.error || '正在同步定时任务...'}
          </div>
        ) : null}

        <div style={{ marginTop: '14px', display: 'grid', gap: '10px' }}>
          {scheduleState.jobs.length === 0 ? (
            <div style={emptyStateStyle}>
              还没有定时任务。先新建一个 interval 或 alarm。
            </div>
          ) : (
            scheduleState.jobs.map((job) => (
              <div key={job.id} style={cardStyle}>
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '14px', fontWeight: 800, color: mobileTheme.colors.textPrimary }}>
                      {job.label || job.targetSessionName}
                    </div>
                    <div style={{ marginTop: '4px', fontSize: '12px', color: mobileTheme.colors.textSecondary }}>
                      {describeScheduleRule(job)}
                    </div>
                    <div style={{ marginTop: '6px', fontSize: '12px', color: mobileTheme.colors.textMuted }}>
                      下次：{formatScheduleDateTime(job.nextFireAt)}
                      {' · '}
                      上次：{formatScheduleDateTime(job.lastFiredAt)}
                    </div>
                    <div style={{ marginTop: '6px', fontSize: '12px', color: mobileTheme.colors.textMuted }}>
                      {formatScheduleExecution(job)}
                      {' · '}
                      截止：{job.execution.endAt ? formatScheduleDateTime(job.execution.endAt) : '无'}
                    </div>
                    <div style={{ marginTop: '6px', fontSize: '12px', color: job.lastResult === 'error' ? 'var(--zterm-settings-danger)' : mobileTheme.colors.textMuted }}>
                      {job.lastResult === 'error'
                        ? `最近错误：${job.lastError || 'unknown error'}`
                        : `发送后回车：${job.payload.appendEnter ? '是' : '否'}`}
                    </div>
                  </div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: mobileTheme.colors.textSecondary }}>
                    <AmbientInput
                      type="checkbox"
                      checked={job.enabled}
                      disabled={busy}
                      onChange={(event) => onToggle(job.id, event.target.checked)}
                    />
                    Enabled
                  </label>
                </div>
                <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                  <AmbientButton type="button" onClick={() => startEditing(job)} disabled={busy} style={ghostButtonStyle}>Edit</AmbientButton>
                  <AmbientButton type="button" onClick={() => onRunNow(job.id)} disabled={busy} style={ghostButtonStyle}>Run now</AmbientButton>
                  <AmbientButton type="button" onClick={() => onDelete(job.id)} disabled={busy} style={dangerButtonStyle}>Delete</AmbientButton>
                </div>
              </div>
            ))
          )}
        </div>

        <div style={{ marginTop: '18px', ...cardStyle }}>
          <div style={{ fontSize: '15px', fontWeight: 800, color: mobileTheme.colors.textPrimary }}>
            {editingJob ? '编辑任务' : '新建任务'}
          </div>

          <label style={fieldStyle}>
            <span>Label</span>
            <AmbientInput
              value={draft.label || ''}
              onChange={(event) => setDraft((current) => ({ ...current, label: event.target.value }))}
              placeholder="比如：heartbeat / 每天签到"
              style={inputStyle}
            />
          </label>

          <label style={fieldStyle}>
            <span>发送内容</span>
            <AmbientTextarea
              value={draft.payload.text}
              onChange={(event) => setDraft((current) => ({
                ...current,
                payload: {
                  ...current.payload,
                  text: event.target.value,
                },
              }))}
              rows={4}
              placeholder="输入要定时发送到 tmux session 的文本"
              style={{ ...inputStyle, resize: 'vertical', minHeight: '92px' }}
            />
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '12px', color: mobileTheme.colors.textPrimary, fontSize: '13px' }}>
            <AmbientInput
              type="checkbox"
              checked={draft.payload.appendEnter}
              onChange={(event) => setDraft((current) => ({
                ...current,
                payload: {
                  ...current.payload,
                  appendEnter: event.target.checked,
                },
              }))}
            />
            发送后自动回车
          </label>

          <label style={fieldStyle}>
            <span>规则类型</span>
            <AmbientSelect
              value={draft.rule.kind}
              onChange={(event) => {
                const nextKind = event.target.value;
                setDraft((current) => ({
                  ...current,
                  rule: nextKind === 'alarm'
                    ? {
                        kind: 'alarm',
                        timezone: resolveScheduleTimeZone(),
                        date: toDateInputValue(new Date()),
                        time: toTimeInputValue(new Date(Date.now() + 60 * 1000)),
                        repeat: 'once',
                      }
                    : {
                        kind: 'interval',
                        intervalMs: intervalToMs(intervalValue, intervalUnit),
                        startAt: new Date().toISOString(),
                        fireImmediately: false,
                      },
                }));
              }}
              style={inputStyle}
            >
              <option value="interval">周期</option>
              <option value="alarm">闹钟</option>
            </AmbientSelect>
          </label>

          {draft.rule.kind === 'interval' ? (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '12px' }}>
              <label style={fieldStyle}>
                <span>每隔</span>
                <AmbientInput
                  type="number"
                  min={1}
                  value={intervalValue}
                  onChange={(event) => setIntervalValue(Math.max(1, Number.parseInt(event.target.value || '1', 10) || 1))}
                  style={inputStyle}
                />
              </label>
              <label style={fieldStyle}>
                <span>单位</span>
                <AmbientSelect
                  value={intervalUnit}
                  onChange={(event) => setIntervalUnit(event.target.value as IntervalUnit)}
                  style={inputStyle}
                >
                  <option value="seconds">秒</option>
                  <option value="minutes">分钟</option>
                  <option value="hours">小时</option>
                </AmbientSelect>
              </label>
              <label style={{ ...fieldStyle, gridColumn: '1 / -1' }}>
                <span>起始时间</span>
                <AmbientInput
                  type="datetime-local"
                  value={toDateTimeLocalValue(draft.rule.startAt)}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    rule: current.rule.kind === 'interval'
                      ? (() => {
                          const nextDate = new Date(event.target.value);
                          return Number.isNaN(nextDate.getTime())
                            ? current.rule
                            : {
                                ...current.rule,
                                startAt: nextDate.toISOString(),
                              };
                        })()
                      : current.rule,
                  }))}
                  style={inputStyle}
                />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', gridColumn: '1 / -1', color: mobileTheme.colors.textPrimary, fontSize: '13px' }}>
                <AmbientInput
                  type="checkbox"
                  checked={Boolean(draft.rule.fireImmediately)}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    rule: current.rule.kind === 'interval'
                      ? {
                          ...current.rule,
                          fireImmediately: event.target.checked,
                        }
                      : current.rule,
                  }))}
                />
                创建后立即触发一次
              </label>
              <label style={{ ...fieldStyle, gridColumn: '1 / -1' }}>
                <span>终止时间</span>
                <AmbientInput
                  type="datetime-local"
                  value={draft.execution?.endAt ? toDateTimeLocalValue(draft.execution.endAt) : ''}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    execution: {
                      ...current.execution,
                      endAt: event.target.value
                        ? (() => {
                            const nextDate = new Date(event.target.value);
                            return Number.isNaN(nextDate.getTime()) ? '' : nextDate.toISOString();
                          })()
                        : '',
                    },
                  }))}
                  style={inputStyle}
                />
              </label>
              <label style={{ ...fieldStyle, gridColumn: '1 / -1' }}>
                <span>次数上限（0 = 无限次）</span>
                <AmbientInput
                  type="number"
                  min={0}
                  value={draft.execution?.maxRuns ?? 3}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    execution: {
                      ...current.execution,
                      maxRuns: Math.max(0, Number.parseInt(event.target.value || '0', 10) || 0),
                    },
                  }))}
                  style={inputStyle}
                />
              </label>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '12px' }}>
              <label style={fieldStyle}>
                <span>日期</span>
                <AmbientInput
                  type="date"
                  value={draft.rule.date}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    rule: current.rule.kind === 'alarm'
                      ? { ...current.rule, date: event.target.value }
                      : current.rule,
                  }))}
                  style={inputStyle}
                />
              </label>
              <label style={fieldStyle}>
                <span>时间</span>
                <AmbientInput
                  type="time"
                  value={draft.rule.time}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    rule: current.rule.kind === 'alarm'
                      ? { ...current.rule, time: event.target.value }
                      : current.rule,
                  }))}
                  style={inputStyle}
                />
              </label>
              <label style={fieldStyle}>
                <span>重复</span>
                <AmbientSelect
                  value={draft.rule.repeat}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    rule: current.rule.kind === 'alarm'
                      ? {
                          ...current.rule,
                          repeat: event.target.value as typeof current.rule.repeat,
                        }
                      : current.rule,
                  }))}
                  style={inputStyle}
                >
                  <option value="once">仅一次</option>
                  <option value="daily">每天</option>
                  <option value="weekdays">工作日</option>
                  <option value="weekly">每周</option>
                  <option value="custom">自定义周几</option>
                </AmbientSelect>
              </label>
              <label style={fieldStyle}>
                <span>时区</span>
                <AmbientInput
                  value={draft.rule.timezone}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    rule: current.rule.kind === 'alarm'
                      ? { ...current.rule, timezone: event.target.value }
                      : current.rule,
                  }))}
                  style={inputStyle}
                />
              </label>
              {draft.rule.repeat === 'custom' ? (
                <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {['日', '一', '二', '三', '四', '五', '六'].map((label, index) => {
                    const selected = draft.rule.kind === 'alarm' && Array.isArray(draft.rule.weekdays)
                      ? draft.rule.weekdays.includes(index)
                      : false;
                    return (
                      <AmbientButton
                        key={label}
                        type="button"
                        onClick={() => setDraft((current) => {
return (current.rule.kind !== 'alarm') ? (() => {
                            return current;
                          })() : (() => {
const currentWeekdays = Array.isArray(current.rule.weekdays) ? current.rule.weekdays : [];
const nextWeekdays = currentWeekdays.includes(index)
                            ? currentWeekdays.filter((day) => day !== index)
                            : [...currentWeekdays, index].sort((left, right) => left - right);
return {
                            ...current,
                            rule: {
                              ...current.rule,
                              weekdays: nextWeekdays,
                            },
                          };
})();
})}
                        style={{
                          ...ghostButtonStyle,
                          background: selected
                            ? 'var(--zterm-settings-accent-soft)'
                            : ghostButtonStyle.background,
                          borderColor: selected
                            ? 'var(--zterm-settings-accent-border)'
                            : ghostButtonStyle.border as string,
                          color: selected ? 'var(--zterm-settings-accent)' : ghostButtonStyle.color,
                        }}
                      >
                        {label}
                      </AmbientButton>
                    );
                  })}
                </div>
              ) : null}
              <label style={{ ...fieldStyle, gridColumn: '1 / -1' }}>
                <span>终止时间</span>
                <AmbientInput
                  type="datetime-local"
                  value={draft.execution?.endAt ? toDateTimeLocalValue(draft.execution.endAt) : ''}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    execution: {
                      ...current.execution,
                      endAt: event.target.value
                        ? (() => {
                            const nextDate = new Date(event.target.value);
                            return Number.isNaN(nextDate.getTime()) ? '' : nextDate.toISOString();
                          })()
                        : '',
                    },
                  }))}
                  style={inputStyle}
                />
              </label>
              <label style={{ ...fieldStyle, gridColumn: '1 / -1' }}>
                <span>次数上限（0 = 无限次）</span>
                <AmbientInput
                  type="number"
                  min={0}
                  value={draft.execution?.maxRuns ?? 3}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    execution: {
                      ...current.execution,
                      maxRuns: Math.max(0, Number.parseInt(event.target.value || '0', 10) || 0),
                    },
                  }))}
                  style={inputStyle}
                />
              </label>
            </div>
          )}

          <div style={{ display: 'flex', gap: '8px', marginTop: '16px', justifyContent: 'flex-end' }}>
            <AmbientButton type="button" onClick={() => startEditing()} disabled={busy} style={ghostButtonStyle}>
              Reset
            </AmbientButton>
            <AmbientButton type="button" onClick={submitDraft} disabled={busy} style={primaryButtonStyle}>
              {editingJob ? 'Update' : 'Create'}
            </AmbientButton>
          </div>
        </div>
      </div>
    </div>
  );
})();
}

const fieldStyle = {
  display: 'flex',
  flexDirection: 'column' as const,
  gap: '6px',
  marginTop: '12px',
  color: mobileTheme.colors.textSecondary,
  fontSize: '12px',
};

const inputStyle = {
  width: '100%',
  borderRadius: '12px',
  border: `1px solid ${mobileTheme.colors.cardBorder}`,
  background: mobileTheme.colors.card,
  color: mobileTheme.colors.textPrimary,
  padding: '10px 12px',
};

const cardStyle = {
  borderRadius: '16px',
  border: `1px solid ${mobileTheme.colors.cardBorder}`,
  background: mobileTheme.colors.card,
  padding: '12px',
};

const emptyStateStyle = {
  ...cardStyle,
  color: mobileTheme.colors.textSecondary,
  fontSize: '13px',
};

const ghostButtonStyle = {
  minHeight: '34px',
  borderRadius: '12px',
  border: `1px solid ${mobileTheme.colors.cardBorder}`,
  background: mobileTheme.colors.shellMuted,
  color: mobileTheme.colors.textPrimary,
  padding: '0 12px',
};

const primaryButtonStyle = {
  ...ghostButtonStyle,
  background: 'var(--zterm-skeu-material)',
  border: '1px solid var(--zterm-settings-accent-border)',
  color: 'var(--zterm-settings-accent)',
};

const dangerButtonStyle = {
  ...ghostButtonStyle,
  color: 'var(--zterm-settings-danger)',
  background: 'color-mix(in srgb, var(--zterm-settings-danger) 12%, var(--zterm-settings-surface))',
  border: '1px solid color-mix(in srgb, var(--zterm-settings-danger) 34%, transparent)',
};
