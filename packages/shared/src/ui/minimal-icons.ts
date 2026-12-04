export type MinimalIconName =
  | 'folder'
  | 'file'
  | 'file-transfer'
  | 'mic'
  | 'network'
  | 'globe'
  | 'bolt'
  | 'relay'
  | 'settings'
  | 'volume-on'
  | 'volume-off'
  | 'fullscreen'
  | 'minimize'
  | 'display'
  | 'split'
  | 'keyboard'
  | 'clipboard'
  | 'image'
  | 'terminal'
  | 'close'
  | 'close-window'
  | 'screenshot'
  | 'more'
  | 'copy'
  | 'refresh';

export interface MinimalIconSvgSpec {
  paths: readonly string[];
  circles?: readonly { cx: number; cy: number; r: number; fill?: boolean }[];
  rects?: readonly { x: number; y: number; width: number; height: number; rx?: number }[];
}

/**
 * Unified 24x24 1.5px-stroke hollow outline icon set (Codex-style minimalist line art).
 * Single source of truth consumed by both Mac and Android UIs.
 */
export const MINIMAL_ICON_SPECS: Record<MinimalIconName, MinimalIconSvgSpec> = {
  folder: {
    paths: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z'],
  },
  file: {
    paths: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z', 'M14 3v5h5'],
  },
  'file-transfer': {
    paths: [
      'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
      'M9.5 14.5v-4m0 0-1.5 1.5m1.5-1.5 1.5 1.5',
      'M14.5 10.5v4m0 0-1.5-1.5m1.5 1.5 1.5-1.5',
    ],
  },
  mic: {
    rects: [{ x: 9, y: 3, width: 6, height: 11, rx: 3 }],
    paths: ['M5 11a7 7 0 0 0 14 0', 'M12 18v3', 'M8.5 21h7'],
  },
  network: {
    paths: ['M4.5 16.5a10 10 0 0 1 15 0', 'M7.5 13.5a6 6 0 0 1 9 0', 'M10.5 10.5a2 2 0 0 1 3 0'],
    circles: [{ cx: 12, cy: 19, r: 1, fill: true }],
  },
  globe: {
    circles: [{ cx: 12, cy: 12, r: 9 }],
    paths: ['M3.6 9h16.8', 'M3.6 15h16.8', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'],
  },
  bolt: {
    paths: ['M13 3 5 14h6l-1 7 9-11h-6l0-7Z'],
  },
  relay: {
    circles: [{ cx: 12, cy: 12, r: 2 }],
    paths: ['M16.2 7.8a6 6 0 0 1 0 8.4', 'M7.8 16.2a6 6 0 0 1 0-8.4', 'M19 5a10 10 0 0 1 0 14', 'M5 19a10 10 0 0 1 0-14'],
  },
  settings: {
    circles: [{ cx: 12, cy: 12, r: 3 }],
    paths: [
      'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
    ],
  },
  'volume-on': {
    paths: ['M11 5 6 9H3v6h3l5 4V5Z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M18.5 6a8.5 8.5 0 0 1 0 12'],
  },
  'volume-off': {
    paths: ['M11 5 6 9H3v6h3l5 4V5Z', 'M21 9l-6 6', 'M15 9l6 6'],
  },
  fullscreen: {
    paths: ['M8 4H4v4', 'M16 4h4v4', 'M8 20H4v-4', 'M16 20h4v-4'],
  },
  minimize: {
    paths: ['M5 12h14'],
  },
  display: {
    rects: [{ x: 3, y: 4, width: 18, height: 12, rx: 2 }],
    paths: ['M8 20h8', 'M12 16v4'],
  },
  split: {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M12 4v16'],
  },
  keyboard: {
    rects: [{ x: 3, y: 6, width: 18, height: 12, rx: 2 }],
    paths: ['M6 10h1', 'M10 10h1', 'M14 10h1', 'M17 10h1', 'M6 14h8', 'M16 14h2'],
  },
  clipboard: {
    rects: [{ x: 5, y: 5, width: 14, height: 16, rx: 2 }],
    paths: ['M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1', 'M9 11h6', 'M9 15h4'],
  },
  image: {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    circles: [{ cx: 8.5, cy: 9.5, r: 1.5 }],
    paths: ['M21 15l-4.5-4.5L7 20'],
  },
  terminal: {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M7 9l3 3-3 3', 'M12 15h5'],
  },
  close: {
    paths: ['M6 6l12 12', 'M18 6 6 18'],
  },
  'close-window': {
    rects: [{ x: 3.5, y: 4, width: 17, height: 16, rx: 2 }],
    paths: ['M9 10l6 6', 'M15 10l-6 6'],
  },
  screenshot: {
    paths: ['M4 8h3l2-3h6l2 3h3v11H4Z'],
    circles: [{ cx: 12, cy: 13, r: 3 }],
  },
  more: {
    circles: [
      { cx: 6, cy: 12, r: 1, fill: true },
      { cx: 12, cy: 12, r: 1, fill: true },
      { cx: 18, cy: 12, r: 1, fill: true },
    ],
    paths: [],
  },
  copy: {
    rects: [{ x: 9, y: 9, width: 11, height: 11, rx: 2 }],
    paths: ['M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  },
  refresh: {
    paths: ['M20 11a8 8 0 1 0-2.3 5.6', 'M20 4v7h-7'],
  },
};
