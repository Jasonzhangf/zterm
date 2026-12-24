import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { evaluatePlatform, findLatestProof } from './check-empirical-evidence.mjs';

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'verify-l5-test-'));
  tempDirs.push(dir);
  return dir;
}

function writeSummary(root, relativePath, payload) {
  const full = join(root, relativePath);
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, JSON.stringify(payload));
  return full;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('check-empirical-evidence', () => {
  it('fails closed when no proof exists', () => {
    const root = makeTempDir();
    const result = evaluatePlatform({
      platform: 'android',
      evidenceRoot: root,
      latestCommit: { timestampSec: 1, sha: 'abc123', subject: 'test' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'missing-evidence');
  });

  it('ignores ok:false and legacy array summary files', () => {
    const root = makeTempDir();
    writeSummary(root, 'bundle-a/summary.json', { ok: false });
    writeSummary(root, 'bundle-b/summary.json', [{ ok: true }]);
    assert.equal(findLatestProof(root), null);
  });

  it('fails closed when the newest ok:true proof predates the latest source commit', () => {
    const root = makeTempDir();
    const proof = writeSummary(root, 'bundle-old/summary.json', { ok: true });
    const oldTime = new Date('2026-12-01T00:00:00Z');
    utimesSync(proof, oldTime, oldTime);
    const result = evaluatePlatform({
      platform: 'android',
      evidenceRoot: root,
      latestCommit: { timestampSec: Date.parse('2026-12-23T00:00:00Z') / 1000, sha: 'abc123', subject: 'fix' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'stale-evidence');
  });

  it('passes when an ok:true proof is newer than the latest source commit', () => {
    const root = makeTempDir();
    const proof = writeSummary(root, 'bundle-fresh/summary.json', { ok: true });
    const newTime = new Date('2026-12-24T00:00:00Z');
    utimesSync(proof, newTime, newTime);
    const result = evaluatePlatform({
      platform: 'mac',
      evidenceRoot: root,
      latestCommit: { timestampSec: Date.parse('2026-12-23T00:00:00Z') / 1000, sha: 'abc123', subject: 'fix' },
    });
    assert.equal(result.ok, true);
    assert.equal(result.reason, 'fresh-evidence');
    assert.equal(result.proofPath, proof);
  });
});