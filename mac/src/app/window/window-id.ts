import {
  parseMacDisplayPaneLayoutPreset,
  type MacDisplayPaneLayoutPreset,
} from './display-projection-operator';

export const MAC_BROWSER_DEV_WINDOW_ID = 'browser-dev-window';

export interface MacWindowLocationLike {
  search: string;
}

export interface MacRendererWindowDisplayContext {
  readonly windowId: string;
  readonly displayId: number | null;
  readonly layoutPreset: MacDisplayPaneLayoutPreset | null;
}

export function resolveMacRendererWindowId(locationLike: MacWindowLocationLike): string {
  const params = new URLSearchParams(locationLike.search);
  const windowId = params.get('windowId')?.trim();
  return windowId || MAC_BROWSER_DEV_WINDOW_ID;
}

export function resolveMacRendererWindowDisplayContext(
  locationLike: MacWindowLocationLike,
): MacRendererWindowDisplayContext {
  const params = new URLSearchParams(locationLike.search);
  const windowId = resolveMacRendererWindowId(locationLike);
  const rawDisplayId = Number(params.get('displayId'));
  const displayId = Number.isFinite(rawDisplayId) && rawDisplayId > 0 ? Math.trunc(rawDisplayId) : null;
  const layoutPreset = parseMacDisplayPaneLayoutPreset(params.get('layout'));
  return { windowId, displayId, layoutPreset };
}
