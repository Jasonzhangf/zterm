import { describe, expect, it } from 'vitest';
import {
  resolveMacRemoteStreamSourceKind,
  resolveMacStageEffectiveSourceKind,
  resolveMacTargetSourceKind,
} from './mac-source-policy';

describe('mac source policy single closure', () => {
  it('resolves target source kind with one ordered precedence table', () => {
    expect(resolveMacTargetSourceKind({
      isDisplay: true,
      currentGroupMerged: true,
      isBrowser: true,
      multiOrMerged: true,
      isStandalone: true,
    })).toBe('fullscreen');
    expect(resolveMacTargetSourceKind({
      isDisplay: false,
      currentGroupMerged: true,
      isBrowser: false,
      multiOrMerged: false,
      isStandalone: true,
    })).toBe('group');
    expect(resolveMacTargetSourceKind({
      isDisplay: false,
      currentGroupMerged: false,
      isBrowser: true,
      multiOrMerged: false,
      isStandalone: true,
    })).toBe('browser');
    expect(resolveMacTargetSourceKind({
      isDisplay: false,
      currentGroupMerged: false,
      isBrowser: false,
      multiOrMerged: true,
      isStandalone: false,
    })).toBe('group');
    expect(resolveMacTargetSourceKind({
      isDisplay: false,
      currentGroupMerged: false,
      isBrowser: false,
      multiOrMerged: false,
      isStandalone: true,
    })).toBe('standalone');
    expect(resolveMacTargetSourceKind({
      isDisplay: false,
      currentGroupMerged: false,
      isBrowser: false,
      multiOrMerged: false,
      isStandalone: false,
    })).toBe('group');
  });

  it('resolves effective stage source kind while honoring explicit restored source kind', () => {
    expect(resolveMacStageEffectiveSourceKind({
      explicitSourceKind: 'standalone',
      dedicatedStreamMode: 'desktop',
    })).toBe('standalone');
    expect(resolveMacStageEffectiveSourceKind({ preferBrowserTarget: true })).toBe('browser');
    expect(resolveMacStageEffectiveSourceKind({ dedicatedStreamMode: 'desktop' })).toBe('fullscreen');
    expect(resolveMacStageEffectiveSourceKind({ dedicatedStreamMode: 'fullscreen-app' })).toBe('standalone');
    expect(resolveMacStageEffectiveSourceKind({ preferSharedGroupRestore: true })).toBe('group');
    expect(resolveMacStageEffectiveSourceKind({ preferSharedGroupRestore: true, hasSourcePersistKey: true })).toBe('standalone');
  });

  it('classifies legacy tab target ids through the shared display-id helper', () => {
    expect(resolveMacRemoteStreamSourceKind({ remoteStreamTargetId: 'display:1' })).toBe('fullscreen');
    expect(resolveMacRemoteStreamSourceKind({ remoteStreamTargetId: 'desktop:display:2' })).toBe('fullscreen');
    expect(resolveMacRemoteStreamSourceKind({ remoteStreamTargetId: 'app-window:1:2' })).toBe('group');
  });
});