// @policy-table
import { isDeepStrictEqual } from 'node:util';
import {
  normalizeSlotAlias,
  parseSyncedSlots,
  type SyncedSlot,
} from '../../shared/src/connection/cli-slot-config';
import {
  ConfigStoreError,
  type JsonObject,
  type SharedConfigStore,
} from '../../shared/src/node/shared-config';
import {
  projectCliAuthBaseline,
  type CliAuthBaseline,
} from './commands/auth';

export interface CliSlotBinding {
  alias?: string;
  account: {
    relayBaseUrl: string;
    userId: string;
  };
  server: {
    deviceId: string;
    daemonHostId: string;
    displayName: string;
  };
  session: {
    backend: 'tmux' | 'herdr';
    stableId: string;
    name: string;
  };
  widthMode: 'adaptive-phone' | 'mirror-fixed';
}

export interface SlotListEntry {
  slot: number;
  binding: CliSlotBinding;
}

export type SlotSyncScope =
  | { kind: 'one'; slot: number }
  | { kind: 'all' };

export interface SlotSyncBaseline {
  scope: SlotSyncScope;
  account: CliAuthBaseline;
  entries: SlotListEntry[];
}

export type SaveSlotResult =
  | { kind: 'saved'; slot: number; binding: CliSlotBinding }
  | { kind: 'slot_changed'; current: CliSlotBinding | undefined };

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertSlot(slot: number, path: string) {
return (!Number.isInteger(slot) || slot < 1) ? (() => {
    throw new ConfigStoreError(
      'invalid_config',
      `slot must be a positive integer: ${slot}`,
      path,
    );
  })() : (() => {
})();
}

function assertSyncScope(scope: SlotSyncScope, path: string) {
return (!isJsonObject(scope)) ? (() => {
    throw new ConfigStoreError('invalid_config', 'sync scope is invalid', path);
  })() : (scope.kind === 'one') ? (() => {
    assertSlot(scope.slot, path);
    return;
  })() : (scope.kind === 'all') ? (() => { return; })() : (() => {
throw new ConfigStoreError('invalid_config', 'sync scope is invalid', path);
})();
}

function readSlots(config: JsonObject, path: string): JsonObject {
return (config.zterm === undefined) ? (() => {
    return {};
  })() : (!isJsonObject(config.zterm)) ? (() => {
    throw new ConfigStoreError('invalid_config', 'zterm must be a JSON object', path);
  })() : (config.zterm.cli === undefined) ? (() => {
    return {};
  })() : (!isJsonObject(config.zterm.cli)) ? (() => {
    throw new ConfigStoreError('invalid_config', 'zterm.cli must be a JSON object', path);
  })() : (() => {
const slots = config.zterm.cli.slots;
return (slots === undefined) ? (() => {
    return {};
  })() : (!isJsonObject(slots)) ? (() => {
    throw new ConfigStoreError(
      'invalid_config',
      'zterm.cli.slots must be a JSON object',
      path,
    );
  })() : (() => {
return slots;
})();
})();
}

function writeSlots(config: JsonObject, path: string) {
return (config.zterm !== undefined && !isJsonObject(config.zterm)) ? (() => {
    throw new ConfigStoreError('invalid_config', 'zterm must be a JSON object', path);
  })() : (() => {
const zterm: JsonObject = isJsonObject(config.zterm) ? config.zterm : {};
config.zterm = zterm;
return (zterm.cli !== undefined && !isJsonObject(zterm.cli)) ? (() => {
    throw new ConfigStoreError('invalid_config', 'zterm.cli must be a JSON object', path);
  })() : (() => {
const cli: JsonObject = isJsonObject(zterm.cli) ? zterm.cli : {};
zterm.cli = cli;
const slots = cli.slots;
((slots === undefined) ? (() => {
    cli.slots = {};
  })() : (() => { ((!isJsonObject(slots)) ? (() => {
    throw new ConfigStoreError(
      'invalid_config',
      'zterm.cli.slots must be a JSON object',
      path,
    );
  })() : undefined); })());
return cli.slots as JsonObject;
})();
})();
}

