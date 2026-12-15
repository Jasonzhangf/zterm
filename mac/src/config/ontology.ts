// @table:objects module=zterm_mac
export const MAC_ONTOLOGY_OBJECTS = Object.freeze([
  { object: 'MacWorkbench', idField: 'workbenchId', authorityStore: 'MacAppShell', derivedViews: 'MacPaneWorkbench', owner: 'mac_app', stateful: true },
  { object: 'PanelScreenshot', idField: 'requestId', authorityStore: 'MacPanelScreenshot.tsx', derivedViews: 'ScreenshotPreview', owner: 'mac.panel_screenshot', stateful: true },
  { object: 'MacBridgeTransport', idField: 'connectionId', authorityStore: 'bridge-transport-table.ts', derivedViews: 'BridgeStatus', owner: 'bridge-transport-table', stateful: true },
  { object: 'MacRemoteWindowStage', idField: 'stageId', authorityStore: 'MacRemoteWindowStage', derivedViews: 'StageCanvas', owner: 'mac_stage', stateful: true },
]);

// @table:relations module=zterm_mac
export const MAC_ONTOLOGY_RELATIONS = Object.freeze([
  { from: 'MacWorkbench', relation: 'captures', to: 'PanelScreenshot', cardinality: '0..16', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'connects_via', to: 'MacBridgeTransport', cardinality: '0..16', direction: 'downward' },
  { from: 'MacWorkbench', relation: 'presents', to: 'MacRemoteWindowStage', cardinality: '0..8', direction: 'downward' },
]);
