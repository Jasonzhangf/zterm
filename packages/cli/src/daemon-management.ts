// @policy-table
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, arch as processArch, platform as processPlatform } from 'node:os';
import { basename, isAbsolute, join, resolve, win32 } from 'node:path';
import {
  CLI_DAEMON_NATIVE_PROBE_CHIPS,
  CLI_DAEMON_NATIVE_PROBE_TABLE,
  CLI_DAEMON_PAYLOAD_COMPAT_CHIPS,
  CLI_DAEMON_PAYLOAD_COMPAT_TABLE,
  CLI_DAEMON_PUBLIC_MANIFEST_CHIPS,
  CLI_DAEMON_PUBLIC_MANIFEST_TABLE,
  CLI_DAEMON_READONLY_PREFLIGHT_CHIPS,
  CLI_DAEMON_READONLY_PREFLIGHT_TABLE,
} from './operators/cli-daemon-management-chips.js';
import {
  DEFAULT_NPM_REGISTRY,
  resolveNpmGlobalPrefix,
  spawnProcess,
  type ProcessResult,
  type ProcessRunner,
  type PublicError,
} from './release.js';

export const DAEMON_PACKAGE_NAME = '@jsonstudio/zterm-daemon';
export const DAEMON_PAYLOAD_PACKAGES = {
  'darwin-arm64': '@jsonstudio/zterm-daemon-darwin-arm64',
  'linux-x64': '@jsonstudio/zterm-daemon-linux-x64',
  'win32-x64': '@jsonstudio/zterm-daemon-win32-x64',
} as const;

export interface DaemonPackageManifest {
  schemaVersion: number;
  package: {
    name: string;
    version: string;
  };
  platform: {
    os: NodeJS.Platform;
    arch: string;
    node: {
      minimum: string;
      abi: string;
    };
  };
  runtimeComponents: string[];
}