function slotEntries(slots: JsonObject): SlotListEntry[] {
  const entries: SlotListEntry[] = [];
  const keys = Object.keys(slots)
    .filter((key) => /^[1-9]\d*$/.test(key))
    .sort((a, b) => Number(a) - Number(b));
  for (const key of keys) {
    const slot = Number(key);
    const binding = slots[key];
    ((Number.isSafeInteger(slot) && slot >= 1 && binding !== undefined) ? (() => {
      entries.push({ slot, binding: binding as CliSlotBinding });
    })() : undefined);
  }
  return entries;
}

function entryForSlot(
  entries: readonly SlotListEntry[],
  slot: number,
): SlotListEntry | undefined {
  return entries.find((entry) => entry.slot === slot);
}

function belongsToAccount(
  binding: unknown,
  auth: CliAuthBaseline['auth'],
): boolean {
return (!isJsonObject(binding)) ? (() => { return false; })() : (() => {
const account = binding.account;
return isJsonObject(account)
    && account.relayBaseUrl === auth.relayBaseUrl
    && account.userId === auth.userId;
})();
}

function currentAccountSlots(
  entries: readonly SlotListEntry[],
  auth: CliAuthBaseline['auth'],
): Record<string, CliSlotBinding> {
  const result: Record<string, CliSlotBinding> = {};
  for (const entry of entries) {
    ((belongsToAccount(entry.binding, auth)) ? (() => {
      result[String(entry.slot)] = entry.binding;
    })() : undefined);
  }
  return result;
}

function localBinding(
  synced: SyncedSlot,
  auth: CliAuthBaseline['auth'],
): CliSlotBinding {
  return {
    ...(synced.alias === undefined ? {} : { alias: synced.alias }),
    account: {
      relayBaseUrl: auth.relayBaseUrl,
      userId: auth.userId,
    },
    server: {
      deviceId: synced.server.deviceId,
      daemonHostId: synced.server.daemonHostId,
      displayName: synced.server.displayName,
    },
    session: {
      backend: synced.session.backend,
      stableId: synced.session.stableId,
      name: synced.session.name,
    },
    widthMode: synced.widthMode,
  };
}

export class SlotStore {
  private readonly store: SharedConfigStore;

  constructor(store: SharedConfigStore) {
    this.store = store;
  }

  async read(slot: number, signal?: AbortSignal): Promise<CliSlotBinding | undefined> {
    signal?.throwIfAborted();
    assertSlot(slot, this.store.path);
    const snapshot = await this.store.read();
    const slots = readSlots(snapshot.config, snapshot.path);
    const value = slots[String(slot)];
    return value === undefined ? undefined : value as CliSlotBinding;
  }

  async list(signal?: AbortSignal): Promise<SlotListEntry[]> {
    signal?.throwIfAborted();
    const snapshot = await this.store.read();
    const slots = readSlots(snapshot.config, snapshot.path);
    return slotEntries(slots);
  }

  async readSyncBaseline(
    scope: SlotSyncScope,
    signal?: AbortSignal,
  ): Promise<SlotSyncBaseline | undefined> {
signal?.throwIfAborted();
assertSyncScope(scope, this.store.path);
const snapshot = await this.store.read();
const account = projectCliAuthBaseline(snapshot.config);
return (!account) ? (() => { return undefined; })() : (async () => {
const entries = slotEntries(readSlots(snapshot.config, snapshot.path));
return {
      scope: scope.kind === 'one'
        ? { kind: 'one', slot: scope.slot }
        : { kind: 'all' },
      account,
      entries,
    };
})();
}

