import { resolveDefaultBrowserStorage } from '@zterm/shared';
import {
  TraversalRouteHealthCache as SharedTraversalRouteHealthCache,
  type TraversalRouteHealthCacheOptions,
} from '../../../../packages/shared/src/connection/traversal/route-health-cache';

export { buildTraversalRouteHealthKey } from '../../../../packages/shared/src/connection/traversal/route-health-cache';
export type {
  TraversalRouteHealthCacheOptions,
  TraversalRouteHealthScope,
  TraversalRouteHealthStorage,
} from '../../../../packages/shared/src/connection/traversal/route-health-cache';

export class TraversalRouteHealthCache extends SharedTraversalRouteHealthCache {
  public constructor(options: TraversalRouteHealthCacheOptions = {}) {
    super({
      ...options,
      storage: options.storage === undefined ? resolveDefaultBrowserStorage() : options.storage,
    });
  }
}

export const defaultTraversalRouteHealthCache = new TraversalRouteHealthCache();
