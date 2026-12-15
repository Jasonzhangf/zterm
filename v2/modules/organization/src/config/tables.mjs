// @table:objects module=v2_organization
export const V2_ORGANIZATION_OBJECTS = Object.freeze([
  { object: "OrganizationWorkspace", idField: "workspaceId", authorityStore: "organization/sqlite", derivedViews: "workspaceTree", owner: "organization", stateful: true },
  { object: "OrganizationReportingEdge", idField: "memberId", authorityStore: "organization/sqlite", derivedViews: "directReports", owner: "organization", stateful: true },
]);

// @table:relations module=v2_organization
export const V2_ORGANIZATION_RELATIONS = Object.freeze([
  { from: "OrganizationWorkspace", relation: "assigns", to: "OrganizationReportingEdge", cardinality: "0..512", direction: "downward" },
]);