  async checkSyncBaseline(
    baseline: SlotSyncBaseline,
    signal?: AbortSignal,
  ): Promise<
    { kind: 'unchanged' }
    | { kind: 'auth_changed' }
    | { kind: 'slot_changed' }
  > {
signal?.throwIfAborted();
assertSyncScope(baseline.scope, this.store.path);
const snapshot = await this.store.read();
const latestAccount = projectCliAuthBaseline(snapshot.config);
return (!isDeepStrictEqual(latestAccount, baseline.account)) ? (() => {
      return { kind: 'auth_changed' };
    })() : (async () => {
const latestEntries = slotEntries(readSlots(snapshot.config, snapshot.path));
return (baseline.scope.kind === 'one') ? (() => {
      const original = entryForSlot(baseline.entries, baseline.scope.slot);
      const latest = entryForSlot(latestEntries, baseline.scope.slot);
      return isDeepStrictEqual(original?.binding, latest?.binding)
        ? { kind: 'unchanged' }
        : { kind: 'slot_changed' };
    })() : (() => {
const original = currentAccountSlots(baseline.entries, baseline.account.auth);
const latest = currentAccountSlots(latestEntries, baseline.account.auth);
return isDeepStrictEqual(original, latest)
      ? { kind: 'unchanged' }
      : { kind: 'slot_changed' };
})();
})();
}

  async applyPulledSlots(options: {
    baseline: SlotSyncBaseline;
    slots: readonly SyncedSlot[];
    signal?: AbortSignal;
  }): Promise<
    | { kind: 'saved'; slots: SlotListEntry[] }
    | { kind: 'auth_changed' }
    | { kind: 'slot_changed' }
    | { kind: 'foreign_slot_conflict'; slots: number[] }
    | { kind: 'cloud_slot_missing' }
  > {
    options.signal?.throwIfAborted();
    assertSyncScope(options.baseline.scope, this.store.path);
    const incoming = parseSyncedSlots(options.slots);
    let selected: SyncedSlot | undefined;
    const oneScope = options.baseline.scope as Extract<SlotSyncScope, { kind: 'one' }>;
    for (let __policyOnce2 = (options.baseline.scope.kind === 'one') ? 1 : 0; __policyOnce2-- > 0;) {
      const slot = oneScope.slot;
      selected = incoming.find((entry) => entry.slot === slot);
      for (let __policyOnce4 = (!selected) ? 1 : 0; __policyOnce4-- > 0;) {
        return { kind: 'cloud_slot_missing' };
      }
    }

    return this.store.update<
      | { kind: 'saved'; slots: SlotListEntry[] }
      | { kind: 'auth_changed' }
      | { kind: 'slot_changed' }
      | { kind: 'foreign_slot_conflict'; slots: number[] }
    >((latest) => {
const latestAccount = projectCliAuthBaseline(latest);
return (!isDeepStrictEqual(latestAccount, options.baseline.account)) ? (() => {
        return { value: { kind: 'auth_changed' }, changed: false };
      })() : (() => {
const slots = readSlots(latest, this.store.path);
const latestEntries = slotEntries(slots);
for (const __policyCond3 of [(options.baseline.scope.kind === 'one')]) { for (let __policyOnce3 = __policyCond3 ? 1 : 0; __policyOnce3-- > 0;) {
        const original = entryForSlot(
          options.baseline.entries,
          oneScope.slot,
        );
        const current = entryForSlot(latestEntries, oneScope.slot);
        for (let __policyOnce5 = (!isDeepStrictEqual(original?.binding, current?.binding)) ? 1 : 0; __policyOnce5-- > 0;) {
          return { value: { kind: 'slot_changed' }, changed: false };
        }
      } for (let __policyElse3 = __policyCond3 ? 0 : 1; __policyElse3-- > 0;) {
        const original = currentAccountSlots(
          options.baseline.entries,
          options.baseline.account.auth,
        );
        const current = currentAccountSlots(
          latestEntries,
          options.baseline.account.auth,
        );
        for (let __policyOnce6 = (!isDeepStrictEqual(original, current)) ? 1 : 0; __policyOnce6-- > 0;) {
          return { value: { kind: 'slot_changed' }, changed: false };
        }
      } }
const conflictCandidates = options.baseline.scope.kind === 'one'
        ? [selected!]
        : incoming;
const conflicts = conflictCandidates
        .filter((slot) => {
          const occupant = slots[String(slot.slot)];
          return occupant !== undefined
            && !belongsToAccount(occupant, options.baseline.account.auth);
        })
        .map((slot) => slot.slot)
        .sort((left, right) => left - right);
return (conflicts.length > 0) ? (() => {
        return {
          value: { kind: 'foreign_slot_conflict', slots: conflicts },
          changed: false,
        };
      })() : (() => {
const nextSlots: JsonObject = {};
((options.baseline.scope.kind === 'one') ? (() => {
        Object.assign(nextSlots, slots);
        nextSlots[String(selected!.slot)] = localBinding(
          selected!,
          options.baseline.account.auth,
        );
      })() : (() => {
        for (const [key, value] of Object.entries(slots)) {
          ((!belongsToAccount(value, options.baseline.account.auth)) ? (() => {
            nextSlots[key] = value;
          })() : undefined);
        }
        for (const slot of incoming) {
          nextSlots[String(slot.slot)] = localBinding(
            slot,
            options.baseline.account.auth,
          );
        }
      })());
return (isDeepStrictEqual(slots, nextSlots)) ? (() => {
        return {
          value: { kind: 'saved', slots: slotEntries(slots) },
          changed: false,
        };
      })() : (() => {
const writable = writeSlots(latest, this.store.path);
for (const key of Object.keys(writable)) delete writable[key];
Object.assign(writable, nextSlots);
return {
        value: { kind: 'saved', slots: slotEntries(writable) },
        changed: true,
      };
})();
})();
})();
}, options.signal);
  }

