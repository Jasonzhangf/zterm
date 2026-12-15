export { TicketError } from './errors.ts'
export type {
  RetryDisposition,
  TicketErrorCode,
  TicketErrorOptions,
} from './errors.ts'

export type { OperationRef, WriteOperation, WriteOperationKind, WriteOperationState, Resolution, SuccessSource } from '../config/write-operation.ts'
export type { TicketBinding, TicketCategory, WorkspaceProviderBinding } from '../config/ticket-binding.ts'
export type {
  CreateTicketResult,
  ErrorRef,
  GoalTicketTopFiveObservation,
  OperationFreshness,
  OperationView,
  PendingWriteObservation,
  TicketBindingView,
  TicketFreshness,
  TicketListObservation,
  TicketObservation,
  TicketView,
  WriteOperationResult,
} from '../config/ticket-view.ts'

export type { BindingStorePort, BindingFilter, CommitWriteResult, CreateOperationResult, Lease, OperationFilter, PendingWriteScope } from '../skeleton/binding-store.ts'
export type { ProviderInstance, ProviderInstanceStatus } from '../config/provider-instance.ts'
export type { CredentialProviderPort, ProviderCredential } from '../skeleton/credential-provider.ts'
export type {
  CreateCommentRequest,
  CreateTaskRequest,
  GetTaskRequest,
  ListCommentsRequest,
  ListTasksRequest,
  UpdateTaskRequest,
  VikunjaClientPort,
  VikunjaComment,
  VikunjaRequest,
  VikunjaResult,
  VikunjaTask,
  VikunjaTaskPage,
} from '../skeleton/vikunja-client.ts'
export type {
  ActionCheck,
  DelegationCheck,
  TicketAction,
  TicketPublicReaders,
  VerifiedAuthContext,
} from '../skeleton/ticket-public-readers.ts'

export { InMemoryBindingStore } from '../skeleton/in-memory-binding-store.ts'
export { SqliteBindingStore } from '../skeleton/sqlite-binding-store.ts'
export type { SqliteBindingStoreOptions } from '../skeleton/sqlite-binding-store.ts'
export { VikunjaV2Adapter } from '../skeleton/vikunja-v2/vikunja-adapter.ts'
export { TicketService } from '../operators/ticket-service.ts'
export type {
  AppendReportInput,
  ConfirmRemoteResultInput,
  CreateTicketInput,
  GetTicketInput,
  ListTicketsInput,
  MutateTicketStateInput,
  TicketServiceOptions,
} from '../operators/ticket-service.ts'
export { createTicketComposition } from '../skeleton/ticket-runtime.ts'
export type {
  TicketComposition,
  TicketCompositionOptions,
  TicketCompositionProviderInstance,
  TicketCompositionWorkspaceProvider,
} from '../skeleton/ticket-runtime.ts'

export { TICKET_WRITE_OPERATION_TRANSITIONS, TICKET_MUTATION_PERMISSION_ROWS, TICKET_SUPERSEDE_DECISION_ROWS, isSupersedeEligible } from "../config/tables.ts"
