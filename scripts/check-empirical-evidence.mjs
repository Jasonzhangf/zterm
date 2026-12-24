#!/usr/bin/env node
// Fail-closed freshness gate for L5 device / packaged empirical evidence.
// Every platform proof is a `summary.json` written by its real-entrypoint gate
// (android-apk-smoke, terminal-real-device-evidence, blackbox:terminal-buffer)
// with `ok: true`. Missing or stale evidence fails; it is never skipped.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export const PLATFORMS = Object.freeze({
  android: {
    evidenceRoot: 'android/evidence',
    sourcePaths: ['android/src', 'android/native', 'packages/shared/src'],
    label: 'Android L5 installed-device evidence',
  },
  mac: {
    evidenceRoot: 'mac/evidence',
    sourcePaths: ['mac/src', 'mac/electron', 'packages/shared/src'],
    label: 'Mac packaged app evidence',
  },
  win: {
    evidenceRoot: 'win/evidence',
    sourcePaths: ['win/src', 'win/electron', 'packages/shared/src'],
    label: 'Windows packaged app GUI evidence',
    proofKind: 'windows-packaged-gui',
  },
});

const TEST_PATHSPEC_EXCLUDES = [
  ':(exclude,glob)**/*.test.*',
  ':(exclude,glob)**/*.test.*.snap',
  ':(exclude,glob)**/*.md',
];

function walkSummaryFiles(dir) {
  const found = [];
  if (!existsSync(dir)) return found;
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...walkSummaryFiles(full));
    } else if (entry.isFile() && entry.name === 'summary.json') {
      found.push(full);
    }
  }
  return found;
}

export function findLatestProof(evidenceRoot, proofKind = null) {
  let latest = null;
  for (const file of walkSummaryFiles(evidenceRoot)) {
    let data;
    try {
      data = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      continue;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    if (data.ok !== true) continue;
    if (proofKind && data.proofKind !== proofKind) continue;
    const mtimeMs = statSync(file).mtimeMs;
    if (!latest || mtimeMs > latest.mtimeMs) {
      latest = { path: file, mtimeMs };
    }
  }
  return latest;
}

export function gitLatestSourceCommit(repoRoot, sourcePaths) {
  const args = ['-C', repoRoot, 'log', '-1', '--format=%ct%x00%h%x00%s', '--', ...sourcePaths, ...TEST_PATHSPEC_EXCLUDES];
  let out;
  try {
    out = execFileSync('git', args, { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
  if (!out) return null;
  const [ts, sha, subject] = out.split('\u0000');
  const timestampSec = Number.parseInt(ts, 10);
  if (!Number.isFinite(timestampSec)) return null;
  return { timestampSec, sha, subject: subject ?? '' };
}

export function evaluatePlatform({ repoRoot = REPO_ROOT, platform, evidenceRoot, sourcePaths, latestCommit } = {}) {
  const config = PLATFORMS[platform];
  if (!config) throw new Error(`unknown platform: ${platform}`);
  const resolvedEvidenceRoot = evidenceRoot ?? join(repoRoot, config.evidenceRoot);
  const resolvedSourcePaths = sourcePaths ?? config.sourcePaths;
  const sourceCommit = latestCommit === undefined ? gitLatestSourceCommit(repoRoot, resolvedSourcePaths) : latestCommit;
  const proof = findLatestProof(resolvedEvidenceRoot, config.proofKind ?? null);

  if (!proof) {
    return {
      platform,
      ok: false,
      reason: 'missing-evidence',
      message: `${config.label}: no ok:true${config.proofKind ? ` proofKind=${config.proofKind}` : ''} summary.json under ${resolvedEvidenceRoot}`,
      evidenceRoot: resolvedEvidenceRoot,
      latestSourceCommit: sourceCommit,
    };
  }
  if (sourceCommit && proof.mtimeMs < sourceCommit.timestampSec * 1000) {
    return {
      platform,
      ok: false,
      reason: 'stale-evidence',
      message: `${config.label}: newest proof ${proof.path} (${new Date(proof.mtimeMs).toISOString()}) predates latest source commit ${sourceCommit.sha} ${sourceCommit.subject}`,
      evidenceRoot: resolvedEvidenceRoot,
      proofPath: proof.path,
      proofMtime: new Date(proof.mtimeMs).toISOString(),
      latestSourceCommit: sourceCommit,
    };
  }
  return {
    platform,
    ok: true,
    reason: 'fresh-evidence',
    message: `${config.label}: fresh proof ${proof.path}`,
    evidenceRoot: resolvedEvidenceRoot,
    proofPath: proof.path,
    proofMtime: new Date(proof.mtimeMs).toISOString(),
    latestSourceCommit: sourceCommit,
  };
}

export function parseArgs(argv) {
  const options = { platform: 'all', repoRoot: REPO_ROOT, evidenceRoot: null, sourcePaths: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--platform') {
      options.platform = argv[++index];
    } else if (arg === '--repo-root') {
      options.repoRoot = resolve(argv[++index]);
    } else if (arg === '--evidence-root') {
      options.evidenceRoot = resolve(argv[++index]);
    } else if (arg === '--source-paths') {
      options.sourcePaths = argv[++index].split(',').map((item) => item.trim()).filter(Boolean);
    } else {
      throw new Error(`unknown option: ${arg}`);
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const platforms = options.platform === 'all' ? Object.keys(PLATFORMS) : [options.platform];
  for (const platform of platforms) {
    if (!PLATFORMS[platform]) {
      console.error(`[verify-l5] unknown platform: ${platform}`);
      process.exit(2);
    }
  }
  if (options.platform === 'all' && (options.evidenceRoot || options.sourcePaths)) {
    console.error('[verify-l5] --evidence-root/--source-paths only apply to a single --platform');
    process.exit(2);
  }
  const results = platforms.map((platform) => evaluatePlatform({
    repoRoot: options.repoRoot,
    platform,
    evidenceRoot: options.evidenceRoot,
    sourcePaths: options.sourcePaths,
  }));
  const ok = results.every((result) => result.ok);
  console.log(JSON.stringify({ ok, results }, null, 2));
  if (!ok) {
    for (const result of results.filter((item) => !item.ok)) {
      console.error(`[verify-l5] FAIL (${result.reason}): ${result.message}`);
    }
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}