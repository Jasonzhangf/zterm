// @policy-table
import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  DagpipeCompileResult,
  DagpipeInspectionResult,
  DagpipeResult,
} from './dagpipe-types';

interface DagpipeCoreNativePlugin {
  inspectDagpipe(): Promise<{ method: 'inspectDagpipe'; json: string }>;
  compilePhase0(): Promise<{ method: 'compilePhase0'; json: string }>;
  compileAllDagpipePhases(): Promise<{ method: 'compileAllDagpipePhases'; json: string }>;
  runPhase2Relay(options: { inputJson: string }): Promise<{ method: 'runPhase2Relay'; json: string }>;
  runPhase2DaemonConnection(options: { inputJson: string }): Promise<{ method: 'runPhase2DaemonConnection'; json: string }>;
  runPhase3Upload(options: { inputJson: string }): Promise<{ method: 'runPhase3Upload'; json: string }>;
  runPhase3Attachment(options: { inputJson: string }): Promise<{ method: 'runPhase3Attachment'; json: string }>;
  runPhase3Screenshot(options: { inputJson: string }): Promise<{ method: 'runPhase3Screenshot'; json: string }>;
  runPhase4RemoteWindow(options: { inputJson: string }): Promise<{ method: 'runPhase4RemoteWindow'; json: string }>;
  runPhase5ShellLifecycle(options: { inputJson: string }): Promise<{ method: 'runPhase5ShellLifecycle'; json: string }>;
  runPhase5PreviewLattice(options: { inputJson: string }): Promise<{ method: 'runPhase5PreviewLattice'; json: string }>;
  runPhase6Composition(options: { inputJson: string }): Promise<{ method: 'runPhase6Composition'; json: string }>;
  runPhase6Control(options: { inputJson: string }): Promise<{ method: 'runPhase6Control'; json: string }>;
  runPhase6ConfigExport(options: { inputJson: string }): Promise<{ method: 'runPhase6ConfigExport'; json: string }>;
  runPhase6ConfigImport(options: { inputJson: string }): Promise<{ method: 'runPhase6ConfigImport'; json: string }>;
  runPhase7Release(options: { inputJson: string }): Promise<{ method: 'runPhase7Release'; json: string }>;
  runPhase7Update(options: { inputJson: string }): Promise<{ method: 'runPhase7Update'; json: string }>;
  runPhase7Debug(options: { inputJson: string }): Promise<{ method: 'runPhase7Debug'; json: string }>;
}

const DagpipeCore = registerPlugin<DagpipeCoreNativePlugin>('DagpipeCore');

export function isDagpipeNativeCapable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

function parseResult(method: keyof DagpipeCoreNativePlugin, raw: string): DagpipeResult {
const parsed = JSON.parse(raw) as DagpipeResult;
return (!parsed.ok) ? (() => {
    throw new Error(`${String(method)} failed: ${'error' in parsed ? parsed.error : 'unknown'}`);
  })() : (() => {
return parsed;
})();
}

export async function inspectDagpipeNative(): Promise<DagpipeInspectionResult> {
const parsed = JSON.parse((await DagpipeCore.inspectDagpipe()).json) as DagpipeInspectionResult;
return (!parsed.ok) ? (() => {
    throw new Error(`inspectDagpipe failed: ${parsed.error ?? 'unknown'}`);
  })() : (async () => {
return parsed;
})();
}

export async function compileDagpipePhase0(): Promise<DagpipeCompileResult> {
  return JSON.parse((await DagpipeCore.compilePhase0()).json) as DagpipeCompileResult;
}

export async function compileDagpipeAllPhases(): Promise<DagpipeCompileResult> {
  return JSON.parse(
    (await DagpipeCore.compileAllDagpipePhases()).json,
  ) as DagpipeCompileResult;
}

export async function runDagpipePhase2Relay(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase2Relay',
    (await DagpipeCore.runPhase2Relay({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase2DaemonConnection(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase2DaemonConnection',
    (await DagpipeCore.runPhase2DaemonConnection({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase3Upload(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase3Upload',
    (await DagpipeCore.runPhase3Upload({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase3Attachment(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase3Attachment',
    (await DagpipeCore.runPhase3Attachment({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase3Screenshot(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase3Screenshot',
    (await DagpipeCore.runPhase3Screenshot({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase4RemoteWindow(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase4RemoteWindow',
    (await DagpipeCore.runPhase4RemoteWindow({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase5ShellLifecycle(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase5ShellLifecycle',
    (await DagpipeCore.runPhase5ShellLifecycle({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase5PreviewLattice(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase5PreviewLattice',
    (await DagpipeCore.runPhase5PreviewLattice({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase6Composition(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase6Composition',
    (await DagpipeCore.runPhase6Composition({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase6Control(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase6Control',
    (await DagpipeCore.runPhase6Control({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase6ConfigExport(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase6ConfigExport',
    (await DagpipeCore.runPhase6ConfigExport({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase6ConfigImport(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase6ConfigImport',
    (await DagpipeCore.runPhase6ConfigImport({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase7Release(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase7Release',
    (await DagpipeCore.runPhase7Release({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase7Update(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase7Update',
    (await DagpipeCore.runPhase7Update({ inputJson: JSON.stringify(input) })).json,
  );
}

export async function runDagpipePhase7Debug(input: Record<string, unknown>): Promise<DagpipeResult> {
  return parseResult(
    'runPhase7Debug',
    (await DagpipeCore.runPhase7Debug({ inputJson: JSON.stringify(input) })).json,
  );
}
