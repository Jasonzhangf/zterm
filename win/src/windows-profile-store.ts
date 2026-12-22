// @policy-table
import { createStorageSchemaTable, DEFAULT_BRIDGE_PORT, type StorageLike } from '@zterm/shared';
import type { WindowsTerminalTarget } from './windows-terminal-session';
import {
  WINDOWS_PROFILE_NORMALIZE_CHIP,
  WINDOWS_PROFILE_VALIDATION_CHIP,
  type WindowsProfileValidationPolicy,
} from './operators/workspace-target-chips';

export interface WindowsConnectionProfile {
  id: string;
  name: string;
  bridgeHost: string;
  bridgePort: number;
  authToken?: string;
  sessionName: string;
}

export interface WindowsProfileStoreSnapshot {
  profiles: WindowsConnectionProfile[];
  activeProfileId: string | null;
}

export interface WindowsProfileStore {
  getSnapshot: () => WindowsProfileStoreSnapshot;
  subscribe: (listener: () => void) => () => void;
  saveProfile: (profile: Partial<WindowsConnectionProfile> & { name: string; bridgeHost: string; bridgePort: number; sessionName: string }) => WindowsConnectionProfile;
  deleteProfile: (profileId: string) => void;
  setActiveProfile: (profileId: string | null) => void;
  resolveTarget: (profile: WindowsConnectionProfile) => WindowsTerminalTarget;
}

const STORAGE_KEY = 'zterm:windows:profiles.v1';
const ACTIVE_KEY = 'zterm:windows:active-profile.v1';

function defaultProfile(name = 'local'): WindowsConnectionProfile {
  return {
    id: 'local',
    name,
    bridgeHost: '127.0.0.1',
    bridgePort: DEFAULT_BRIDGE_PORT,
    sessionName: 'zterm',
  };
}

function isValidProfile(value: unknown): value is WindowsConnectionProfile {
  const profile = value as Partial<WindowsConnectionProfile>;
  return Boolean(
    typeof profile?.id === 'string'
    && typeof profile?.name === 'string'
    && typeof profile?.bridgeHost === 'string'
    && typeof profile?.bridgePort === 'number' && Number.isFinite(profile.bridgePort)
    && typeof profile?.sessionName === 'string',
  );
}

export function createWindowsProfileId() {
  return `profile-${crypto.randomUUID()}`;
}

const WINDOWS_PROFILE_MAX_PORT = 65535;
const WINDOWS_PROFILE_VALIDATION_POLICY: WindowsProfileValidationPolicy = Object.freeze({
  minPort: 1,
  maxPort: WINDOWS_PROFILE_MAX_PORT,
  errors: Object.freeze({
    host: '主机不能为空',
    port: '端口必须是 1-65535 的整数',
    session: 'Session 不能为空',
  }),
});

export function normalizeWindowsProfile(input: Partial<WindowsConnectionProfile> & { name: string; bridgeHost: string; bridgePort: number; sessionName: string }): WindowsConnectionProfile {
  const normalized = WINDOWS_PROFILE_NORMALIZE_CHIP.run(
    {
      fallbackId: input.id || createWindowsProfileId(),
      defaultName: 'local',
      defaultPort: DEFAULT_BRIDGE_PORT,
      maxPort: WINDOWS_PROFILE_MAX_PORT,
    },
    input,
  );
  return {
    id: normalized.id,
    name: normalized.name,
    bridgeHost: normalized.bridgeHost,
    bridgePort: normalized.bridgePort,
    authToken: normalized.authToken ?? undefined,
    sessionName: normalized.sessionName,
  };
}

export function validateWindowsProfile(profile: Pick<WindowsConnectionProfile, 'bridgeHost' | 'bridgePort' | 'sessionName'>): string | null {
  return WINDOWS_PROFILE_VALIDATION_CHIP.run(WINDOWS_PROFILE_VALIDATION_POLICY, profile).error;
}

export const WINDOWS_PROFILE_STORAGE_TABLE = createStorageSchemaTable({
  profiles: {
    kind: 'custom',
    key: STORAGE_KEY,
    fallback: [] as WindowsConnectionProfile[],
    parse: (raw): WindowsConnectionProfile[] => {
return (!raw) ? (() => { return []; })() : (() => {
const parsed = JSON.parse(raw) as unknown;
return Array.isArray(parsed) ? parsed.filter(isValidProfile) : [];
})();
},
    serialize: (profiles) => JSON.stringify(profiles),
  },
  activeProfileId: {
    kind: 'custom',
    key: ACTIVE_KEY,
    fallback: '',
    parse: (raw) => raw ?? '',
    serialize: (id) => id,
  },
});

export function createWindowsProfileStore(storage?: StorageLike | null): WindowsProfileStore {
  const listeners = new Set<() => void>();
  let snapshot: WindowsProfileStoreSnapshot = readStore(storage);

  const emit = () => listeners.forEach((listener) => listener());
  const write = (next: WindowsProfileStoreSnapshot) => {
    snapshot = next;
    WINDOWS_PROFILE_STORAGE_TABLE.profiles.write(next.profiles, storage);
    WINDOWS_PROFILE_STORAGE_TABLE.activeProfileId.write(next.activeProfileId ?? '', storage);
    emit();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    saveProfile(input) {
const error = validateWindowsProfile(input);
return (error) ? (() => { throw new Error(`invalid windows profile: ${error}`); })() : (() => {
const profile = normalizeWindowsProfile(input);
const exists = snapshot.profiles.some((candidate) => candidate.id === profile.id);
const profiles = exists
        ? snapshot.profiles.map((candidate) => (candidate.id === profile.id ? profile : candidate))
        : [...snapshot.profiles, profile];
const activeProfileId = profile.id;
write({ profiles, activeProfileId });
return profile;
})();
},
    deleteProfile(profileId) {
const profiles = snapshot.profiles.filter((profile) => profile.id !== profileId);
return (profiles.length === 0) ? (() => {
        const fallback = defaultProfile();
        write({ profiles: [fallback], activeProfileId: fallback.id });
        return;
      })() : (() => {
const activeProfileId = snapshot.activeProfileId === profileId
        ? profiles[0]!.id
        : snapshot.activeProfileId;
write({ profiles, activeProfileId });
})();
},
    setActiveProfile(profileId) {
      ((snapshot.profiles.some((profile) => profile.id === profileId)) ? (() => {
        write({ ...snapshot, activeProfileId: profileId });
      })() : undefined);
    },
    resolveTarget(profile) {
      return {
        bridgeHost: profile.bridgeHost,
        bridgePort: profile.bridgePort,
        sessionName: profile.sessionName,
        authToken: profile.authToken,
      };
    },
  };
}

function readStore(storage?: StorageLike | null): WindowsProfileStoreSnapshot {
  let profiles = WINDOWS_PROFILE_STORAGE_TABLE.profiles.read(storage);
  ((profiles.length === 0) ? (() => {
    profiles = [defaultProfile()];
  })() : undefined);
  const storedActive = WINDOWS_PROFILE_STORAGE_TABLE.activeProfileId.read(storage);
  const activeProfileId = profiles.some((profile) => profile.id === storedActive) ? storedActive : profiles[0]!.id;
  return { profiles, activeProfileId };
}
