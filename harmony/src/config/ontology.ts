// @policy-table
// @table:objects module=zterm_harmony
export const HARMONY_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'HarmonyStageShell', idField: 'pageId', authorityStore: 'entry/src/main/ets/pages/Index.ets', derivedViews: 'ArkWebShell', owner: 'harmony_shell', stateful: true },
  { object: 'HarmonyDropEntry', idField: 'dropId', authorityStore: 'SuperHubDropBridge', derivedViews: 'HermesDropPayload', owner: 'harmony_drop', stateful: true },
]);

// @table:relations module=zterm_harmony
export const HARMONY_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'HarmonyStageShell', relation: 'serves', to: 'HarmonyDropEntry', cardinality: '0..32', direction: 'downward' },
]);
