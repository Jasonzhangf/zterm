// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const IOS_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'IosNativeHost', idField: 'hostId', authorityStore: 'ios-native-bridge.ts', derivedViews: 'CapacitorShell', owner: 'ios_native', stateful: true },
  { object: 'IosEventSubscription', idField: 'listenerId', authorityStore: 'subscribeEvents', derivedViews: 'RuntimeEventStream', owner: 'ios_native', stateful: true },
]);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const IOS_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'IosNativeHost', relation: 'broadcasts', to: 'IosEventSubscription', cardinality: '0..64', direction: 'downward' },
]);
