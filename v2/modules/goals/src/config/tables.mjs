// @table:objects module=v2_goals
export const V2_GOALS_OBJECTS = Object.freeze([
  { object: "WorkspaceGoal", idField: "goalId", authorityStore: "goals/sqlite", derivedViews: "goalSummary", owner: "goals", stateful: true },
]);

// @table:relations module=v2_goals
export const V2_GOALS_RELATIONS = Object.freeze([
  { from: "WorkspaceGoal", relation: "scopes", to: "WorkspaceGoal", cardinality: "0..256", direction: "downward" },
]);
