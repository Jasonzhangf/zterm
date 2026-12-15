// @table:objects module=v2_errors
export const V2_ERRORS_OBJECTS = Object.freeze([
  { object: "TypedErrorContract", idField: "code", authorityStore: "TypedError", derivedViews: "toJSON", owner: "errors", stateful: false },
]);

// @table:relations module=v2_errors
export const V2_ERRORS_RELATIONS = Object.freeze([
  { from: "TypedErrorContract", relation: "attributes", to: "TypedErrorContract", cardinality: "0..1", direction: "forward" },
]);
