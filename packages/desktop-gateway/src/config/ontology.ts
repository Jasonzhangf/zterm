// @policy-table
// @table:objects module=desktop_gateway
export const DESKTOP_GATEWAY_OBJECTS = Object.freeze([
  { object: 'DesktopCommandGateway', idField: 'gatewayId', authorityStore: 'DesktopCommandHandler', derivedViews: 'ipc', owner: 'desktop_gateway', stateful: true },
  { object: 'DesktopCommandRegistration', idField: 'commandType', authorityStore: 'executors', derivedViews: 'catalog', owner: 'desktop_gateway', stateful: true },
  { object: 'DesktopCommandExecution', idField: 'commandId', authorityStore: 'wire', derivedViews: 'DesktopCommandResultWire', owner: 'desktop_gateway', stateful: false },
]);

// @table:relations module=desktop_gateway
export const DESKTOP_GATEWAY_RELATIONS = Object.freeze([
  { from: 'DesktopCommandGateway', relation: 'registers', to: 'DesktopCommandRegistration', cardinality: '0..128', direction: 'downward' },
  { from: 'DesktopCommandGateway', relation: 'executes', to: 'DesktopCommandExecution', cardinality: '0..*', direction: 'forward' },
]);

// @table:decisions object=DesktopCommandExecution module=desktop_gateway
export const DESKTOP_GATEWAY_DECISION_ROWS = Object.freeze([
  { validWire: false, plan: 'INVALID_COMMAND' },
  { validWire: true, positiveGeneration: false, plan: 'INVALID_GENERATION' },
  { validWire: true, positiveGeneration: true, staleGeneration: true, plan: 'STALE_GENERATION' },
  { validWire: true, positiveGeneration: true, staleGeneration: false, hasExecutor: false, plan: 'UNKNOWN_COMMAND' },
  { validWire: true, positiveGeneration: true, staleGeneration: false, hasExecutor: true, plan: 'EXECUTE' },
]);
