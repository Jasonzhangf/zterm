// @table:objects module=v2_terminal
export const V2_TERMINAL_OBJECTS = Object.freeze([
  { object: "TerminalPort", idField: "channelId", authorityStore: "terminal-port.mjs", derivedViews: "TerminalFrame", owner: "terminal", stateful: true },
  { object: "V1MuxClient", idField: "connectionId", authorityStore: "v1-mux-client.mjs", derivedViews: "MuxChannel", owner: "terminal", stateful: true },
]);

// @table:relations module=v2_terminal
export const V2_TERMINAL_RELATIONS = Object.freeze([
  { from: "TerminalPort", relation: "multiplexes_via", to: "V1MuxClient", cardinality: "1..1", direction: "downward" },
]);
