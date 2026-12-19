import { describe, expect, it } from 'vitest';
import {
  compileAllDagpipePhases,
  compilePhase0,
  compilePhase2,
  compilePhase3,
  compilePhase4,
  compilePhase5,
  compilePhase6,
  compilePhase7,
  inspectDagpipe,
  runPhase2DaemonConnection,
  runPhase2Relay,
  runPhase3Attachment,
  runPhase3Screenshot,
  runPhase3Upload,
  runPhase4RemoteWindow,
  runPhase5PreviewLattice,
  runPhase5ShellLifecycle,
  runPhase6Composition,
  runPhase6ConfigExport,
  runPhase6ConfigImport,
  runPhase6Control,
  runPhase7Debug,
  runPhase7Release,
  runPhase7Update,
} from './dagpipe-bridge';

describe('dagpipe native bridge (post-ablation active gates & 4-slot chips)', () => {
  it('exposes live Ontology, 15 active Catalog operations, and 4-slot CompositeChip inspection via inspectDagpipe', () => {
    const inspected = inspectDagpipe();
    expect(inspected.ok).toBe(true);
    expect(inspected.commands).toHaveLength(15);
    expect(inspected.objects?.length ?? 0).toBeGreaterThanOrEqual(169);
    expect(inspected.relations?.length ?? 0).toBeGreaterThanOrEqual(168);
    expect(inspected.graphs).toHaveLength(20);
    expect(inspected.seseGraphs).toHaveLength(15);
    expect(Array.isArray(inspected.execution?.['android.input_dispatch.chips'])).toBe(true);
    expect(Array.isArray(inspected.execution?.['android.control_command.chips'])).toBe(true);
    expect(Array.isArray(inspected.execution?.['android.config_export.chips'])).toBe(true);
    expect(Array.isArray(inspected.execution?.['android.config_import.chips'])).toBe(true);
  });

  it('compiles all 15 active DAGpipe phases via compilePhase0 / compileAllDagpipePhases', () => {
    const all = compileAllDagpipePhases();
    expect(all.ok).toBe(true);
    expect(all.graphs).toHaveLength(15);
    expect(compilePhase0()).toEqual(all);
    expect(compilePhase2().graphs).toEqual([
      'relay.account_peer_route@0.1',
      'daemon.connection_channel_catalog@0.1',
    ]);
    expect(compilePhase3().graphs).toEqual([
      'daemon.file_transfer_upload@0.1',
      'daemon.attachment_delivery@0.1',
      'terminal.remote_screenshot@0.1',
    ]);
    expect(compilePhase4().graphs).toEqual(['remote.window_stream_overlay@0.1']);
    expect(compilePhase5().graphs).toHaveLength(2);
    expect(compilePhase6().graphs).toHaveLength(4);
    expect(compilePhase7().graphs).toHaveLength(3);
  });

  it('routes remote window overlay projections through native core', () => {
    const result = runPhase4RemoteWindow({
      execution_id: 'bridge-phase4-stream',
      attempt_id: '1',
      inputs: {
        'arc.catalog_request': {
          requestId: 'c1',
          windows: [{ id: 'w1', name: 'Terminal' }],
        },
        'arc.stream_start_intent': { requestId: 's1', targetId: 'w1' },
        'arc.touch_action': { kind: 'tap', x: 10, y: 20 },
        'arc.quality_intent': { targetId: 'w1', mode: 'balanced' },
        'arc.stream_policy': { allowStream: true, allowQuality: true, fps: 30 },
      },
    });
    const outputs = (result as { outputs: Record<string, { state: string }> }).outputs;
    expect(outputs['arc.overlay_directory'].state).toBe('ready');
    expect(outputs['arc.overlay_projection'].state).toBe('projected');
    expect(outputs['arc.input_result'].state).toBe('injected');
  });

  it('rejects remote window quality when stream policy denies quality', () => {
    expect(() => runPhase4RemoteWindow({
      execution_id: 'bridge-phase4-quality-denied',
      attempt_id: '1',
      inputs: {
        'arc.catalog_request': {
          requestId: 'c1',
          windows: [{ id: 'w1', name: 'Terminal' }],
        },
        'arc.stream_start_intent': { requestId: 's1', targetId: 'w1' },
        'arc.touch_action': { kind: 'tap', x: 10, y: 20 },
        'arc.quality_intent': { targetId: 'w1', mode: 'quality' },
        'arc.stream_policy': { allowStream: true, allowQuality: false, fps: 30 },
      },
    })).toThrow(/remote window quality denied by policy/);
  });

  it('routes Phase5 shell lifecycle projections through native core', () => {
    const result = runPhase5ShellLifecycle({
      execution_id: 'bridge-phase5-shell',
      attempt_id: '1',
      inputs: {
        'arc.open_tab_intent': { sessionId: 's1' },
        'arc.shell_state': { visible: true },
      },
    });
    const outputs = (result as { outputs: Record<string, { state: string }> }).outputs;
    expect(outputs['arc.shell_projection'].state).toBe('projected');
    expect(outputs['arc.quickbar_projection'].state).toBe('projected');
    expect(outputs['arc.copy_projection'].state).toBe('projected');
    expect(outputs['arc.keyboard_lift'].state).toBe('projected');
  });

  it('routes Phase5 preview lattice select and pan without forced join', () => {
    const result = runPhase5PreviewLattice({
      execution_id: 'bridge-phase5-preview',
      attempt_id: '1',
      inputs: {
        'arc.preview_open_intent': {
          sessionId: 's1',
          cells: [{ cellId: 'c1', sessionId: 's1' }],
        },
        'arc.preview_select': {},
        'arc.focus_pan': { direction: 'right' },
      },
    });
    const outputs = (result as { outputs: Record<string, { state: string }> }).outputs;
    expect(outputs['arc.focus_selection'].state).toBe('skipped');
    expect(outputs['arc.focus_panned'].state).toBe('applied');
  });

  it('routes Phase6 composition, control, and config through native core', () => {
    const composition = runPhase6Composition({
      execution_id: 'bridge-phase6-composition',
      attempt_id: '1',
      inputs: {
        'arc.composition_request': { runtimeId: 'rt-1', ports: ['debug'] },
        'arc.plugin_manifest': {
          pluginId: 'p1',
          capabilities: ['quickbar'],
          uiSlots: ['terminal.quickbar'],
        },
      },
    });
    expect(
      (composition as { outputs: Record<string, { state: string }> })
        .outputs['arc.activated_plugins'].state,
    ).toBe('active');

    const control = runPhase6Control({
      execution_id: 'bridge-phase6-control',
      attempt_id: '1',
      inputs: {
        'arc.control_request': { commandId: 'cmd-1', owner: 'settings' },
        'arc.control_policy': { allowControl: true },
      },
    });
    expect(
      (control as { outputs: Record<string, { state: string }> })
        .outputs['arc.control_result'].state,
    ).toBe('completed');

    const configExport = runPhase6ConfigExport({
      execution_id: 'bridge-phase6-config',
      attempt_id: '1',
      inputs: {
        'arc.config_export_request': { configId: 'cfg-1' },
      },
    });
    expect(
      (configExport as { outputs: Record<string, { state: string }> })
        .outputs['arc.exported_config'].state,
    ).toBe('exported');

    const configImport = runPhase6ConfigImport({
      execution_id: 'bridge-phase6-config-import',
      attempt_id: '1',
      inputs: {
        'arc.config_import_request': { configId: 'cfg-1' },
      },
    });
    expect(
      (configImport as { outputs: Record<string, { state: string }> })
        .outputs['arc.import_result'].state,
    ).toBe('imported');
  });

  it('routes Phase7 release/update/debug through native core', () => {
    const release = runPhase7Release({
      execution_id: 'bridge-phase7-release',
      attempt_id: '1',
      inputs: {
        'arc.build_artifact': { name: 'zterm-daemon', sha256: 'abc123' },
        'arc.release_policy': { expectedSha256: 'abc123' },
      },
    });
    expect(
      (release as { outputs: Record<string, { state: string }> })
        .outputs['arc.runtime_started'].state,
    ).toBe('started');

    const update = runPhase7Update({
      execution_id: 'bridge-phase7-update',
      attempt_id: '1',
      inputs: {
        'arc.update_check': { version: '0.1.4', sha256: 'def456' },
        'arc.update_policy': { allowUpdate: true },
      },
    });
    expect(
      (update as { outputs: Record<string, { state: string }> })
        .outputs['arc.client_update_installed'].state,
    ).toBe('installed');

    const debug = runPhase7Debug({
      execution_id: 'bridge-phase7-debug',
      attempt_id: '1',
      inputs: {
        'arc.debug_sample_request': { sample: 'trace-1' },
        'arc.debug_policy': { allowDebug: true },
      },
    });
    expect(
      (debug as { outputs: Record<string, { state: string }> })
        .outputs['arc.debug_export'].state,
    ).toBe('exported');
  });


  it('routes Phase3 active upload, attachment, and screenshot gates through native core', () => {
    const upload = runPhase3Upload({
      execution_id: 'bridge-phase3-upload',
      attempt_id: '1',
      inputs: {
        'arc.upload_intent': { uploadId: 'up-1', segmentIndex: 7, totalChunks: 8 },
        'arc.transfer_policy': { allowUpload: true },
      },
    });
    expect(
      (upload as { outputs: Record<string, { complete: boolean }> })
        .outputs['arc.upload_complete'].complete,
    ).toBe(true);

    const attachment = runPhase3Attachment({
      execution_id: 'bridge-phase3-attachment',
      attempt_id: '1',
      inputs: {
        'arc.attachment_delivery_request': {
          attachmentId: 'att_12345678-1234-1234-1234-123456789abc',
          targetDeviceId: 'dev-1',
        },
        'arc.attachment_policy': { allowDelivery: true },
      },
    });
    expect(
      (attachment as { outputs: Record<string, { state: string }> })
        .outputs['arc.attachment_delivery_result'].state,
    ).toBe('published');

    const screenshot = runPhase3Screenshot({
      execution_id: 'bridge-phase3-screenshot',
      attempt_id: '1',
      inputs: {
        'arc.screenshot_request': { sessionId: 'sess-1' },
        'arc.screenshot_permission': { allowScreenshot: true },
      },
    });
    expect(
      (screenshot as { outputs: Record<string, { state: string }> })
        .outputs['arc.screenshot_result'].state,
    ).toBe('ready');
  });

  it('routes relay login to a resume plan through the native core', () => {
    const result = runPhase2Relay({
      execution_id: 'bridge-phase2-relay',
      attempt_id: '1',
      inputs: {
        'arc.account_credentials': { accountId: 'u1', authToken: 'tok' },
        'arc.relay_settings': { relayEnabled: true },
        'arc.device_capabilities': {
          deviceId: 'device-a',
          platform: 'android',
          routes: ['relay'],
        },
        'arc.route_policy': { pathPriority: ['relay'] },
      },
    });
    const resume = (result as { outputs: Record<string, { state: string; action: string }> })
      .outputs['arc.resume_plan'];
    expect(resume.state).toBe('ready');
    expect(resume.action).toBe('resume');
  });

  it('builds daemon connection catalog and idle facts', () => {
    const result = runPhase2DaemonConnection({
      execution_id: 'bridge-phase2-daemon',
      attempt_id: '1',
      inputs: {
        'arc.physical_connection': {
          connectionId: 'conn-1',
          channels: [{ channelId: 's1', sessionName: 's1' }],
        },
        'arc.mux_capabilities': { muxEnabled: true },
        'arc.session_catalog_request': { sessionNames: [{ sessionId: 's1' }] },
        'arc.idle_facts_request': {},
        'arc.channel_removal_request': { removedChannelId: 's1' },
      },
    });
    const catalog = (result as { outputs: Record<string, { state: string }> })
      .outputs['arc.session_catalog'];
    const idle = (result as { outputs: Record<string, { state: string }> })
      .outputs['arc.idle_facts'];
    expect(catalog.state).toBe('ready');
    expect(idle.state).toBe('published');
  });

});
