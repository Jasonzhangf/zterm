// @table:objects module=zterm_cli
export const CLI_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'CliProcess', idField: 'pid', authorityStore: 'main.ts', derivedViews: 'stdout', owner: 'cli', stateful: true },
  { object: 'CliSlotBinding', idField: 'slotId', authorityStore: 'slot-store.ts', derivedViews: 'slots.json', owner: 'cli', stateful: true },
  { object: 'CliAccountSession', idField: 'accountId', authorityStore: 'account-state.ts', derivedViews: 'account.json', owner: 'cli', stateful: true },
  { object: 'CliTargetResponsePolicy', idField: 'targetId', authorityStore: 'operators/cli-connection-chips.ts', derivedViews: 'CliConnection', owner: 'cli-connection', stateful: false },
  { object: 'CliMuxReadyAdmission', idField: 'attemptId', authorityStore: 'operators/cli-connection-chips.ts', derivedViews: 'CliConnection', owner: 'cli_connection_chips', stateful: false },
  { object: 'CliChannelOpenedAdmission', idField: 'channelId', authorityStore: 'operators/cli-connection-chips.ts', derivedViews: 'CliConnection', owner: 'cli_connection_chips', stateful: false },
  { object: 'CliMuxErrorDisposition', idField: 'errorId', authorityStore: 'operators/cli-connection-chips.ts', derivedViews: 'CliConnection', owner: 'cli_connection_chips', stateful: false },
  { object: 'CliViewportSession', idField: 'sessionId', authorityStore: 'terminal-session.ts', derivedViews: 'ansiViewport', owner: 'terminal-session', stateful: true },
]);

// @table:relations module=zterm_cli
export const CLI_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'CliProcess', relation: 'owns', to: 'CliSlotBinding', cardinality: '0..64', direction: 'downward' },
  { from: 'CliProcess', relation: 'owns', to: 'CliAccountSession', cardinality: '0..8', direction: 'downward' },
  { from: 'CliProcess', relation: 'decides_via', to: 'CliTargetResponsePolicy', cardinality: '1..1', direction: 'downward' },
  { from: 'CliProcess', relation: 'admits_ready', to: 'CliMuxReadyAdmission', cardinality: '0..8', direction: 'downward' },
  { from: 'CliProcess', relation: 'admits_channel', to: 'CliChannelOpenedAdmission', cardinality: '0..16', direction: 'downward' },
  { from: 'CliProcess', relation: 'routes_mux_error', to: 'CliMuxErrorDisposition', cardinality: '0..16', direction: 'downward' },
  { from: 'CliProcess', relation: 'streams', to: 'CliViewportSession', cardinality: '0..16', direction: 'downward' },
]);