interface DaemonPublicManifest {
  name: string;
  version: string;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export type DaemonInstallPhase =
  | 'resolve'
  | 'download'
  | 'stage'
  | 'publish-shim'
  | 'verify';

export interface DaemonInstallResult {
  phase: DaemonInstallPhase;
  installedVersion?: string;
  payloadPackage?: string;
  payloadPath?: string;
  commandAvailable: boolean | 'unknown';
  filesWritten: string[];
  previousEntryPreserved: boolean | 'unknown';
  userShims?: string[];
  error?: PublicError;
}

export interface DaemonInstallOptions {
  homeDir?: string;
  prefix?: string;
  version?: string;
  registry?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  nodeVersion?: string;
  nodeAbi?: string;
  stagingDir?: string;
  packageManager?: string;
  runner?: ProcessRunner;
  signal?: AbortSignal;
}

export interface DaemonCommandOptions {
  homeDir?: string;
  prefix?: string;
  platform?: NodeJS.Platform;
  packageManager?: string;
  runner?: ProcessRunner;
  signal?: AbortSignal;
}

export interface DaemonCommandResult extends ProcessResult {
  state: 'observed' | 'legacy_migration_required' | 'entry_unavailable';
}

function publicError(code: string, message: string): PublicError {
  return { code, message };
}

function processError(result: ProcessResult): string {
  return result.error?.message || result.stderr.trim() || result.stdout.trim() || 'unknown error';
}

function successful(result: ProcessResult): boolean {
  return result.exitCode === 0 && !result.signal && !result.error;
}

function parseNodeVersion(version: string): [number, number, number] | undefined {
  const match = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : undefined;
}

function nodeVersionAtLeast(actual: string, minimum: string): boolean {
const actualParts = parseNodeVersion(actual);
const minimumParts = parseNodeVersion(minimum);
return (!actualParts || !minimumParts) ? (() => { return false; })() : (() => {
for (let index = 0; index < 3; index += 1) {
    for (let __policyOnce1 = (actualParts[index] > minimumParts[index]) ? 1 : 0; __policyOnce1-- > 0;) { return true; }
    for (let __policyOnce2 = (actualParts[index] < minimumParts[index]) ? 1 : 0; __policyOnce2-- > 0;) { return false; }
  }
return true;
})();
}

export function daemonGlobalEntryPath(
  prefix: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32'
    ? win32.join(prefix, 'zterm-daemon.cmd')
    : join(prefix, 'bin/zterm-daemon');
}

export function daemonPackageRoot(
  prefix: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32'
    ? win32.join(prefix, 'node_modules', '@jsonstudio', 'zterm-daemon')
    : join(prefix, 'lib', 'node_modules', '@jsonstudio', 'zterm-daemon');
}

export function stagedDaemonPackageRoot(stagingDir: string): string {
  return join(stagingDir, 'node_modules', '@jsonstudio', 'zterm-daemon');
}

export function daemonPayloadPackageName(
  platform: NodeJS.Platform,
  arch: string,
): string | undefined {
  return DAEMON_PAYLOAD_PACKAGES[`${platform}-${arch}` as keyof typeof DAEMON_PAYLOAD_PACKAGES];
}

export function daemonPayloadPackageRoot(
  nodeModulesRoot: string,
  platform: NodeJS.Platform,
  arch: string,
): string | undefined {
  const payloadName = daemonPayloadPackageName(platform, arch);
  return payloadName
    ? join(nodeModulesRoot, ...payloadName.split('/'))
    : undefined;
}

export function daemonPayloadComponents(
  platform: NodeJS.Platform,
  arch: string,
): string[] {
  const tuple = `${platform}-${arch}`;
  const components = [
    'runtime/server.cjs',
    'runtime/dagpipe.node',
    'runtime/node_modules/node-pty',
    'runtime/node_modules/@roamhq/wrtc',
    `runtime/node_modules/@roamhq/wrtc-${tuple}/wrtc.node`,
    'support/terminal-config-command.cjs',
  ];
  ((platform === 'win32') ? (() => {
    components.push('support/windows/zterm-daemon.ps1');
  })() : (() => {
    components.push('support/zterm-daemon.sh');
  })());
  ((platform === 'darwin') ? (() => {
    components.push('support/zterm-daemon');
  })() : undefined);
  return components;
}

function readJson<T>(path: string): T | undefined {
return (!existsSync(path)) ? (() => { return undefined; })() : (() => {
try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
})();
}

function validatePublicManifest(
  manifest: DaemonPublicManifest,
  requestedVersion?: string,
): PublicError | undefined {
const optionalDependencies = manifest.optionalDependencies ?? {};
const expectedPayloads = Object.values(DAEMON_PAYLOAD_PACKAGES).sort();
const actualPayloads = Object.keys(optionalDependencies).sort();
const decision = CLI_DAEMON_PUBLIC_MANIFEST_CHIPS.run(
    CLI_DAEMON_PUBLIC_MANIFEST_TABLE,
    {
      packageNameMatches: manifest.name === DAEMON_PACKAGE_NAME,
      hasVersionString: typeof manifest.version === 'string',
      hasZtermDaemonBin:
        Boolean(manifest.bin) && typeof manifest.bin?.['zterm-daemon'] === 'string',
      hasWtermBin:
        Boolean(manifest.bin) && typeof manifest.bin?.wterm === 'string',
      requestedVersion,
      manifestVersion:
        typeof manifest.version === 'string' ? manifest.version : undefined,
      optionalPayloadsMatchExpectedSet:
        JSON.stringify(actualPayloads) === JSON.stringify(expectedPayloads),
      allOptionalPayloadsMatchManifestVersion: !Object.values(
        optionalDependencies,
      ).some((version) => version !== manifest.version),
      runtimeDependencyCount: Object.keys(manifest.dependencies ?? {}).length,
    },
  );
return (!decision.errorCode) ? (() => {
    return undefined;
  })() : (() => {
const messageByCode: Record<typeof decision.errorCode, string> = {
    daemon_public_package_manifest_invalid:
      'daemon public package manifest is missing name, version, or official bins',
    daemon_package_version_mismatch:
      `requested daemon ${requestedVersion}, installed public package ${manifest.version}`,
    daemon_optional_dependencies_invalid:
      `daemon public package must declare exactly ${expectedPayloads.join(', ')} at ${manifest.version}`,
    daemon_public_package_dependencies_invalid:
      'daemon public package must not declare regular runtime dependencies',
  };
return publicError(decision.errorCode, messageByCode[decision.errorCode]);
})();
}

interface ResolvedDaemonPayload {
  payloadName: string;
  payloadRoot: string;
  manifest: DaemonPackageManifest;
}

function resolveDaemonPayload(
  publicPackageRoot: string,
  publicManifest: DaemonPublicManifest,
  platform: NodeJS.Platform,
  arch: string,
  nodeVersion: string,
  nodeAbi: string,
): ResolvedDaemonPayload | PublicError {
const payloadName = daemonPayloadPackageName(platform, arch);
return (!payloadName) ? (() => {
    return publicError(
      'daemon_platform_mismatch',
      `daemon package has no payload for ${platform}-${arch}`,
    );
  })() : (() => {
const resolver = createRequire(join(publicPackageRoot, 'package.json'));
let manifestPath: string;
try {
    manifestPath = resolver.resolve(`${payloadName}/package.json`);
  } catch {
    return publicError(
      'daemon_payload_missing',
      `daemon public package has no installed ${payloadName}@${publicManifest.version} payload`,
    );
  }
const payloadRoot = resolve(manifestPath, '..');
const payloadPackage = readJson<{ name?: string; version?: string }>(manifestPath);
const manifestPathJson = join(payloadRoot, 'zterm-package.json');
const manifest = readJson<DaemonPackageManifest>(manifestPathJson);
const declaredComponents = new Set(manifest?.runtimeComponents ?? []);
const missingComponent = manifest
    ? daemonPayloadComponents(platform, arch).find(
        (component) =>
          !declaredComponents.has(component) ||
          isAbsolute(component) ||
          !existsSync(join(payloadRoot, component)),
      )
    : undefined;
const decision = CLI_DAEMON_PAYLOAD_COMPAT_CHIPS.run(
    CLI_DAEMON_PAYLOAD_COMPAT_TABLE,
    {
      payloadIdentityMatches:
        Boolean(payloadPackage)
        && payloadPackage?.name === payloadName
        && payloadPackage?.version === publicManifest.version,
      hasPayloadManifest: Boolean(manifest),
      schemaVersion:
        typeof manifest?.schemaVersion === 'number'
          ? manifest.schemaVersion
          : null,
      manifestNameMatchesPayload: manifest?.package?.name === payloadName,
      manifestVersionMatchesPublic:
        manifest?.package?.version === publicManifest.version,
      manifestOsMatchesHost: manifest?.platform?.os === platform,
      manifestArchMatchesHost: manifest?.platform?.arch === arch,
      nodeVersionSatisfied: nodeVersionAtLeast(
        nodeVersion,
        manifest?.platform?.node?.minimum ?? '',
      ),
      manifestNodeAbi: manifest?.platform?.node?.abi,
      hostNodeAbi: nodeAbi,
      hasMissingComponent: Boolean(missingComponent),
    },
  );
return (!decision.errorCode) ? (() => {
    return { payloadName, payloadRoot, manifest: manifest! };
  })() : (() => {
const messageByCode: Record<typeof decision.errorCode, string> = {
    daemon_payload_identity_mismatch:
      `installed payload must be ${payloadName}@${publicManifest.version}`,
    daemon_payload_manifest_missing:
      `daemon payload has no readable manifest at ${manifestPathJson}`,
    daemon_package_manifest_invalid:
      `daemon payload manifest must identify ${payloadName}@${publicManifest.version}`,
    daemon_platform_mismatch:
      `daemon payload targets ${manifest?.platform?.os}-${manifest?.platform?.arch}; current host is ${platform}-${arch}`,
    daemon_node_version_mismatch:
      `daemon payload requires Node ${manifest?.platform?.node?.minimum}; current Node is ${nodeVersion}`,
    daemon_node_abi_mismatch:
      `daemon payload targets Node ABI ${manifest?.platform?.node?.abi}; current ABI is ${nodeAbi}`,
    daemon_runtime_component_missing:
      `daemon payload is missing required component: ${missingComponent}`,
  };
return publicError(decision.errorCode, messageByCode[decision.errorCode]);
})();
})();
}

async function verifyPayloadNativeLoading(
  payload: ResolvedDaemonPayload,
  platform: NodeJS.Platform,
  arch: string,
  runner: ProcessRunner,
  signal?: AbortSignal,
): Promise<PublicError | undefined> {
const loadScript = `
const { createRequire } = require('node:module');
const { join } = require('node:path');
const payloadRoot = process.argv[1];
const platform = process.argv[2];
const arch = process.argv[3];
const runtimeRoot = join(payloadRoot, 'runtime');
const load = createRequire(join(runtimeRoot, 'server.cjs'));
load('node-pty');
load('@roamhq/wrtc');
load('@roamhq/wrtc-' + platform + '-' + arch + '/wrtc.node');
load(join(runtimeRoot, 'dagpipe.node'));
`;
const loaded = await runner(
    process.execPath,
    ['-e', loadScript, payload.payloadRoot, platform, arch],
    { signal },
  );
const nativeModulesLoaded = successful(loaded);
const probe =
    nativeModulesLoaded && platform === 'darwin'
      ? await runner(
          join(payload.payloadRoot, 'support', 'zterm-daemon'),
          ['--permission-probe'],
          { signal },
        )
      : undefined;
const decision = CLI_DAEMON_NATIVE_PROBE_CHIPS.run(
    CLI_DAEMON_NATIVE_PROBE_TABLE,
    {
      nativeModulesLoaded,
      platform,
      helperProbeSucceeded: probe ? successful(probe) : false,
      helperExitCode: probe ? probe.exitCode : null,
      helperOutputMentionsScreenRecording: probe
        ? /screen recording permission/i.test(`${probe.stdout}\n${probe.stderr}`)
        : false,
    },
  );
return (decision.errorCode === 'daemon_native_load_failed') ? (() => {
    return publicError(
      decision.errorCode,
      `daemon native components failed to load with Node ABI ${process.versions.modules}: ${processError(loaded)}`,
    );
  })() : (decision.errorCode === 'daemon_native_helper_incompatible') ? (() => {
    return publicError(
      decision.errorCode,
      `Darwin native helper failed its compatibility probe: ${probe ? processError(probe) : 'unknown error'}`,
    );
  })() : (async () => {
return undefined;
})();
}

function publicPackageManifest(packageRoot: string): DaemonPublicManifest | undefined {
  return readJson<DaemonPublicManifest>(join(packageRoot, 'package.json'));
}

function commandAvailable(entryPath: string): boolean {
  return existsSync(entryPath);
}

function addIfPresent(paths: string[], path: string): void {
  ((existsSync(path) && !paths.includes(path)) ? (() => {
    paths.push(path);
  })() : undefined);
}

function daemonInvocationForEntry(
  platform: NodeJS.Platform,
  entryPath: string,
  packageRoot: string,
  args: string[],
): { command: string; args: string[] } {
return (platform !== 'win32') ? (() => {
    return { command: entryPath, args };
  })() : (() => {
const manifest = publicPackageManifest(packageRoot);
const bin = manifest?.bin?.['zterm-daemon'];
return (!bin || win32.isAbsolute(bin)) ? (() => {
    throw publicError(
      'daemon_entry_unavailable',
      'installed daemon package is missing a relative bin.zterm-daemon entry',
    );
  })() : (() => {
const scriptPath = win32.resolve(packageRoot, bin);
return (scriptPath !== packageRoot &&
    !scriptPath.toLowerCase().startsWith(`${packageRoot.toLowerCase()}\\`)) ? (() => {
    throw publicError(
      'daemon_entry_unavailable',
      'installed daemon bin resolves outside its package root',
    );
  })() : (() => {
return { command: process.execPath, args: [scriptPath, ...args] };
})();
})();
})();
}

export async function installDaemon(
  options: DaemonInstallOptions = {},
): Promise<DaemonInstallResult> {
const runner = options.runner ?? spawnProcess;
const platform = options.platform ?? processPlatform();
const arch = options.arch ?? processArch();
const nodeVersion = options.nodeVersion ?? process.versions.node;
const nodeAbi = options.nodeAbi ?? process.versions.modules;
const packageManager = options.packageManager ?? 'npm';
const version = options.version ?? 'latest';
const registry = options.registry ?? DEFAULT_NPM_REGISTRY;
const homeDir = options.homeDir ?? homedir();
const filesWritten: string[] = [];
const payloadName = daemonPayloadPackageName(platform, arch);
return (!payloadName) ? (() => {
    return {
      phase: 'resolve',
      commandAvailable: 'unknown',
      filesWritten,
      previousEntryPreserved: 'unknown',
      error: publicError(
        'daemon_platform_mismatch',
        `daemon package has no payload for ${platform}-${arch}`,
      ),
    };
  })() : (async () => {
let prefix: string;
try {
    prefix =
      options.prefix ??
      (await resolveNpmGlobalPrefix(runner, packageManager, options.signal));
  } catch (error) {
    return {
      phase: 'resolve',
      payloadPackage: payloadName,
      commandAvailable: 'unknown',
      filesWritten,
      previousEntryPreserved: 'unknown',
      error:
        error && typeof error === 'object' && 'code' in error
          ? (error as PublicError)
          : publicError('daemon_install_prefix_unavailable', String(error)),
    };
  }
const entryPath = daemonGlobalEntryPath(prefix!, platform);
const packageRoot = daemonPackageRoot(prefix!, platform);
const stagingDir =
    options.stagingDir ??
    join(homeDir, '.zterm', 'staging', `daemon-install-${process.pid}-${Date.now()}`);
const stagedPackageRoot = stagedDaemonPackageRoot(stagingDir);
const entryExistedBefore = commandAvailable(entryPath);
rmSync(stagingDir, { recursive: true, force: true });
mkdirSync(stagingDir, { recursive: true });
filesWritten.push(stagingDir);
const stagedInstall = await runner(
    packageManager,
    [
      'install',
      '--prefix',
      stagingDir,
      `${DAEMON_PACKAGE_NAME}@${version}`,
      '--registry',
      registry,
      '--ignore-scripts',
      '--no-save',
    ],
    { signal: options.signal },
  );
return (!successful(stagedInstall)) ? (() => {
    addIfPresent(filesWritten, stagedPackageRoot);
    return {
      phase: 'download',
      payloadPackage: payloadName,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: true,
      error: publicError(
        stagedInstall.signal ? 'daemon_install_cancelled' : 'daemon_package_install_failed',
        processError(stagedInstall),
      ),
    };
  })() : (async () => {
const stagedPublicManifest = publicPackageManifest(stagedPackageRoot);
return (!stagedPublicManifest) ? (() => {
    addIfPresent(filesWritten, stagedPackageRoot);
    return {
      phase: 'stage',
      payloadPackage: payloadName,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: entryExistedBefore,
      error: publicError(
        'daemon_public_package_manifest_missing',
        `staged daemon package has no readable ${join(stagedPackageRoot, 'package.json')}`,
      ),
    };
  })() : (async () => {
filesWritten.push(stagedPackageRoot);
const stagedManifestError = validatePublicManifest(stagedPublicManifest, version);
return (stagedManifestError) ? (() => {
    return {
      phase: 'stage',
      installedVersion: stagedPublicManifest.version,
      payloadPackage: payloadName,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: entryExistedBefore,
      error: stagedManifestError,
    };
  })() : (async () => {
const stagedPayload = resolveDaemonPayload(
    stagedPackageRoot,
    stagedPublicManifest,
    platform,
    arch,
    nodeVersion,
    nodeAbi,
  );
return ('code' in stagedPayload) ? (() => {
    addIfPresent(filesWritten, daemonPayloadPackageRoot(join(stagingDir, 'node_modules'), platform, arch) ?? '');
    return {
      phase: 'stage',
      installedVersion: stagedPublicManifest.version,
      payloadPackage: payloadName,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: entryExistedBefore,
      error: stagedPayload,
    };
  })() : (async () => {
filesWritten.push(stagedPayload.payloadRoot);
const stagedNativeError = await verifyPayloadNativeLoading(
    stagedPayload,
    platform,
    arch,
    runner,
    options.signal,
  );
return (stagedNativeError) ? (() => {
    return {
      phase: 'stage',
      installedVersion: stagedPublicManifest.version,
      payloadPackage: payloadName,
      payloadPath: stagedPayload.payloadRoot,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: entryExistedBefore,
      error: stagedNativeError,
    };
  })() : (async () => {
const packed = await runner(
    packageManager,
    ['pack', stagedPackageRoot, '--ignore-scripts', '--pack-destination', stagingDir],
    { signal: options.signal },
  );
const packedOutput = packed.stdout.trim().split('\n').filter(Boolean).at(-1);
return (!successful(packed) || !packedOutput) ? (() => {
    return {
      phase: 'stage',
      installedVersion: stagedPublicManifest.version,
      payloadPackage: payloadName,
      payloadPath: stagedPayload.payloadRoot,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: entryExistedBefore,
      error: publicError(
        packed.signal ? 'daemon_install_cancelled' : 'daemon_package_stage_failed',
        processError(packed),
      ),
    };
  })() : (async () => {
const tarballPath = isAbsolute(packedOutput)
    ? packedOutput
    : resolve(stagingDir, basename(packedOutput));
addIfPresent(filesWritten, tarballPath);
const globalInstall = await runner(
    packageManager,
    ['install', '--global', '--prefix', prefix, tarballPath, '--ignore-scripts'],
    { signal: options.signal },
  );
addIfPresent(filesWritten, packageRoot);
addIfPresent(filesWritten, entryPath);
const installedPayloadRoot =
    daemonPayloadPackageRoot(
      platform === 'win32' ? win32.join(prefix, 'node_modules') : join(prefix, 'lib', 'node_modules'),
      platform,
      arch,
    ) ?? '';
addIfPresent(filesWritten, installedPayloadRoot);
return (!successful(globalInstall)) ? (() => {
    return {
      phase: 'stage',
      installedVersion: stagedPublicManifest.version,
      payloadPackage: payloadName,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      error: publicError(
        globalInstall.signal ? 'daemon_install_cancelled' : 'daemon_package_install_failed',
        processError(globalInstall),
      ),
    };
  })() : (async () => {
const installedPublicManifest = publicPackageManifest(packageRoot);
return (!installedPublicManifest) ? (() => {
    return {
      phase: 'verify',
      installedVersion: stagedPublicManifest.version,
      payloadPackage: payloadName,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      error: publicError(
        'daemon_public_package_manifest_missing',
        `installed daemon package has no readable ${join(packageRoot, 'package.json')}`,
      ),
    };
  })() : (async () => {
const installedManifestError = validatePublicManifest(
    installedPublicManifest,
    installedPublicManifest.version,
  );
return (installedManifestError) ? (() => {
    return {
      phase: 'verify',
      installedVersion: installedPublicManifest.version,
      payloadPackage: payloadName,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      error: installedManifestError,
    };
  })() : (async () => {
const installedPayload = resolveDaemonPayload(
    packageRoot,
    installedPublicManifest,
    platform,
    arch,
    nodeVersion,
    nodeAbi,
  );
return ('code' in installedPayload) ? (() => {
    return {
      phase: 'verify',
      installedVersion: installedPublicManifest.version,
      payloadPackage: payloadName,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      error: installedPayload,
    };
  })() : (async () => {
filesWritten.push(installedPayload.payloadRoot);
const installedNativeError = await verifyPayloadNativeLoading(
    installedPayload,
    platform,
    arch,
    runner,
    options.signal,
  );
return (installedNativeError) ? (() => {
    return {
      phase: 'verify',
      installedVersion: installedPublicManifest.version,
      payloadPackage: payloadName,
      payloadPath: installedPayload.payloadRoot,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      error: installedNativeError,
    };
  })() : (async () => {
const shimOwner = join(packageRoot, 'support', 'install-user-shims.cjs');
return (!existsSync(shimOwner)) ? (() => {
    return {
      phase: 'publish-shim',
      installedVersion: installedPublicManifest.version,
      payloadPackage: payloadName,
      payloadPath: installedPayload.payloadRoot,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      error: publicError(
        'daemon_shim_owner_missing',
        `daemon package has no official shim owner: ${shimOwner}`,
      ),
    };
  })() : (async () => {
const shim = await runner(process.execPath, [shimOwner], { signal: options.signal });
return (!successful(shim)) ? (() => {
    return {
      phase: 'publish-shim',
      installedVersion: installedPublicManifest.version,
      payloadPackage: payloadName,
      payloadPath: installedPayload.payloadRoot,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      error: publicError(
        shim.signal ? 'daemon_shim_publish_cancelled' : 'daemon_shim_publish_failed',
        processError(shim),
      ),
    };
  })() : (async () => {
const userShims = shim.stdout
    .split('\n')
    .map((line) => line.match(/installed user shim (.+)$/)?.[1]?.trim())
    .filter((path): path is string => Boolean(path));
for (const path of userShims) {
    addIfPresent(filesWritten, path);
  }
let verificationInvocation: { command: string; args: string[] };
try {
    verificationInvocation = daemonInvocationForEntry(
      platform,
      entryPath,
      packageRoot,
      ['--version'],
    );
  } catch (error) {
    return {
      phase: 'verify',
      installedVersion: installedPublicManifest.version,
      payloadPackage: payloadName,
      payloadPath: installedPayload.payloadRoot,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      userShims,
      error:
        error && typeof error === 'object' && 'code' in error
          ? (error as PublicError)
          : publicError('daemon_entry_unavailable', String(error)),
    };
  }
const verification = await runner(
    verificationInvocation.command,
    verificationInvocation.args,
    { signal: options.signal },
  );
return (!successful(verification) || !verification.stdout.includes(installedPublicManifest.version)) ? (() => {
    return {
      phase: 'verify',
      installedVersion: installedPublicManifest.version,
      payloadPackage: payloadName,
      payloadPath: installedPayload.payloadRoot,
      commandAvailable: commandAvailable(entryPath),
      filesWritten,
      previousEntryPreserved: 'unknown',
      userShims,
      error: publicError(
        verification.signal
          ? 'daemon_entry_verification_cancelled'
          : 'daemon_entry_verification_failed',
        `official daemon command did not report ${installedPublicManifest.version}: ${processError(verification)}`,
      ),
    };
  })() : (async () => {
return {
    phase: 'verify',
    installedVersion: installedPublicManifest.version,
    payloadPackage: payloadName,
    payloadPath: installedPayload.payloadRoot,
    commandAvailable: commandAvailable(entryPath),
    filesWritten,
    previousEntryPreserved: 'unknown',
    userShims,
  };
})();
})();
})();
})();
})();
})();
})();
})();
})();
})();
})();
})();
})();
})();
})();
}

function unavailableCommandResult(
  command: string,
  args: string[],
  error: PublicError,
): DaemonCommandResult {
  return {
    command,
    args,
    exitCode: null,
    signal: null,
    stdout: '',
    stderr: `${error.message}\n`,
    error,
    state: 'entry_unavailable',
  };
}

async function probeLocalDaemonRuntime(
  ztermHome: string,
  signal?: AbortSignal,
): Promise<DaemonCommandResult | undefined> {
const runtimePath = join(ztermHome, 'daemon-runtime.json');
const runtime = readJson<Record<string, unknown>>(runtimePath);
return (!runtime) ? (() => { return undefined; })() : (async () => {
const baseUrl = typeof runtime.baseUrl === 'string' ? runtime.baseUrl.trim() : '';
const localToken = typeof runtime.localToken === 'string' ? runtime.localToken.trim() : '';
return (!baseUrl || !localToken) ? (() => { return undefined; })() : (async () => {
const timeoutSignal = AbortSignal.timeout(1500);
const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/capabilities`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${localToken}` },
      signal: requestSignal,
    });
    for (let __policyOnce6 = (!response.ok) ? 1 : 0; __policyOnce6-- > 0;) { return undefined; }
    const payload = (await response.json().catch(() => undefined)) as
      | { capabilities?: unknown }
      | undefined;
    return {
      command: runtimePath,
      args: ['status'],
      exitCode: 0,
      signal: null,
      stdout: `${JSON.stringify(
        {
          status: 'running',
          source: 'daemon-runtime.json',
          deviceId: runtime.deviceId ?? null,
          daemonHostId: runtime.daemonHostId ?? null,
          pid: runtime.pid ?? null,
          baseUrl,
          wsUrl: runtime.wsUrl ?? null,
          protocolVersion: runtime.protocolVersion ?? null,
          capabilities: payload?.capabilities ?? runtime.capabilities ?? [],
          updatedAt: runtime.updatedAt ?? null,
        },
        null,
        2,
      )}\n`,
      stderr: '',
      state: 'observed',
    };
  } catch {
    return undefined;
  }
})();
})();
}

