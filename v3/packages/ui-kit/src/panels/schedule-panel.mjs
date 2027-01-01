/**
 * Session Schedule Sheet panel (`/v1/schedules`).
 *
 * Manages interval and one-shot scheduled commands persisted by the daemon.
 * Displays monotonic `nextFireAtMs` computed by `l1-agent-delivery::recompute_next_fire_ms`.
 */

import { badgeClass, makeButton, makeEl, makeInput, makePanelHeader } from "./shared.mjs";

export function createSchedulePanel(ctx) {
  const root = makeEl("div", "zt-panel");
  root.id = "schedule-panel";

  const refreshBtn = makeButton("Refresh", "zt-btn zt-btn-compact", "refresh-schedules-btn", () => {
    void ctx.refreshSchedules();
  });
  root.append(makePanelHeader("Session Schedules", refreshBtn));

  const kindRow = makeEl("div", "zt-row");
  let kind = "interval";
  const intervalKindBtn = makeButton("interval", "zt-btn zt-btn-compact zt-btn-toggle", "sched-kind-interval", () => {
    kind = "interval";
    updateKind();
  });
  const onceKindBtn = makeButton("once", "zt-btn zt-btn-compact zt-btn-toggle", "sched-kind-once", () => {
    kind = "once";
    updateKind();
  });
  kindRow.append(intervalKindBtn, onceKindBtn);

  const formRow = makeEl("div", "zt-row zt-row-wrap");
  const delayInput = makeInput("number", "zt-input zt-input-mono", "Interval / delay ms", "sched-ms-input", "2000");
  const textInput = makeInput("text", "zt-input zt-input-mono", "Scheduled command text", "sched-text-input");
  const createBtn = makeButton("Create", "zt-btn zt-btn-primary", "sched-create-btn", () => {
    const text = textInput.value.trim();
    const ms = Math.max(250, Number.parseInt(delayInput.value, 10) || 2000);
    if (!text) {
      ctx.setBanner("Enter scheduled command text.", true);
      return;
    }
    void ctx.createSchedule({
      sessionName: ctx.state.selectedSession,
      kind,
      intervalMs: kind === "interval" ? ms : 0,
      fireAtMs: kind === "once" ? Date.now() + ms : 0,
      text,
      sendEnter: true,
    });
    textInput.value = "";
  });
  formRow.append(delayInput, textInput, createBtn);

  const listEl = makeEl("div", "zt-list");
  listEl.id = "schedules-list";
  root.append(kindRow, formRow, listEl);

  function updateKind() {
    intervalKindBtn.setAttribute("aria-pressed", String(kind === "interval"));
    onceKindBtn.setAttribute("aria-pressed", String(kind === "once"));
  }
  updateKind();

  function render() {
    const items = ctx.state.schedules.map((sched) => {
      const id = String(sched.id ?? "");
      const enabled = Boolean(sched.enabled ?? true);
      const row = makeEl("div", "zt-host-row");
      const info = makeEl("div", "");
      info.append(
        makeEl("div", "zt-mono", `${sched.sessionName ?? "?"}: ${sched.text ?? ""}`),
        makeEl("div", "zt-micro zt-mono", `${sched.kind ?? "interval"} · nextFireAtMs=${sched.nextFireAtMs ?? 0}`),
      );
      const ctrls = makeEl("div", "zt-row");
      ctrls.append(
        makeEl("span", badgeClass(enabled ? "success" : "neutral"), enabled ? "on" : "off"),
        makeButton(enabled ? "Pause" : "Resume", "zt-btn zt-btn-compact", "", () => {
          void ctx.toggleSchedule(id);
        }),
        makeButton("Del", "zt-btn zt-btn-compact", "", () => {
          void ctx.deleteSchedule(id);
        }),
      );
      row.append(info, ctrls);
      return row;
    });
    listEl.replaceChildren(
      ...(items.length > 0 ? items : [makeEl("div", "zt-meta", "No schedules configured.")]),
    );
  }

  return Object.freeze({ element: root, render });
}
