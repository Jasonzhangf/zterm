// @table:objects module=stream_boundary
export const STREAM_BOUNDARY_OBJECTS = Object.freeze([
  { object: 'DataStreamGateway', idField: 'gatewayId', authorityStore: 'DataStreamGateway', derivedViews: 'channels', owner: 'stream_boundary', stateful: true },
  { object: 'DataStreamChannel', idField: 'channelId', authorityStore: 'channels', derivedViews: 'DataStreamHandle', owner: 'stream_boundary', stateful: true },
]);

// @table:relations module=stream_boundary
export const STREAM_BOUNDARY_RELATIONS = Object.freeze([
  { from: 'DataStreamGateway', relation: 'owns', to: 'DataStreamChannel', cardinality: '0..128', direction: 'downward' },
]);

// @table:decisions object=DataStreamChannel module=stream_boundary
export const STREAM_OPEN_DECISION_ROWS = Object.freeze([
  { nonEmptyId: false, plan: 'EMPTY_CHANNEL_ID' },
  { nonEmptyId: true, supportedMode: false, plan: 'UNSUPPORTED_MODE' },
  { nonEmptyId: true, supportedMode: true, alreadyOpen: true, plan: 'DUPLICATE_CHANNEL' },
  { nonEmptyId: true, supportedMode: true, alreadyOpen: false, plan: 'ADMIT' },
]);
