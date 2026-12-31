// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const IOS_HOST_OBJECTS = Object.freeze([
  { object: 'IosHostGateway', idField: 'hostId', authorityStore: 'IosCapacitorAdapter', derivedViews: 'IosHostContract', owner: 'ios_host', stateful: true },
  { object: 'IosDeviceLifecycle', idField: 'lifecycleId', authorityStore: 'IosDeviceLifecycleManager', derivedViews: 'foregroundState', owner: 'ios_host', stateful: true },
  { object: 'IosPermissionGrant', idField: 'permissionKey', authorityStore: 'IosPermissionsManager', derivedViews: 'permissionStatus', owner: 'ios_host', stateful: true },
  { object: 'IosImeSession', idField: 'imeId', authorityStore: 'IosImeManager', derivedViews: 'keyboardInsets', owner: 'ios_host', stateful: true },
]);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const IOS_HOST_RELATIONS = Object.freeze([
  { from: 'IosHostGateway', relation: 'manages', to: 'IosDeviceLifecycle', cardinality: '1..1', direction: 'downward' },
  { from: 'IosHostGateway', relation: 'manages', to: 'IosPermissionGrant', cardinality: '0..16', direction: 'downward' },
  { from: 'IosHostGateway', relation: 'manages', to: 'IosImeSession', cardinality: '0..1', direction: 'downward' },
]);