  async saveIfUnchanged(options: {
    slot: number;
    expected: CliSlotBinding | undefined;
    binding: CliSlotBinding;
    signal?: AbortSignal;
  }): Promise<SaveSlotResult> {
    assertSlot(options.slot, this.store.path);
    return this.store.update<SaveSlotResult>((latest) => {
const slots = writeSlots(latest, this.store.path);
const current = slots[String(options.slot)] as CliSlotBinding | undefined;
return (!isDeepStrictEqual(current, options.expected)) ? (() => {
        return {
          value: { kind: 'slot_changed', current },
          changed: false,
        };
      })() : (() => {
slots[String(options.slot)] = options.binding;
return {
        value: { kind: 'saved', slot: options.slot, binding: options.binding },
        changed: true,
      };
})();
}, options.signal);
  }

  async renameIfUnchanged(options: {
    slot: number;
    expectedOriginal: CliSlotBinding | undefined;
    alias: string;
    signal?: AbortSignal;
  }): Promise<SaveSlotResult | { kind: 'slot_missing' }> {
    options.signal?.throwIfAborted();
    assertSlot(options.slot, this.store.path);
    const alias = normalizeSlotAlias(options.alias);
    return this.store.update<SaveSlotResult | { kind: 'slot_missing' }>((latest) => {
const slots = writeSlots(latest, this.store.path);
const current = slots[String(options.slot)] as CliSlotBinding | undefined;
return (current === undefined) ? (() => {
        return {
          value: isDeepStrictEqual(current, options.expectedOriginal)
            ? { kind: 'slot_missing' }
            : { kind: 'slot_changed', current },
          changed: false,
        };
      })() : (!isDeepStrictEqual(current, options.expectedOriginal)) ? (() => {
        return {
          value: { kind: 'slot_changed', current },
          changed: false,
        };
      })() : (() => {
const binding = { ...current, alias };
return (isDeepStrictEqual(current, binding)) ? (() => {
        return {
          value: { kind: 'saved', slot: options.slot, binding },
          changed: false,
        };
      })() : (() => {
slots[String(options.slot)] = binding;
return {
        value: { kind: 'saved', slot: options.slot, binding },
        changed: true,
      };
})();
})();
}, options.signal);
  }
}
