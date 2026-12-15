// @table:objects module=zterm_cli
export const CLI_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'CliProcess', idField: 'pid', authorityStore: 'main.ts', derivedViews: 'stdout', owner: 'cli', stateful: true },
  { object: 'CliSlotBinding', idField: 'slotId', authorityStore: 'slot-store.ts', derivedViews: 'slots.json', owner: 'cli', stateful: true },
  { object: 'CliAccountSession', idField: 'accountId', authorityStore: 'account-state.ts', derivedViews: 'account.json', owner: 'cli', stateful: true },
  { object: 'CliTargetResponsePolicy', idField: 'targetId', authorityStore: 'operators/cli-connection-chips.ts', derivedViews: 'CliConnection', owner: 'cli-connection', stateful: false },
  { object: 'CliMuxReadyAdmission', idField: 'attemptId', authorityStore: 'operators/cli-connection-chips.ts', derivedViews: 'CliConnection', owner: 'cli_connection_chips', stateful: false },
  { object: 'CliChannelOpenedAdmission', idField: 'channelId', authorityStore: 'operators/cli-connection-chips.ts', derivedViews: 'CliConnection', owner: 'cli_connection_chips', stateful: false },
  { object: 'CliMuxErrorDisposition', idField: 'errorId', authorityStore: 'operators/cli-connection-chips.ts', derivedViews: 'CliConnection', owner: 'cli_connection_chips', stateful: false },
  { object: 'CliViewportSession', idField: 'sessionId', authorityStore: 'terminal-session.ts', derivedViews: 'ansiViewport', owner: 'terminal-session', stateful: true },
  { object: 'CliMirrorEffectiveBoundsPolicy', idField: 'sessionId', authorityStore: 'operators/cli-mirror-consumer-chips.ts', derivedViews: 'MirrorConsumer', owner: 'cli_mirror_consumer_chips', stateful: false },
  { object: 'CliMirrorVisibleRequestRoute', idField: 'sessionId', authorityStore: 'operators/cli-mirror-consumer-chips.ts', derivedViews: 'MirrorConsumer', owner: 'cli_mirror_consumer_chips', stateful: false },
  { object: 'CliMirrorHeadEpochTransition', idField: 'sessionId', authorityStore: 'operators/cli-mirror-consumer-chips.ts', derivedViews: 'MirrorConsumer', owner: 'cli_mirror_consumer_chips', stateful: false },
  { object: 'CliMirrorFrameRejectionPolicy', idField: 'sessionId', authorityStore: 'operators/cli-mirror-consumer-chips.ts', derivedViews: 'MirrorConsumer', owner: 'cli_mirror_consumer_chips', stateful: false },
  { object: 'CliSyncPublishFileDeltaPolicy', idField: 'relPath', authorityStore: 'operators/cli-sync-chips.ts', derivedViews: 'CliSyncCommand', owner: 'cli_sync_chips', stateful: false },
  { object: 'CliSyncPullFileDispositionPolicy', idField: 'relPath', authorityStore: 'operators/cli-sync-chips.ts', derivedViews: 'CliSyncCommand', owner: 'cli_sync_chips', stateful: false },
  { object: 'CliSyncPullPrunePolicy', idField: 'relPath', authorityStore: 'operators/cli-sync-chips.ts', derivedViews: 'CliSyncCommand', owner: 'cli_sync_chips', stateful: false },
  { object: 'CliSyncOsSchedulerBackendPolicy', idField: 'bindingId', authorityStore: 'operators/cli-sync-chips.ts', derivedViews: 'CliSyncCommand', owner: 'cli_sync_chips', stateful: false },
]);

// @table:relations module=zterm_cli
export const CLI_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'CliProcess', relation: 'owns', to: 'CliSlotBinding', cardinality: '0..64', direction: 'downward' },
  { from: 'CliProcess', relation: 'owns', to: 'CliAccountSession', cardinality: '0..8', direction: 'downward' },
  { from: 'CliProcess', relation: 'decides_via', to: 'CliTargetResponsePolicy', cardinality: '1..1', direction: 'downward' },
  { from: 'CliProcess', relation: 'admits_ready', to: 'CliMuxReadyAdmission', cardinality: '0..8', direction: 'downward' },
  { from: 'CliProcess', relation: 'admits_channel', to: 'CliChannelOpenedAdmission', cardinality: '0..16', direction: 'downward' },
  { from: 'CliProcess', relation: 'routes_mux_error', to: 'CliMuxErrorDisposition', cardinality: '0..16', direction: 'downward' },
  { from: 'CliProcess', relation: 'streams', to: 'CliViewportSession', cardinality: '0..16', direction: 'downward' },
  { from: 'CliViewportSession', relation: 'resolves_bounds_via', to: 'CliMirrorEffectiveBoundsPolicy', cardinality: '1..1', direction: 'downward' },
  { from: 'CliViewportSession', relation: 'routes_visible_request_via', to: 'CliMirrorVisibleRequestRoute', cardinality: '0..1', direction: 'downward' },
  { from: 'CliViewportSession', relation: 'transitions_head_epoch_via', to: 'CliMirrorHeadEpochTransition', cardinality: '0..16', direction: 'downward' },
  { from: 'CliViewportSession', relation: 'disposes_frame_rejection_via', to: 'CliMirrorFrameRejectionPolicy', cardinality: '0..64', direction: 'downward' },
  { from: 'CliProcess', relation: 'computes_publish_delta_via', to: 'CliSyncPublishFileDeltaPolicy', cardinality: '0..4096', direction: 'downward' },
  { from: 'CliProcess', relation: 'disposes_pull_entry_via', to: 'CliSyncPullFileDispositionPolicy', cardinality: '0..4096', direction: 'downward' },
  { from: 'CliProcess', relation: 'prunes_pull_entry_via', to: 'CliSyncPullPrunePolicy', cardinality: '0..4096', direction: 'downward' },
  { from: 'CliProcess', relation: 'selects_scheduler_backend_via', to: 'CliSyncOsSchedulerBackendPolicy', cardinality: '0..64', direction: 'downward' },
]);
