import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createEmptyLocalNetworkEndpointsSnapshot,
  probeLocalNetworkEndpoints,
  type LocalNetworkEndpointsSnapshot,
} from '@zterm/shared';
import { readNativeLocalNetworkAddresses } from '../plugins/NetworkIdentityPlugin';

let cachedSnapshot: LocalNetworkEndpointsSnapshot = createEmptyLocalNetworkEndpointsSnapshot();

export function useLocalNetworkEndpoints(active: boolean): {
  snapshot: LocalNetworkEndpointsSnapshot;
  refresh: () => void;
} {
  const [snapshot, setSnapshot] = useState<LocalNetworkEndpointsSnapshot>(() => cachedSnapshot);
  const requestGenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(() => {
    const gen = requestGenRef.current + 1;
    requestGenRef.current = gen;
    const pendingState: LocalNetworkEndpointsSnapshot = { ...cachedSnapshot, probing: true };
    cachedSnapshot = pendingState;
    setSnapshot(pendingState);
    void probeLocalNetworkEndpoints({
      readNativeAddresses: readNativeLocalNetworkAddresses,
    }).then((next) => {
      const canApply = mountedRef.current && requestGenRef.current === gen;
      cachedSnapshot = canApply ? next : cachedSnapshot;
      return canApply ? setSnapshot(next) : undefined;
    });
  }, []);

  useEffect(() => {
    const handleChange = () => refresh();
    const bind = () => {
      refresh();
      window.addEventListener('online', handleChange);
      window.addEventListener('offline', handleChange);
      window.addEventListener('zterm-native-network-change', handleChange);
      return () => {
        window.removeEventListener('online', handleChange);
        window.removeEventListener('offline', handleChange);
        window.removeEventListener('zterm-native-network-change', handleChange);
      };
    };
    return active ? bind() : undefined;
  }, [active, refresh]);

  return { snapshot, refresh };
}
