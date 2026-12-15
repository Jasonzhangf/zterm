export { BoardError } from './errors.ts'
export type { BoardErrorCode, BoardErrorOptions } from './errors.ts'

export { ManagerBoardReader } from '../operators/manager-board-reader.ts'
export type { BoardQueryInput, ManagerBoardReaderOptions } from '../operators/manager-board-reader.ts'
export { GoalsPublicAdapter } from '../skeleton/goals-public-adapter.ts'
export { OrganizationPublicAdapter } from '../skeleton/organization-public-adapter.ts'

export type {
  GoalView,
  ManagerBoardResult,
  ManagerGoalBoardSection,
  MemberStatusErrorRef,
  MemberStatusFreshness,
  MemberStatusObservation,
  MemberStatusValue,
  MemberSubjectRef,
} from '../config/board-view.ts'

export type {
  BoardAuthContext,
  BoardAuthReader,
  BoardOrganizationReader,
  GoalsPublicAdapterPort,
  ManagerScope,
  OrganizationAuthorizedManagerInput,
} from '../skeleton/board-public-readers.ts'
export type { GoalReaderPort } from '../skeleton/goal-reader.ts'
export type { TicketReaderPort } from '../skeleton/ticket-reader.ts'
export type { MemberStatusReaderPort } from '../skeleton/member-status-reader.ts'

