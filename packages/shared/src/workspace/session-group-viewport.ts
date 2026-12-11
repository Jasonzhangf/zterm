export type SessionGroupBoundarySlotName = 'before' | 'center' | 'after';

export interface SessionGroupBoundarySlots<T> {
  before: T | null;
  center: T | null;
  after: T | null;
}

export interface SessionGroupBoundaryProjection<T> {
  slots: SessionGroupBoundarySlots<T>;
  visible: {
    before: boolean;
    after: boolean;
  };
}

const SESSION_GROUP_BOUNDARY_PROJECTION_TABLE: {
  readonly [K in SessionGroupBoundarySlotName]: <T>(
    current: SessionGroupBoundarySlots<T>,
  ) => SessionGroupBoundaryProjection<T>;
} = {
  before: (current) => ({
    slots: { before: null, center: current.before, after: current.center },
    visible: { before: false, after: true },
  }),
  after: (current) => ({
    slots: { before: current.center, center: current.after, after: null },
    visible: { before: true, after: false },
  }),
  center: (current) => ({
    slots: current,
    visible: { before: current.before !== null, after: current.after !== null },
  }),
};

export function resolveSessionGroupBoundaryProjection<T>(
  current: SessionGroupBoundarySlots<T>,
  focusSlot: SessionGroupBoundarySlotName,
): SessionGroupBoundaryProjection<T> {
  const projector = Object.prototype.hasOwnProperty.call(SESSION_GROUP_BOUNDARY_PROJECTION_TABLE, focusSlot)
    ? SESSION_GROUP_BOUNDARY_PROJECTION_TABLE[focusSlot]
    : SESSION_GROUP_BOUNDARY_PROJECTION_TABLE.center;
  return projector(current);
}

export type TerminalSessionGroupSlotName = 'top' | 'center' | 'bottom';

export interface TerminalSessionGroupSlotIds<T = string> {
  top: T | null;
  center: T | null;
  bottom: T | null;
}

export interface TerminalSessionGroupViewportProjection<T> {
  slots: TerminalSessionGroupSlotIds<T>;
  visible: {
    top: boolean;
    bottom: boolean;
  };
}

const TERMINAL_SLOT_TO_BOUNDARY_SLOT_TABLE: Readonly<
  Record<TerminalSessionGroupSlotName, SessionGroupBoundarySlotName>
> = {
  top: 'before',
  center: 'center',
  bottom: 'after',
};

export function resolveTerminalSessionGroupViewportProjection<T>(
  current: TerminalSessionGroupSlotIds<T>,
  focusSlot: TerminalSessionGroupSlotName,
): TerminalSessionGroupViewportProjection<T> {
  const boundarySlot = Object.prototype.hasOwnProperty.call(TERMINAL_SLOT_TO_BOUNDARY_SLOT_TABLE, focusSlot)
    ? TERMINAL_SLOT_TO_BOUNDARY_SLOT_TABLE[focusSlot]
    : 'center';
  const projection = resolveSessionGroupBoundaryProjection(
    { before: current.top, center: current.center, after: current.bottom },
    boundarySlot,
  );
  return {
    slots: {
      top: projection.slots.before,
      center: projection.slots.center,
      bottom: projection.slots.after,
    },
    visible: {
      top: projection.visible.before,
      bottom: projection.visible.after,
    },
  };
}

export function resolveTerminalSessionGroupViewportSlots<T>(
  current: TerminalSessionGroupSlotIds<T>,
  focusSlot: TerminalSessionGroupSlotName,
): TerminalSessionGroupSlotIds<T> {
  return resolveTerminalSessionGroupViewportProjection(current, focusSlot).slots;
}

export function resolveTerminalSessionGroupSlotReplacement<T extends string>(
  current: TerminalSessionGroupSlotIds<T>,
  sessionId: T,
  targetSlot: TerminalSessionGroupSlotName,
): TerminalSessionGroupSlotIds<T> {
  const next: TerminalSessionGroupSlotIds<T> = {
    top: current.top === sessionId ? null : current.top,
    center: current.center === sessionId ? null : current.center,
    bottom: current.bottom === sessionId ? null : current.bottom,
  };
  next[targetSlot] = sessionId;
  return next;
}
