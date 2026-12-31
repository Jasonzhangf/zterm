// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const RUNTIME_CONTRACT_OBJECTS = Object.freeze([
  { object: 'RuntimeContractBoundary', idField: 'packageId', authorityStore: 'memory', derivedViews: 'contracts', owner: 'runtime_contracts', stateful: false },
  { object: 'ControlCommandEnvelope', idField: 'commandId', authorityStore: 'wire', derivedViews: 'controlOutcome', owner: 'control_plane', stateful: false },
  { object: 'DataPlaneEnvelope', idField: 'channelId', authorityStore: 'wire', derivedViews: 'dataStream', owner: 'data_plane', stateful: true },
  { object: 'CompositeChipCircuit', idField: 'id', authorityStore: 'DAGPipe', derivedViews: 'inspect', owner: 'chip_compiler', stateful: false },
]);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const RUNTIME_CONTRACT_RELATIONS = Object.freeze([
  { from: 'RuntimeContractBoundary', relation: 'defines', to: 'ControlCommandEnvelope', cardinality: '0..*', direction: 'downward' },
  { from: 'RuntimeContractBoundary', relation: 'defines', to: 'DataPlaneEnvelope', cardinality: '0..*', direction: 'downward' },
  { from: 'RuntimeContractBoundary', relation: 'compiles', to: 'CompositeChipCircuit', cardinality: '1..*', direction: 'forward' },
]);
