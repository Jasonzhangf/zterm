// @policy-table
// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const HARMONY_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'HarmonyStageShell', idField: 'pageId', authorityStore: 'entry/src/main/ets/pages/Index.ets', derivedViews: 'ArkWebShell', owner: 'harmony_shell', stateful: true },
  { object: 'HarmonyDropEntry', idField: 'dropId', authorityStore: 'SuperHubDropBridge', derivedViews: 'HermesDropPayload', owner: 'harmony_drop', stateful: true },
]);

// Derived projection (canonical ontology: rust/crates/zterm-protocol/src/ontology_objects.rs)
export const HARMONY_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'HarmonyStageShell', relation: 'serves', to: 'HarmonyDropEntry', cardinality: '0..32', direction: 'downward' },
]);
