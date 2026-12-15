// @table:objects module=v2_status
export const V2_STATUS_OBJECTS = Object.freeze([
  { object: "SourcedObservation", idField: "observedAt", authorityStore: "observation.mjs", derivedViews: "statusProjection", owner: "status", stateful: false },
]);

// @table:relations module=v2_status
export const V2_STATUS_RELATIONS = Object.freeze([
  { from: "SourcedObservation", relation: "projects", to: "SourcedObservation", cardinality: "0..1", direction: "forward" },
]);
