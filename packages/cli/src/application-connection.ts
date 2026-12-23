// @policy-table
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { AuthenticatedAccount } from './account-client.js';
import {
  SessionConnection,
  type SessionConnectionServer,
  type SessionConnectionRouteOptions,
} from './connection.js';
import { createNodeTraversalFactory } from './node-platform.js';

const require = createRequire(import.meta.url);
const { WebSocket } = require('ws') as {
  WebSocket: new (url: string) => unknown;
};

interface LazyWrtcModule {
  RTCPeerConnection: new (config: unknown) => unknown;
  RTCSessionDescription: new (init: unknown) => unknown;
  RTCIceCandidate: new (init: unknown) => unknown;
}

let cachedWrtcModule: LazyWrtcModule | null = null;

function loadWrtcModule(): LazyWrtcModule {
  ((!cachedWrtcModule) ? (() => {
    const loaded = require('@roamhq/wrtc') as LazyWrtcModule | { default?: LazyWrtcModule };
    cachedWrtcModule = ('default' in loaded && loaded.default) ? loaded.default : (loaded as LazyWrtcModule);
  })() : undefined);
  return cachedWrtcModule;
}

function createLazyWrtcConstructor<K extends keyof LazyWrtcModule>(key: K): new (arg: unknown) => unknown {
  return new Proxy(function LazyWrtcCtor() {}, {
    construct(_target, args) {
      const Ctor = loadWrtcModule()[key];
      return Reflect.construct(Ctor, args);
    },
  }) as unknown as new (arg: unknown) => unknown;
}

function abortError() {
  return new DOMException('application connection was aborted', 'AbortError');
}

export async function createApplicationConnection(
  account: AuthenticatedAccount,
  server: SessionConnectionServer,
  signal?: AbortSignal,
  options: SessionConnectionRouteOptions = {},
): Promise<SessionConnection> {
return (signal?.aborted) ? (() => {
    throw abortError();
  })() : (async () => {
const clientInstanceId = randomUUID();
const traversalFactory = createNodeTraversalFactory({
    WebSocket,
    RTCPeerConnection: createLazyWrtcConstructor('RTCPeerConnection'),
    RTCSessionDescription: createLazyWrtcConstructor('RTCSessionDescription'),
    RTCIceCandidate: createLazyWrtcConstructor('RTCIceCandidate'),
  });
const connection = new SessionConnection({
    account,
    server,
    routeHealthScope: {
      accountId: account.user.id,
      daemonHostId: server.daemonHostId,
    },
    traversalFactory,
    clientInstanceId,
    rtcIceTransportPolicy: options.rtcIceTransportPolicy,
  });
try {
    for (const __policyCond2 of [(!signal)]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      await connection.ready();
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
      const liveSignal = signal!;
      await new Promise<void>((resolve, reject) => {
const onAbort = () => {
          connection.close('application-aborted');
          reject(abortError());
        };
const settle = (action: () => void) => {
          liveSignal.removeEventListener('abort', onAbort);
          action();
        };
liveSignal.addEventListener('abort', onAbort, { once: true });
return (liveSignal.aborted) ? (() => {
          onAbort();
          return;
        })() : (() => {
connection.ready().then(
          () => settle(resolve),
          (error) => settle(() => reject(error)),
        );
})();
});
    } }
  } catch (error) {
    connection.close('application-connection-failed');
    throw error;
  }
return connection;
})();
}
