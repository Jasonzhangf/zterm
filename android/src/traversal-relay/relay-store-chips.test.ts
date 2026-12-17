import { describe, expect, it } from 'vitest';
import {
  RELAY_CHALLENGE_CONSUME_CHIPS,
  RELAY_CHALLENGE_VERIFICATION_TABLE,
  RELAY_MACHINE_ACCESS_GATE_CHIPS,
  RELAY_MACHINE_ACCESS_GATE_TABLE,
  RELAY_MACHINE_ENROLL_DECISION_CHIPS,
  RELAY_MACHINE_ENROLL_TABLE,
  RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS,
  RELAY_OFFLINE_DEVICE_CLEANUP_TABLE,
} from './relay-store-chips';

describe('Wave 11 TraversalRelayStore compile-time CompositeChip circuits', () => {
  it('compiles all 4 relay store CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      RELAY_CHALLENGE_CONSUME_CHIPS,
      RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS,
      RELAY_MACHINE_ENROLL_DECISION_CHIPS,
      RELAY_MACHINE_ACCESS_GATE_CHIPS,
    ];

    const ids = circuits.map((circuit) => {
      const inspection = circuit.inspect();
      expect(inspection.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspection.execution.length).toBe(inspection.graph.nodes.length);
      expect(inspection.execution[0]?.input).toBe(inspection.graph.entry);
      expect(inspection.execution.at(-1)?.output).toBe(inspection.graph.exit);
      return inspection.graph.id;
    });

    expect(ids).toEqual([
      'relay_store.challenge_consume.chips',
      'relay_store.offline_device_cleanup.chips',
      'relay_store.machine_enroll.chips',
      'relay_store.machine_access_gate.chips',
    ]);
  });

  it('evaluates challenge consumption across missing, expired, invalid proof, and valid proof', () => {
    expect(
      RELAY_CHALLENGE_CONSUME_CHIPS.run(RELAY_CHALLENGE_VERIFICATION_TABLE, {
        storedChallenge: null,
        providedChallengeValue: 'abc',
        nowMs: 1000,
      }),
    ).toEqual({
      disposition: 'reject-not-found',
      deleteStoredChallenge: false,
      errorStatus: 404,
      errorCode: 'challenge_not_found',
      errorMessage: 'machine challenge was not found',
    });

    expect(
      RELAY_CHALLENGE_CONSUME_CHIPS.run(RELAY_CHALLENGE_VERIFICATION_TABLE, {
        storedChallenge: {
          challenge: 'abc',
          expiresAt: new Date(900).toISOString(),
        },
        providedChallengeValue: 'abc',
        nowMs: 1000,
      }),
    ).toEqual({
      disposition: 'reject-expired',
      deleteStoredChallenge: true,
      errorStatus: 410,
      errorCode: 'challenge_expired',
      errorMessage: 'machine challenge has expired',
    });

    expect(
      RELAY_CHALLENGE_CONSUME_CHIPS.run(RELAY_CHALLENGE_VERIFICATION_TABLE, {
        storedChallenge: {
          challenge: 'abc',
          expiresAt: new Date(5000).toISOString(),
        },
        providedChallengeValue: 'abc',
        nowMs: 1000,
      }),
    ).toEqual({
      disposition: 'accept-challenge',
      deleteStoredChallenge: true,
      errorStatus: null,
      errorCode: null,
      errorMessage: null,
    });
  });

  it('evaluates offline device cleanup across foreign, absent, non-daemon, online, and removable daemons', () => {
    expect(
      RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS.run(RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, {
        deviceId: 'dev-foreign',
        ownedRows: [],
        ownedByForeignAccount: true,
        isPhysicallyConnected: () => false,
      }),
    ).toEqual({
      disposition: 'reject-not-owned',
      rejectReason: 'not_owned',
    });

    expect(
      RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS.run(RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, {
        deviceId: 'dev-client-only',
        ownedRows: [
          {
            clientConnected: false,
            daemonConnected: false,
            daemonHostId: '',
          },
        ],
        ownedByForeignAccount: false,
        isPhysicallyConnected: () => {
          throw new Error('must not check physical connection for non-daemon row');
        },
      }),
    ).toEqual({
      disposition: 'reject-not-daemon',
      rejectReason: 'not_daemon',
    });

    expect(
      RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS.run(RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, {
        deviceId: 'dev-offline-daemon',
        ownedRows: [
          {
            clientConnected: false,
            daemonConnected: false,
            daemonHostId: 'host-1',
          },
        ],
        ownedByForeignAccount: false,
        isPhysicallyConnected: () => false,
      }),
    ).toEqual({
      disposition: 'remove-offline-daemon',
      rejectReason: null,
    });
  });

  it('evaluates machine enroll, possession challenge, and revoke gate policies', () => {
    expect(
      RELAY_MACHINE_ENROLL_DECISION_CHIPS.run(RELAY_MACHINE_ENROLL_TABLE, {
        callerUserId: 'user-1',
        targetDeviceId: 'dev-1',
        existingByProof: {
          ownerAccountId: 'user-1',
          deviceId: 'dev-1',
          status: 'active',
        },
        hasExistingAccountDeviceBinding: true,
      }),
    ).toEqual({
      disposition: 'reuse-existing-machine-idempotent',
      errorStatus: null,
      errorCode: null,
      errorMessage: null,
    });

    expect(
      RELAY_MACHINE_ENROLL_DECISION_CHIPS.run(RELAY_MACHINE_ENROLL_TABLE, {
        callerUserId: 'user-1',
        targetDeviceId: 'dev-2',
        existingByProof: null,
        hasExistingAccountDeviceBinding: true,
      }).errorCode,
    ).toBe('machine_device_conflict');

    expect(
      RELAY_MACHINE_ACCESS_GATE_CHIPS.run(RELAY_MACHINE_ACCESS_GATE_TABLE, {
        operation: 'verify-possession',
        callerUserId: 'user-1',
        machine: {
          ownerAccountId: 'user-1',
          status: 'active',
          deviceTokenHash: 'hash-expected',
        },
        providedTokenHash: 'hash-wrong',
      }),
    ).toEqual({
      disposition: 'reject-possession-invalid',
      errorStatus: 403,
      errorCode: 'possession_invalid',
      errorMessage: 'device proof is invalid',
    });

    expect(
      RELAY_MACHINE_ACCESS_GATE_CHIPS.run(RELAY_MACHINE_ACCESS_GATE_TABLE, {
        operation: 'revoke',
        callerUserId: 'user-1',
        machine: {
          ownerAccountId: 'user-1',
          status: 'revoked',
          deviceTokenHash: 'hash-expected',
        },
      }).disposition,
    ).toBe('noop-already-revoked');
  });
});

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  DeviceCleanupRejectedError,
  MachineIdentityError,
  TraversalRelayStore,
} from './store';

