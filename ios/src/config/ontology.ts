// @policy-table
// @table:objects module=zterm_ios
export const IOS_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'IosNativeHost', idField: 'hostId', authorityStore: 'ios-native-bridge.ts', derivedViews: 'CapacitorShell', owner: 'ios_native', stateful: true },
  { object: 'IosEventSubscription', idField: 'listenerId', authorityStore: 'subscribeEvents', derivedViews: 'RuntimeEventStream', owner: 'ios_native', stateful: true },
]);

// @table:relations module=zterm_ios
export const IOS_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'IosNativeHost', relation: 'broadcasts', to: 'IosEventSubscription', cardinality: '0..64', direction: 'downward' },
]);
