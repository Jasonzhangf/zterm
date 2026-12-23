// @policy-table
import { useLayoutEffect, useRef } from 'react';

export const useRemoteWindowLockedPortal = (embedded: boolean, active: boolean, fullscreen: boolean, onRelocated?: () => void) => {
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const lastParentRef = useRef<HTMLElement | null>(null);
  const onRelocatedRef = useRef(onRelocated);
  onRelocatedRef.current = onRelocated;
  ((embedded && typeof document !== 'undefined' && !hostRef.current) ? (() => {
    const host = document.createElement('div');
    host.dataset.testid = 'remote-window-locked-portal-host';
    host.style.width = '100%';
    host.style.height = '100%';
    host.style.minHeight = '0';
    hostRef.current = host;
  })() : undefined);
  useLayoutEffect(() => {
return (!embedded || typeof document === 'undefined') ? (() => { return; })() : (() => {
const host = hostRef.current;
const parent = fullscreen ? document.body : anchorRef.current;
return (!host || !parent) ? (() => { return; })() : (() => {
const relocated = lastParentRef.current !== null && lastParentRef.current !== parent;
parent.appendChild(host);
lastParentRef.current = parent;
((relocated) ? (() => { onRelocatedRef.current?.(); })() : undefined);
return () => {
      ((host.parentNode === parent) ? (() => { parent.removeChild(host); })() : undefined);
    };
})();
})();
}, [active, embedded, fullscreen]);
  return [anchorRef, hostRef.current] as const;
};
