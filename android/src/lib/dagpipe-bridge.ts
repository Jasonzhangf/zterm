import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  DagpipeCompileResult,
  DagpipeInspectionResult,
  DagpipeResult,
} from './dagpipe-types';
export type {
  DagpipeCompileResult,
  DagpipeInspectionResult,
  DagpipeResult,
  DagpipeResultError,
  DagpipeResultOk,
} from './dagpipe-types';
import { fileURLToPath } from 'node:url';

const require = createRequire(typeof __filename !== 'undefined' ? __filename : import.meta.url);

interface DagpipeNativeModule {
  inspectDagpipe: () => string;
  compilePhase0: () => string;
  compileAllDagpipePhases: () => string;
  compilePhase2: () => string;
  compilePhase3: () => string;
  compilePhase4: () => string;
  compilePhase5: () => string;
  compilePhase6: () => string;
  compilePhase7: () => string;
  runPhase2Relay: (inputJson: string) => string;
  runPhase2DaemonConnection: (inputJson: string) => string;
  runPhase3Upload: (inputJson: string) => string;
  runPhase3Attachment: (inputJson: string) => string;
  runPhase3Screenshot: (inputJson: string) => string;
  runPhase4RemoteWindow: (inputJson: string) => string;
  runPhase5ShellLifecycle: (inputJson: string) => string;
  runPhase5PreviewLattice: (inputJson: string) => string;
  runPhase6Composition: (inputJson: string) => string;
  runPhase6Control: (inputJson: string) => string;
  runPhase6ConfigExport: (inputJson: string) => string;
  runPhase6ConfigImport: (inputJson: string) => string;
  runPhase7Release: (inputJson: string) => string;
  runPhase7Update: (inputJson: string) => string;
  runPhase7Debug: (inputJson: string) => string;
}

function sourceIndexNode() {
  const here = typeof __dirname !== 'undefined'
    ? __dirname
    : fileURLToPath(new URL('.', import.meta.url));
  return join(here, '..', '..', 'native', 'dagpipe', 'index.node');
}

function runtimeIndexNode() {
  return join(process.cwd(), 'dagpipe.node');
}

function cwdNativeIndexNode() {
  return join(process.cwd(), 'native', 'dagpipe', 'index.node');
}

function loadDagpipeNative(): DagpipeNativeModule {
  const candidates = [
    process.env.ZTERM_DAGPIPE_NATIVE,
    sourceIndexNode(),
    cwdNativeIndexNode(),
    runtimeIndexNode(),
  ].filter((value): value is string => Boolean(value));
  const selected = candidates.find((candidate) => existsSync(candidate));
  if (!selected) {
    throw new Error(
      `zterm-dagpipe native module missing; expected one of: ${candidates.join(', ')}`,
    );
  }
  return require(selected) as DagpipeNativeModule;
}

function cached(): DagpipeNativeModule {
  return loadDagpipeNative();
}

export function inspectDagpipe(): DagpipeInspectionResult {
  const parsed = JSON.parse(cached().inspectDagpipe()) as DagpipeInspectionResult;
  if (!parsed.ok) {
    throw new Error(parsed.error ?? 'inspectDagpipe failed');
  }
  return parsed;
}

export function compilePhase0(): DagpipeCompileResult {
  return JSON.parse(cached().compilePhase0()) as DagpipeCompileResult;
}

export function compileAllDagpipePhases(): DagpipeCompileResult {
  return JSON.parse(cached().compileAllDagpipePhases()) as DagpipeCompileResult;
}

export function compilePhase2(): DagpipeCompileResult {
  return JSON.parse(cached().compilePhase2()) as DagpipeCompileResult;
}

export function compilePhase3(): DagpipeCompileResult {
  return JSON.parse(cached().compilePhase3()) as DagpipeCompileResult;
}

export function compilePhase4(): DagpipeCompileResult {
  return JSON.parse(cached().compilePhase4()) as DagpipeCompileResult;
}

export function compilePhase5(): DagpipeCompileResult {
  return JSON.parse(cached().compilePhase5()) as DagpipeCompileResult;
}

export function compilePhase6(): DagpipeCompileResult {
  return JSON.parse(cached().compilePhase6()) as DagpipeCompileResult;
}

export function compilePhase7(): DagpipeCompileResult {
  return JSON.parse(cached().compilePhase7()) as DagpipeCompileResult;
}

function run(fn: keyof DagpipeNativeModule, input: Record<string, unknown>): DagpipeResult {
  const raw = JSON.parse(
    (cached()[fn] as (json: string) => string)(JSON.stringify(input)),
  ) as DagpipeResult;
  if (!raw.ok) {
    throw new Error(raw.error);
  }
  return raw;
}

export function runPhase2Relay(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase2Relay', input);
}

export function runPhase2DaemonConnection(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase2DaemonConnection', input);
}

export function runPhase3Upload(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase3Upload', input);
}

export function runPhase3Attachment(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase3Attachment', input);
}

export function runPhase3Screenshot(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase3Screenshot', input);
}

export function runPhase4RemoteWindow(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase4RemoteWindow', input);
}

export function runPhase5ShellLifecycle(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase5ShellLifecycle', input);
}

export function runPhase5PreviewLattice(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase5PreviewLattice', input);
}

export function runPhase6Composition(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase6Composition', input);
}

export function runPhase6Control(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase6Control', input);
}

export function runPhase6ConfigExport(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase6ConfigExport', input);
}

export function runPhase6ConfigImport(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase6ConfigImport', input);
}

export function runPhase7Release(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase7Release', input);
}

export function runPhase7Update(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase7Update', input);
}

export function runPhase7Debug(input: Record<string, unknown>): DagpipeResult {
  return run('runPhase7Debug', input);
}