async function runReadOnlyDaemonCommand(
  subcommand: 'status' | 'config',
  options: DaemonCommandOptions,
): Promise<DaemonCommandResult> {
const homeDir = options.homeDir ?? homedir();
const platform = options.platform ?? processPlatform();
const packageManager = options.packageManager ?? 'npm';
const runner = options.runner ?? spawnProcess;
const ztermHome = join(homeDir, '.zterm');
const legacyHome = join(homeDir, '.wterm');
const migrationPreflight = CLI_DAEMON_READONLY_PREFLIGHT_CHIPS.run(
    CLI_DAEMON_READONLY_PREFLIGHT_TABLE,
    {
      phase: 'migration',
      hasZtermHome: existsSync(ztermHome),
      hasLegacyWtermHome: existsSync(legacyHome),
      hasEntryBinary: false,
    },
  );
return (migrationPreflight.errorCode === 'legacy_migration_required') ? (() => {
    const migrationError = publicError(
      migrationPreflight.errorCode,
      `${legacyHome} exists without ${ztermHome}; move or initialize the current configuration before running daemon ${subcommand}`,
    );
    return {
      command: daemonGlobalEntryPath(options.prefix ?? ztermHome, platform),
      args: [subcommand],
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: `${migrationError.message}\n`,
      error: migrationError,
      state: 'legacy_migration_required',
    };
  })() : (async () => {
let prefix = options.prefix;
for (let __policyOnce7 = (!prefix) ? 1 : 0; __policyOnce7-- > 0;) {
    try {
      prefix = await resolveNpmGlobalPrefix(runner, packageManager, options.signal);
    } catch (error) {
      const failure =
        error && typeof error === 'object' && 'code' in error
          ? (error as PublicError)
          : publicError('daemon_entry_unavailable', String(error));
      return unavailableCommandResult(packageManager, ['prefix', '--global'], failure);
    }
  }
const entryPath = daemonGlobalEntryPath(prefix!, platform);
const packageRoot = daemonPackageRoot(prefix!, platform);
const entryPreflight = CLI_DAEMON_READONLY_PREFLIGHT_CHIPS.run(
    CLI_DAEMON_READONLY_PREFLIGHT_TABLE,
    {
      phase: 'entry',
      hasZtermHome: false,
      hasLegacyWtermHome: false,
      hasEntryBinary: existsSync(entryPath),
    },
  );
return (entryPreflight.errorCode === 'daemon_entry_missing') ? (async () => {
    for (let __policyOnce1 = (subcommand === 'status') ? 1 : 0; __policyOnce1-- > 0;) {
      const runtimeStatus = await probeLocalDaemonRuntime(ztermHome, options.signal);
      for (let __policyOnce8 = (runtimeStatus) ? 1 : 0; __policyOnce8-- > 0;) {
        return runtimeStatus!;
      }
    }
    return unavailableCommandResult(
      entryPath,
      [subcommand],
      publicError(
        entryPreflight.errorCode!,
        `official daemon command is not installed at ${entryPath}`,
      ),
    );
  })() : (async () => {
let invocation: { command: string; args: string[] };
try {
    invocation = daemonInvocationForEntry(platform, entryPath, packageRoot, [subcommand]);
  } catch (error) {
    return unavailableCommandResult(
      entryPath,
      [subcommand],
      error && typeof error === 'object' && 'code' in error
        ? (error as PublicError)
        : publicError('daemon_entry_unavailable', String(error)),
    );
  }
try {
    const result = await runner(invocation.command, invocation.args, {
      signal: options.signal,
    });
    return { ...result, state: 'observed' };
  } catch (error) {
    return unavailableCommandResult(
      invocation.command,
      invocation.args,
      publicError(
        error && typeof error === 'object' && 'code' in error
          ? String((error as NodeJS.ErrnoException).code)
          : 'daemon_command_failed',
        error instanceof Error ? error.message : String(error),
      ),
    );
  }
})();
})();
}

export function getDaemonStatus(
  options: DaemonCommandOptions = {},
): Promise<DaemonCommandResult> {
  return runReadOnlyDaemonCommand('status', options);
}

export function getDaemonConfig(
  options: DaemonCommandOptions = {},
): Promise<DaemonCommandResult> {
  return runReadOnlyDaemonCommand('config', options);
}