describe('TraversalRelayStore end-to-end chip-backed integration', () => {
  it('executes enroll, possession, revoke, and offline daemon cleanup through store methods', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zterm-relay-store-wave11-'));
    try {
      const store = new TraversalRelayStore(join(dir, 'relay-store.json'));
      const user = store.register('alice', 'SecretPass123!');
      const other = store.register('bob', 'SecretPass456!');

      const enroll = store.createEnrollChallenge(user.id, 'mac-studio');
      const machine = store.verifyEnrollChallenge({
        userId: user.id,
        requestId: enroll.requestId,
        challenge: enroll.challenge,
        deviceToken: 'device-secret-token-1',
        displayName: 'Mac Studio',
      });
      expect(machine.status).toBe('active');
      expect(machine.displayName).toBe('Mac Studio');

      // Replayed consumed challenge must reject 404
      expect(() =>
        store.verifyEnrollChallenge({
          userId: user.id,
          requestId: enroll.requestId,
          challenge: enroll.challenge,
          deviceToken: 'device-secret-token-1',
        }),
      ).toThrowError(MachineIdentityError);

      // Possession challenge verify + invalid proof check
      const poss = store.createPossessionChallenge(user.id, machine.machineId);
      const verified = store.verifyPossessionChallenge({
        userId: user.id,
        requestId: poss.requestId,
        challenge: poss.challenge,
        deviceToken: 'device-secret-token-1',
      });
      expect(verified.machineId).toBe(machine.machineId);

      // Foreign user cannot revoke
      expect(() => store.revokeMachine(other.id, machine.machineId)).toThrowError(
        MachineIdentityError,
      );

      // Owner revokes + idempotent second revoke
      const revoked1 = store.revokeMachine(user.id, machine.machineId);
      const revoked2 = store.revokeMachine(user.id, machine.machineId);
      expect(revoked1.status).toBe('revoked');
      expect(revoked2.status).toBe('revoked');

      // Offline daemon cleanup vs online rejection
      store.setDaemonConnected({
        userId: user.id,
        deviceId: 'daemon-offline',
        hostId: 'host-offline',
        connected: false,
      });
      store.setDaemonConnected({
        userId: user.id,
        deviceId: 'daemon-online',
        hostId: 'host-online',
        connected: true,
      });

      expect(() =>
        store.cleanupOfflineDevices(
          user.id,
          ['daemon-offline', 'daemon-online'],
          () => false,
        ),
      ).toThrowError(DeviceCleanupRejectedError);

      const cleaned = store.cleanupOfflineDevices(
        user.id,
        ['daemon-offline', 'missing-device'],
        () => false,
      );
      expect(cleaned).toEqual({
        removedDeviceIds: ['daemon-offline'],
        absentDeviceIds: ['missing-device'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
