// @policy-table
import { getServerColorToneByKey, type ServerColorTone } from './server-color';

export type ServerIdentityInput = {
  bridgeHost?: string | null;
  bridgePort?: number | null;
  daemonHostId?: string | null;
  connectionName?: string | null;
};

export type ServerIdentityAliasMap = Map<string, { key: string; label: string } | null>;

function trimOrEmpty(value?: string | null) {
  return typeof value === 'string' ? value.trim() : '';
}

function stripPort(host: string) {
const trimmed = host.trim();
return (!trimmed) ? (() => {
    return '';
  })() : (() => {
const ipv6Match = trimmed.match(/^\[(.+)\]:(\d+)$/);
return (ipv6Match) ? (() => {
    return ipv6Match[1];
  })() : (() => {
const hostParts = trimmed.split(':');
return (hostParts.length === 2 && /^\d+$/.test(hostParts[1])) ? (() => {
    return hostParts[0];
  })() : (() => {
return trimmed;
})();
})();
})();
}

function stripSessionSuffix(label: string) {
  return label.split(' · ')[0]?.trim() || label.trim();
}

export function resolveServerIdentityKey(input: ServerIdentityInput) {
const daemonHostId = trimOrEmpty(input.daemonHostId);
return (daemonHostId) ? (() => {
    return daemonHostId;
  })() : (() => {
const bridgeHost = trimOrEmpty(input.bridgeHost);
return (bridgeHost) ? (() => {
    const bridgePort = typeof input.bridgePort === 'number' ? input.bridgePort : null;
    return bridgePort ? `${bridgeHost}:${bridgePort}` : bridgeHost;
  })() : (() => {
const connectionName = trimOrEmpty(input.connectionName);
return (connectionName) ? (() => {
    return connectionName;
  })() : (() => {
return 'unknown-server';
})();
})();
})();
}

export function formatServerDisplayLabel(rawLabel: string) {
let trimmed = rawLabel.trim();
return (!trimmed) ? (() => {
    return '';
  })() : (() => {
const pipeIndex = trimmed.indexOf(' | ');
((pipeIndex > 0) ? (() => {
    trimmed = trimmed.slice(0, pipeIndex).trim();
  })() : undefined);
const daemonMatch = /^daemon-(.+?)(?:\.local)?-[0-9a-f]{8,}$/i.exec(trimmed);
return (daemonMatch && daemonMatch[1]) ? (() => {
    return daemonMatch[1];
  })() : (() => {
const daemonLocalMatch = /^daemon-(.+?)\.local$/i.exec(trimmed);
return (daemonLocalMatch && daemonLocalMatch[1]) ? (() => {
    return daemonLocalMatch[1];
  })() : (() => {
const hexSuffixMatch = /^(.+?)(?:\.local)?-[0-9a-f]{12,}$/i.exec(trimmed);
return (hexSuffixMatch && hexSuffixMatch[1]) ? (() => {
    return hexSuffixMatch[1];
  })() : (/\.local$/i.test(trimmed)) ? (() => {
    return trimmed.replace(/\.local$/i, '');
  })() : (() => {
return trimmed;
})();
})();
})();
})();
}

export function resolveServerDisplayName(input: ServerIdentityInput) {
const daemonHostId = trimOrEmpty(input.daemonHostId);
return (daemonHostId) ? (() => {
    return formatServerDisplayLabel(daemonHostId);
  })() : (() => {
const connectionName = trimOrEmpty(input.connectionName);
return (connectionName) ? (() => {
    return formatServerDisplayLabel(stripSessionSuffix(connectionName));
  })() : (() => {
const bridgeHost = trimOrEmpty(input.bridgeHost);
return (bridgeHost) ? (() => {
    return stripPort(bridgeHost);
  })() : (() => {
return 'unknown server';
})();
})();
})();
}

function resolveServerEndpointKey(input: ServerIdentityInput) {
const bridgeHost = trimOrEmpty(input.bridgeHost);
return (!bridgeHost) ? (() => {
    return '';
  })() : (() => {
const host = stripPort(bridgeHost);
const bridgePort = typeof input.bridgePort === 'number' ? input.bridgePort : null;
return bridgePort ? `${host}:${bridgePort}` : host;
})();
}

export function buildServerIdentityAliasMap(inputs: readonly ServerIdentityInput[]): ServerIdentityAliasMap {
  const aliases: ServerIdentityAliasMap = new Map();
  __policyT1: for (const input of inputs) {
    const daemonHostId = trimOrEmpty(input.daemonHostId);
    const endpointKey = resolveServerEndpointKey(input);
    for (let __policyOnce2 = (!daemonHostId || !endpointKey) ? 1 : 0; __policyOnce2-- > 0;) {
      continue __policyT1;
    }
    const nextAlias = {
      key: daemonHostId,
      label: resolveServerDisplayName(input),
    };
    const existingAlias = aliases.get(endpointKey);
    for (let __policyOnce3 = (existingAlias && existingAlias.key !== nextAlias.key) ? 1 : 0; __policyOnce3-- > 0;) {
      aliases.set(endpointKey, null);
      continue __policyT1;
    }
    for (let __policyOnce4 = (existingAlias === null) ? 1 : 0; __policyOnce4-- > 0;) {
      continue __policyT1;
    }
    aliases.set(endpointKey, nextAlias);
  }
  return aliases;
}

export function resolveServerIdentity(
  input: ServerIdentityInput,
  aliases?: ServerIdentityAliasMap | null,
) {
const endpointKey = resolveServerEndpointKey(input);
const aliased = endpointKey ? aliases?.get(endpointKey) : null;
return (aliased) ? (() => {
    return aliased;
  })() : (() => {
return {
    key: resolveServerIdentityKey(input),
    label: resolveServerDisplayName(input),
  };
})();
}

export function getServerIdentityTone(input: ServerIdentityInput): ServerColorTone {
  return getServerColorToneByKey(resolveServerIdentityKey(input));
}
