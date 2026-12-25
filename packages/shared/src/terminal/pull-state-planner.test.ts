import { describe, it, expect } from 'vitest';
import {
  buildBufferSyncRepairSignature,
  doesBufferSyncSatisfyPullState,
  doesPullStateCoverRequest,
  doesPullStateMatchExactSnapshot,
  type PullStateSnapshot,
  type BufferSyncPayloadSnapshot,
  type BufferSyncRequestSnapshot,
} from './pull-state-planner';

function makeTailPull(overrides?: Partial<PullStateSnapshot>): PullStateSnapshot {
  return {
    purpose: 'tail-refresh',
    startedAt: 1000,
    targetHeadRevision: 10,
    targetStartIndex: 0,
    targetEndIndex: 100,
    requestKnownRevision: 5,
    requestLocalStartIndex: 0,
    requestLocalEndIndex: 50,
    repairSignature: '',
    ...overrides,
  };
}

function makeReadingPull(overrides?: Partial<PullStateSnapshot>): PullStateSnapshot {
  return {
    purpose: 'reading-repair',
    startedAt: 1000,
    targetHeadRevision: 10,
    targetStartIndex: 20,
    targetEndIndex: 80,
    requestKnownRevision: 5,
    requestLocalStartIndex: 0,
    requestLocalEndIndex: 60,
    repairSignature: buildBufferSyncRepairSignature([{ startIndex: 60, endIndex: 61 }]),
    ...overrides,
  };
}

function makePayload(overrides?: Partial<BufferSyncPayloadSnapshot>): BufferSyncPayloadSnapshot {
  return {
    revision: 10,
    startIndex: 0,
    endIndex: 100,
    lineCount: 50,
    ...overrides,
  };
}

function makeRequest(overrides?: Partial<BufferSyncRequestSnapshot>): BufferSyncRequestSnapshot {
  return {
    knownRevision: 5,
    localStartIndex: 0,
    localEndIndex: 50,
    requestStartIndex: 0,
    requestEndIndex: 100,
    repairSignature: '',
    ...overrides,
  };
}

describe('doesBufferSyncSatisfyPullState', () => {
  it.each([
    ['satisfies tail-refresh when payload covers target and revision advances', () => doesBufferSyncSatisfyPullState(makeTailPull(), makePayload()), true],
    ['rejects tail-refresh when payload revision is too low', () => doesBufferSyncSatisfyPullState(makeTailPull(), makePayload({ revision: 5 })), false],
    ['satisfies reading-repair when payload covers target', () => doesBufferSyncSatisfyPullState(makeReadingPull(), makePayload({ startIndex: 0, endIndex: 100 })), true],
    ['rejects reading-repair when payload endIndex is too low', () => doesBufferSyncSatisfyPullState(makeReadingPull(), makePayload({ endIndex: 70 })), false],
    ['rejects tail-refresh when payload revision too low AND target not covered', () => doesBufferSyncSatisfyPullState( makeTailPull({ targetStartIndex: 150 }), makePayload({ revision: 5, endIndex: 100 }) ), false],
  ])('%s', (_label, actual, expected) => {
    expect(actual()).toBe(expected);
  });








  it('rejects tail-refresh when target range is far ahead (targetStartIndex > payload endIndex)', () => {
    // target range starts beyond what payload covers
    expect(doesBufferSyncSatisfyPullState(
      makeTailPull({ targetStartIndex: 150, targetEndIndex: 200 }),
      makePayload({ startIndex: 0, endIndex: 100 })
    )).toBe(false);
  });


});

describe('doesPullStateCoverRequest', () => {
  it.each([
    ['returns true when pull state exactly matches request', () => doesPullStateCoverRequest(makeTailPull({ requestKnownRevision: 5, requestLocalStartIndex: 0, requestLocalEndIndex: 50 }), makeRequest({ targetHeadRevision: 10 })), true],
    ['returns false when knownRevision differs', () => doesPullStateCoverRequest(makeTailPull({ requestKnownRevision: 3 }), makeRequest({ targetHeadRevision: 10 })), false],
    ['returns false when target range does not cover request', () => doesPullStateCoverRequest(makeTailPull({ targetStartIndex: 50, targetEndIndex: 150 }), makeRequest({ targetHeadRevision: 10 })), false],
    ['returns false when repair signature differs even if the window matches', () => doesPullStateCoverRequest( makeReadingPull({ requestKnownRevision: 5, requestLocalStartIndex: 0, requestLocalEndIndex: 60, targetStartIndex: 20, targetEndIndex: 80, repairSignature: buildBufferSyncRepairSignature([{ startIndex: 60, endIndex: 61 }]), }), makeRequest({ knownRevision: 5, localStartIndex: 0, localEndIndex: 60, requestStartIndex: 20, requestEndIndex: 80, targetHeadRevision: 10, repairSignature: buildBufferSyncRepairSignature([{ startIndex: 70, endIndex: 71 }]), }), ), false],
  ])('%s', (_label, actual, expected) => {
    expect(actual()).toBe(expected);
  });







});

describe('doesPullStateMatchExactSnapshot', () => {
  it.each([
    ['returns true when snapshot matches exactly', () => doesPullStateMatchExactSnapshot(makeTailPull({ requestKnownRevision: 5, requestLocalStartIndex: 0, requestLocalEndIndex: 50, targetStartIndex: 0, targetEndIndex: 100, targetHeadRevision: 10 }), makeRequest(), 10), true],
    ['returns false when targetHeadRevision differs', () => doesPullStateMatchExactSnapshot(makeTailPull({ targetHeadRevision: 10 }), makeRequest(), 15), false],
    ['returns true when targetHeadRevision is null (ignored)', () => doesPullStateMatchExactSnapshot(makeTailPull({ targetHeadRevision: 10 }), makeRequest(), null), true],
    ['returns false when requestStartIndex differs', () => doesPullStateMatchExactSnapshot(makeTailPull({ targetStartIndex: 10 }), makeRequest(), 10), false],
    ['returns false when repair signature differs', () => doesPullStateMatchExactSnapshot( makeReadingPull({ requestKnownRevision: 5, requestLocalStartIndex: 0, requestLocalEndIndex: 60, targetStartIndex: 20, targetEndIndex: 80, targetHeadRevision: 10, repairSignature: buildBufferSyncRepairSignature([{ startIndex: 60, endIndex: 61 }]), }), makeRequest({ knownRevision: 5, localStartIndex: 0, localEndIndex: 60, requestStartIndex: 20, requestEndIndex: 80, repairSignature: buildBufferSyncRepairSignature([{ startIndex: 70, endIndex: 71 }]), }), 10, ), false],
  ])('%s', (_label, actual, expected) => {
    expect(actual()).toBe(expected);
  });









});
