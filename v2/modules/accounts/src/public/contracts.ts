export { AccountsError } from './errors.ts'
export type { AccountsErrorCode } from './errors.ts'

export type { AccountRef, AuthContext, AccountRecord } from '../config/accounts.ts'
export { ALL_WORKSPACES } from '../config/authorization.ts'
export type {
  AccountAuthorizationGrant,
  WorkspaceAuthorizationContext,
} from '../config/authorization.ts'
export type {
  AccountMemberIdentityBinding,
  RevokeMemberIdentityStoreInput,
  SetMemberIdentityStoreInput,
} from '../config/member-identity.ts'
export type { LoginSessionRecord } from '../config/login-sessions.ts'
export type { MachineRef, MachineRecord } from '../config/machines.ts'

export type { AccountStore } from '../skeleton/account-store.ts'
export type { AccountAuthorizationStore } from '../skeleton/account-authorization-store.ts'
export type { RelayAuthPort, RelayAuthSession, RelayRegistration } from '../skeleton/relay-authority.ts'
export type {
  AccountDirectoryPort,
  RelayAccountDirectory,
  RelayDirectoryDevice,
} from '../skeleton/account-directory.ts'
export type {
  MemberIdentityDirectoryMember,
  MemberIdentityDirectoryPort,
} from '../skeleton/member-identity-directory.ts'
export type {
  MachineIdentity,
  MachineProof,
  MachineRegistrationPort,
  MachineRevocation,
  MachineSummary,
} from '../skeleton/machine-registration.ts'

export { AuthService } from '../operators/auth-service.ts'
export type { RegisterResult, LoginResult, LogoutResult } from '../operators/auth-service.ts'
export {
  WorkspaceAuthorization,
  createWorkspaceAuthorization,
} from '../operators/workspace-authorization.ts'
export type {
  BindCreatedWorkspaceInput,
  WorkspaceAuthorizationOptions,
} from '../operators/workspace-authorization.ts'
export { MachineService } from '../operators/machine-service.ts'
export type {
  EnrollMachineInput,
  VerifyMachinePossessionInput,
  RevokeMachineInput,
} from '../operators/machine-service.ts'
export {
  AccountsAuthorizationAdapter,
  createAccountsAuthorizationPort,
} from '../operators/accounts-authorization.ts'
export {
  createAccountsAuthorityRuntime,
} from '../operators/accounts-authority-runtime.ts'
export {
  MemberIdentityService,
  createMemberIdentityService,
} from '../operators/member-identity.ts'
export type {
  MemberIdentityServiceOptions,
  ResolveWorkspaceActorInput,
  ResolvedWorkspaceActor,
  RevokeMemberIdentityInput,
  SetMemberIdentityInput,
} from '../operators/member-identity.ts'
export type {
  AccountsAuthorizationOptions,
  AccountsAuthorizationPort,
  AccountsLinkKind,
  AccountsTraversalPath,
  AuthorizedMachineLink,
  MachineAuthorizationCapabilities,
  MachineAuthorizationRoute,
  MachineAuthorizationSettings,
  MachineAuthorizationTarget,
  MachineRouteSource,
} from '../operators/accounts-authorization.ts'
export { V1RelayAdapter } from '../skeleton/v1-relay.ts'
export { createFileAccountAuthorizationStore } from '../skeleton/file-account-authorization-store.ts'

// TEST DOUBLE only: not authority. Formal consumers must use V1RelayAdapter.
export { InMemoryAccountStore } from '../skeleton/in-memory-account-store.ts'

export { ACCOUNT_AUTHORITY_PERMISSIONS, RELAY_HTTP_DECISION_ROWS, decideRelayHttpCategory } from "../config/tables.ts"
