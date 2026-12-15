// @table:objects module=v2_host_adapters
export const V2_HOST_ADAPTERS_OBJECTS = Object.freeze([
  { object: "TmuxHostProbe", idField: "socketName", authorityStore: "TmuxAdapter", derivedViews: "tmuxSessions", owner: "host_adapters", stateful: false },
  { object: "ObservedTmuxSession", idField: "stableId", authorityStore: "tmux", derivedViews: "paneSnapshot", owner: "host_adapters", stateful: true },
]);

// @table:relations module=v2_host_adapters
export const V2_HOST_ADAPTERS_RELATIONS = Object.freeze([
  { from: "TmuxHostProbe", relation: "observes", to: "ObservedTmuxSession", cardinality: "0..128", direction: "downward" },
]);
