export const MOBILE_BRIDGE_CONFIG = {
  defaultBridgePort: 3333,
  defaultMediaRsPort: 3334,
  daemonHost: '0.0.0.0',
  defaultTerminalCacheLines: 1000,
  defaultRelayHost: 'relay.codewhisper.cc',
  defaultRelayPort: 18443,
} as const;

export const DEFAULT_BRIDGE_PORT = MOBILE_BRIDGE_CONFIG.defaultBridgePort;
export const DEFAULT_MEDIA_RS_PORT = MOBILE_BRIDGE_CONFIG.defaultMediaRsPort;
export const DEFAULT_DAEMON_HOST = MOBILE_BRIDGE_CONFIG.daemonHost;
export const DEFAULT_DAEMON_PORT = MOBILE_BRIDGE_CONFIG.defaultBridgePort;
export const DEFAULT_TERMINAL_CACHE_LINES = MOBILE_BRIDGE_CONFIG.defaultTerminalCacheLines;
export const DEFAULT_RELAY_HOST = MOBILE_BRIDGE_CONFIG.defaultRelayHost;
export const DEFAULT_RELAY_PORT = MOBILE_BRIDGE_CONFIG.defaultRelayPort;
export const DEFAULT_RELAY_BASE_URL = `https://${DEFAULT_RELAY_HOST}:${DEFAULT_RELAY_PORT}/relay/`;
export const WTERM_CONFIG_DISPLAY_PATH = '~/.zterm/config.json';

export function buildDaemonSessionName(port: number = DEFAULT_DAEMON_PORT) {
  return `zterm-daemon-${port}`;
}

export const DEFAULT_DAEMON_SESSION_NAME = buildDaemonSessionName();
export const BRIDGE_URL_PLACEHOLDER = `ws://host:${DEFAULT_BRIDGE_PORT}`;

export function withDefaultBridgePort(port?: number | null) {
  return port || DEFAULT_BRIDGE_PORT;
}
