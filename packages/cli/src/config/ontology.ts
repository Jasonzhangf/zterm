// @table:objects module=zterm_cli
export const CLI_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'CliProcess', idField: 'pid', authorityStore: 'main.ts', derivedViews: 'stdout', owner: 'cli', stateful: true },
  { object: 'CliSlotBinding', idField: 'slotId', authorityStore: 'slot-store.ts', derivedViews: 'slots.json', owner: 'cli', stateful: true },
  { object: 'CliAccountSession', idField: 'accountId', authorityStore: 'account-state.ts', derivedViews: 'account.json', owner: 'cli', stateful: true },
  { object: 'CliTargetResponsePolicy', idField: 'targetId', authorityStore: 'connection.ts', derivedViews: 'CliConnection', owner: 'cli-connection', stateful: false },
  { object: 'CliViewportSession', idField: 'sessionId', authorityStore: 'terminal-session.ts', derivedViews: 'ansiViewport', owner: 'terminal-session', stateful: true },
]);

// @table:relations module=zterm_cli
export const CLI_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'CliProcess', relation: 'owns', to: 'CliSlotBinding', cardinality: '0..64', direction: 'downward' },
  { from: 'CliProcess', relation: 'owns', to: 'CliAccountSession', cardinality: '0..8', direction: 'downward' },
  { from: 'CliProcess', relation: 'decides_via', to: 'CliTargetResponsePolicy', cardinality: '1..1', direction: 'downward' },
  { from: 'CliProcess', relation: 'streams', to: 'CliViewportSession', cardinality: '0..16', direction: 'downward' },
]);
