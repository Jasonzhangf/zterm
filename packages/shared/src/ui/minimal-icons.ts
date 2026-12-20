export type MinimalIconCategory =
  | 'navigation'
  | 'workspace'
  | 'tools'
  | 'media'
  | 'keyboard'
  | 'status';

export type MinimalIconName =
  // Navigation & Chrome
  | 'sidebar'
  | 'plus'
  | 'minus'
  | 'close'
  | 'close-window'
  | 'more'
  | 'back'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-up'
  | 'chevron-down'
  | 'check'
  | 'circle'
  | 'search'
  | 'refresh'
  | 'edit'
  | 'trash'
  | 'star'
  | 'star-filled'
  | 'pin'
  | 'lock'
  | 'unlock'
  | 'settings'
  | 'sliders'
  | 'grid'
  // Workspace & Network
  | 'network'
  | 'network-wave'
  | 'globe'
  | 'bolt'
  | 'relay'
  | 'display'
  | 'window'
  | 'split'
  | 'split-horizontal'
  | 'split-vertical'
  | 'layout-quad'
  | 'layout-single'
  | 'fullscreen'
  | 'exit-fullscreen'
  | 'minimize'
  | 'terminal'
  | 'mouse'
  // Tools, Files & Media
  | 'screenshot'
  | 'file-hub'
  | 'folder'
  | 'file'
  | 'file-text'
  | 'file-transfer'
  | 'paperclip'
  | 'upload'
  | 'download'
  | 'image'
  | 'clipboard'
  | 'copy'
  | 'paste'
  | 'mic'
  | 'mic-off'
  | 'volume-on'
  | 'volume-off'
  | 'input-compose'
  | 'send'
  // Status
  | 'info'
  | 'warning'
  | 'danger'
  // Keyboard & Keycap Symbols
  | 'keyboard'
  | 'kbd-cmd'
  | 'kbd-ctrl'
  | 'kbd-shift'
  | 'kbd-alt'
  | 'kbd-win'
  | 'kbd-enter'
  | 'kbd-backspace'
  | 'kbd-delete'
  | 'kbd-tab'
  | 'kbd-esc'
  | 'kbd-space'
  | 'kbd-caps'
  | 'kbd-combo'
  | 'kbd-combo-active'
  | 'kbd-arrow-up'
  | 'kbd-arrow-down'
  | 'kbd-arrow-left'
  | 'kbd-arrow-right'
  | 'kbd-home'
  | 'kbd-end'
  | 'kbd-page-up'
  | 'kbd-page-down'
  | 'kbd-ime'
  | 'kbd-repeat';

export interface MinimalIconSvgSpec {
  paths: readonly string[];
  filledPaths?: readonly string[];
  circles?: readonly { cx: number; cy: number; r: number; fill?: boolean }[];
  rects?: readonly { x: number; y: number; width: number; height: number; rx?: number }[];
}

export interface MinimalIconCatalogEntry {
  readonly name: MinimalIconName;
  readonly category: MinimalIconCategory;
  readonly label: string;
}

/**
 * Unified 24x24 flat borderless geometric line icon set.
 * Default 1.6px rounded monochrome stroke using `currentColor`, with zero outer
 * decorative borders baked around glyphs.
 * Single source of truth consumed by Mac, Android, and HarmonyOS UIs.
 */
export const MINIMAL_ICON_SPECS: Record<MinimalIconName, MinimalIconSvgSpec> = {
  // ---- Navigation & Chrome ----
  sidebar: {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M9 4v16'],
  },
  plus: {
    paths: ['M12 5v14', 'M5 12h14'],
  },
  minus: {
    paths: ['M5 12h14'],
  },
  close: {
    paths: ['M6 6l12 12', 'M18 6 6 18'],
  },
  'close-window': {
    rects: [{ x: 3.5, y: 4, width: 17, height: 16, rx: 2 }],
    paths: ['M9 10l6 6', 'M15 10l-6 6'],
  },
  more: {
    circles: [
      { cx: 5.5, cy: 12, r: 1.25, fill: true },
      { cx: 12, cy: 12, r: 1.25, fill: true },
      { cx: 18.5, cy: 12, r: 1.25, fill: true },
    ],
    paths: [],
  },
  back: {
    paths: ['M15 6l-6 6 6 6', 'M9 12h10'],
  },
  'chevron-left': {
    paths: ['M14.5 6 8.5 12l6 6'],
  },
  'chevron-right': {
    paths: ['M9.5 6l6 6-6 6'],
  },
  'chevron-up': {
    paths: ['M6 14.5l6-6 6 6'],
  },
  'chevron-down': {
    paths: ['M6 9.5l6 6 6-6'],
  },
  check: {
    paths: ['M5 12.5 9.5 17 19 7.5'],
  },
  circle: {
    circles: [{ cx: 12, cy: 12, r: 7.5 }],
    paths: [],
  },
  search: {
    circles: [{ cx: 11, cy: 11, r: 6.5 }],
    paths: ['M16 16l4 4'],
  },
  refresh: {
    paths: ['M20 11a8 8 0 1 0-2.3 5.6', 'M20 4v7h-7'],
  },
  edit: {
    paths: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z'],
  },
  trash: {
    paths: ['M4 7h16', 'M9.5 4h5', 'M6.5 7l.8 12.2a2 2 0 0 0 2 1.8h5.4a2 2 0 0 0 2-1.8L17.5 7', 'M10 11v5', 'M14 11v5'],
  },
  star: {
    paths: ['M12 3.5 14.6 8.8l5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8L12 3.5Z'],
  },
  'star-filled': {
    paths: [],
    filledPaths: ['M12 3.5 14.6 8.8l5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8L12 3.5Z'],
  },
  pin: {
    paths: ['M12 17v4', 'M7 10.5l1.5-5.5h7l1.5 5.5L19 13v2H5v-2l2-2.5Z'],
  },
  lock: {
    rects: [{ x: 5, y: 11, width: 14, height: 10, rx: 2 }],
    paths: ['M8 11V8a4 4 0 0 1 8 0v3'],
  },
  unlock: {
    rects: [{ x: 5, y: 11, width: 14, height: 10, rx: 2 }],
    paths: ['M8 11V8a4 4 0 0 1 7.6-1.7'],
  },
  settings: {
    circles: [{ cx: 12, cy: 12, r: 3 }],
    paths: [
      'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z',
    ],
  },
  sliders: {
    paths: ['M4 7h9', 'M17 7h3', 'M4 12h3', 'M11 12h9', 'M4 17h11', 'M19 17h1'],
    circles: [
      { cx: 15, cy: 7, r: 2 },
      { cx: 9, cy: 12, r: 2 },
      { cx: 17, cy: 17, r: 2 },
    ],
  },
  grid: {
    rects: [
      { x: 4, y: 4, width: 6.5, height: 6.5, rx: 1.5 },
      { x: 13.5, y: 4, width: 6.5, height: 6.5, rx: 1.5 },
      { x: 4, y: 13.5, width: 6.5, height: 6.5, rx: 1.5 },
      { x: 13.5, y: 13.5, width: 6.5, height: 6.5, rx: 1.5 },
    ],
    paths: [],
  },

  // ---- Workspace & Network ----
  network: {
    paths: ['M4.5 16.5a10 10 0 0 1 15 0', 'M7.5 13.5a6 6 0 0 1 9 0', 'M10.5 10.5a2 2 0 0 1 3 0'],
    circles: [{ cx: 12, cy: 19, r: 1, fill: true }],
  },
  'network-wave': {
    paths: ['M2.5 13.5h3.5l2-6.5 3.6 10.5 3.1-7.5 2 3.5h4.8'],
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
  display: {
    rects: [{ x: 3, y: 4, width: 18, height: 12, rx: 2 }],
    paths: ['M8 20h8', 'M12 16v4'],
  },
  window: {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M3 9h18', 'M6.5 6.5h.01', 'M9.5 6.5h.01'],
  },
  split: {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M12 4v16'],
  },
  'split-horizontal': {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M3 12h18'],
  },
  'split-vertical': {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M12 4v16'],
  },
  'layout-quad': {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M12 4v16', 'M3 12h18'],
  },
  'layout-single': {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: [],
  },
  fullscreen: {
    paths: ['M8 4H4v4', 'M16 4h4v4', 'M8 20H4v-4', 'M16 20h4v-4'],
  },
  'exit-fullscreen': {
    paths: ['M4 8h4V4', 'M20 8h-4V4', 'M4 16h4v4', 'M20 16h-4v4'],
  },
  minimize: {
    paths: ['M5 12h14'],
  },
  terminal: {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    paths: ['M7 9l3 3-3 3', 'M12 15h5'],
  },
  mouse: {
    rects: [{ x: 6.5, y: 3, width: 11, height: 18, rx: 5.5 }],
    paths: ['M12 7v3.5'],
  },

  // ---- Tools, Files & Media ----
  screenshot: {
    paths: ['M4 8h3l2-3h6l2 3h3v11H4Z'],
    circles: [{ cx: 12, cy: 13, r: 3 }],
  },
  'file-hub': {
    paths: ['M4 8.5L12 4l8 4.5v7L12 20l-8-4.5v-7Z', 'M4 8.5l8 4.5 8-4.5', 'M12 13v7'],
  },
  folder: {
    paths: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z'],
  },
  file: {
    paths: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z', 'M14 3v5h5'],
  },
  'file-text': {
    paths: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z', 'M14 3v5h5', 'M8.5 13h7', 'M8.5 16.5h4.5'],
  },
  'file-transfer': {
    paths: [
      'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
      'M9.5 14.5v-4m0 0-1.5 1.5m1.5-1.5 1.5 1.5',
      'M14.5 10.5v4m0 0-1.5-1.5m1.5 1.5 1.5-1.5',
    ],
  },
  paperclip: {
    paths: ['M21 11.2 12.2 20a5 5 0 0 1-7.1-7.1l9.2-9.2a3.3 3.3 0 0 1 4.7 4.7l-9.2 9.2a1.7 1.7 0 0 1-2.4-2.4l8.5-8.5'],
  },
  upload: {
    paths: ['M12 15V4', 'M7.5 8.5 12 4l4.5 4.5', 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2'],
  },
  download: {
    paths: ['M12 4v11', 'M7.5 10.5 12 15l4.5-4.5', 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2'],
  },
  image: {
    rects: [{ x: 3, y: 4, width: 18, height: 16, rx: 2 }],
    circles: [{ cx: 8.5, cy: 9.5, r: 1.5 }],
    paths: ['M21 15l-4.5-4.5L7 20'],
  },
  clipboard: {
    rects: [{ x: 5, y: 5, width: 14, height: 16, rx: 2 }],
    paths: ['M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1', 'M9 11h6', 'M9 15h4'],
  },
  copy: {
    rects: [{ x: 9, y: 9, width: 11, height: 11, rx: 2 }],
    paths: ['M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
  },
  paste: {
    rects: [{ x: 5, y: 5, width: 14, height: 16, rx: 2 }],
    paths: ['M9 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1', 'M12 10v6', 'M9.5 13.5 12 16l2.5-2.5'],
  },
  mic: {
    rects: [{ x: 9, y: 3, width: 6, height: 11, rx: 3 }],
    paths: ['M5 11a7 7 0 0 0 14 0', 'M12 18v3', 'M8.5 21h7'],
  },
  'mic-off': {
    paths: ['M9 9v2a3 3 0 0 0 5.1 2.1', 'M9 5.5A3 3 0 0 1 15 6v4.5', 'M5 11a7 7 0 0 0 11.9 5', 'M12 18v3', 'M8.5 21h7', 'M4 4l16 16'],
  },
  'volume-on': {
    paths: ['M11 5 6 9H3v6h3l5 4V5Z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M18.5 6a8.5 8.5 0 0 1 0 12'],
  },
  'volume-off': {
    paths: ['M11 5 6 9H3v6h3l5 4V5Z', 'M21 9l-6 6', 'M15 9l6 6'],
  },
  'input-compose': {
    paths: ['M21 14a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v8Z', 'M8 9h8', 'M8 12.5h5'],
  },
  send: {
    paths: ['M21 3 10.5 13.5', 'M21 3l-6.5 18-4-7.5L3 9.5 21 3Z'],
  },

  // ---- Status ----
  info: {
    circles: [
      { cx: 12, cy: 12, r: 9 },
      { cx: 12, cy: 8.2, r: 0.75, fill: true },
    ],
    paths: ['M12 11.5v5'],
  },
  warning: {
    paths: ['M12 4 3 19.5h18L12 4Z', 'M12 10v4.2'],
    circles: [{ cx: 12, cy: 16.8, r: 0.75, fill: true }],
  },
  danger: {
    circles: [
      { cx: 12, cy: 12, r: 9 },
      { cx: 12, cy: 16, r: 0.75, fill: true },
    ],
    paths: ['M12 7.5v5.5'],
  },

  // ---- Keyboard & Keycap Symbols ----
  keyboard: {
    rects: [{ x: 3, y: 6, width: 18, height: 12, rx: 2 }],
    paths: ['M6.5 10h1', 'M10 10h1', 'M13.5 10h1', 'M17 10h.5', 'M6.5 14h8', 'M16.5 14h1'],
  },
  'kbd-cmd': {
    paths: ['M18 3a3 3 0 0 0-3 3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 0 0 0-6Z'],
  },
  'kbd-ctrl': {
    paths: ['M6 15l6-6 6 6'],
  },
  'kbd-shift': {
    paths: ['M12 4.5 4.5 12h4.2v7.5h6.6V12h4.2L12 4.5Z'],
  },
  'kbd-alt': {
    paths: ['M4 7.5h5l6 9h5', 'M15 7.5h5'],
  },
  'kbd-win': {
    paths: ['M4 5.5 10.5 4.5v6.5H4V5.5Z', 'M12.5 4.2 20 3v8h-7.5V4.2Z', 'M4 13h6.5v6.5L4 18.5V13Z', 'M12.5 13H20v8l-7.5-1.2V13Z'],
  },
  'kbd-enter': {
    paths: ['M19 6v6a2 2 0 0 1-2 2H6', 'M10 10l-4 4 4 4'],
  },
  'kbd-backspace': {
    paths: ['M20 6H9.5l-5.5 6 5.5 6H20a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1Z', 'M12.5 9.5l5 5', 'M17.5 9.5l-5 5'],
  },
  'kbd-delete': {
    paths: ['M4 6h10.5l5.5 6-5.5 6H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z', 'M7.5 9.5l5 5', 'M12.5 9.5l-5 5'],
  },
  'kbd-tab': {
    paths: ['M4 12h12', 'M12 8l4 4-4 4', 'M19.5 6.5v11'],
  },
  'kbd-esc': {
    circles: [{ cx: 12, cy: 12, r: 7.5 }],
    paths: ['M12 12l5.5-5.5', 'M14 6.5h3.5V10'],
  },
  'kbd-space': {
    paths: ['M4 13.5v2a1.5 1.5 0 0 0 1.5 1.5h13a1.5 1.5 0 0 0 1.5-1.5v-2'],
  },
  'kbd-caps': {
    paths: ['M12 4.5 5 11.5h4v4h6v-4h4L12 4.5Z', 'M7 19h10'],
  },
  'kbd-combo': {
    rects: [{ x: 4, y: 4, width: 16, height: 16, rx: 3.5 }],
    paths: ['M12 8.5v7', 'M8.5 12h7'],
  },
  'kbd-combo-active': {
    rects: [{ x: 4, y: 4, width: 16, height: 16, rx: 3.5 }],
    paths: ['M8 12.2 10.8 15l5.2-6'],
  },
  'kbd-arrow-up': {
    paths: ['M12 19V5.5', 'M6.5 11 12 5.5l5.5 5.5'],
  },
  'kbd-arrow-down': {
    paths: ['M12 5v13.5', 'M6.5 13 12 18.5l5.5-5.5'],
  },
  'kbd-arrow-left': {
    paths: ['M19 12H5.5', 'M11 6.5 5.5 12l5.5 5.5'],
  },
  'kbd-arrow-right': {
    paths: ['M5 12h13.5', 'M13 6.5 18.5 12 13 17.5'],
  },
  'kbd-home': {
    paths: ['M17.5 17.5 6.5 6.5', 'M6.5 14V6.5H14'],
  },
  'kbd-end': {
    paths: ['M6.5 6.5l11 11', 'M10 17.5h7.5V10'],
  },
  'kbd-page-up': {
    paths: ['M7 11.5 12 6.5l5 5', 'M7 17l5-5 5 5'],
  },
  'kbd-page-down': {
    paths: ['M7 7l5 5 5-5', 'M7 12.5l5 5 5-5'],
  },
  'kbd-ime': {
    rects: [{ x: 3, y: 5, width: 18, height: 14, rx: 2.5 }],
    paths: ['M7 15.5l2.5-7 2.5 7', 'M7.9 13.3h3.2', 'M15 9.5h2.5', 'M16.2 9.5v6'],
  },
  'kbd-repeat': {
    paths: ['M17 2l4 4-4 4', 'M3 11v-1a4 4 0 0 1 4-4h14', 'M7 22l-4-4 4-4', 'M21 13v1a4 4 0 0 1-4 4H3'],
  },
};

export const MINIMAL_ICON_CATALOG: readonly MinimalIconCatalogEntry[] = Object.freeze([
  // Navigation & Chrome
  { name: 'sidebar', category: 'navigation', label: '侧边栏' },
  { name: 'plus', category: 'navigation', label: '新建' },
  { name: 'minus', category: 'navigation', label: '减少' },
  { name: 'close', category: 'navigation', label: '关闭' },
  { name: 'close-window', category: 'navigation', label: '关闭窗口' },
  { name: 'more', category: 'navigation', label: '更多' },
  { name: 'back', category: 'navigation', label: '返回' },
  { name: 'chevron-left', category: 'navigation', label: '向左' },
  { name: 'chevron-right', category: 'navigation', label: '向右' },
  { name: 'chevron-up', category: 'navigation', label: '向上' },
  { name: 'chevron-down', category: 'navigation', label: '向下' },
  { name: 'check', category: 'navigation', label: '勾选' },
  { name: 'circle', category: 'navigation', label: '未选' },
  { name: 'search', category: 'navigation', label: '搜索' },
  { name: 'refresh', category: 'navigation', label: '刷新' },
  { name: 'edit', category: 'navigation', label: '编辑' },
  { name: 'trash', category: 'navigation', label: '删除' },
  { name: 'star', category: 'navigation', label: '收藏' },
  { name: 'star-filled', category: 'navigation', label: '已收藏' },
  { name: 'pin', category: 'navigation', label: '置顶' },
  { name: 'lock', category: 'navigation', label: '锁定' },
  { name: 'unlock', category: 'navigation', label: '解锁' },
  { name: 'settings', category: 'navigation', label: '设置' },
  { name: 'sliders', category: 'navigation', label: '工具' },
  { name: 'grid', category: 'navigation', label: '布局网格' },
  // Workspace & Network
  { name: 'network', category: 'workspace', label: '网络信号' },
  { name: 'network-wave', category: 'workspace', label: '网络状态' },
  { name: 'globe', category: 'workspace', label: '公网' },
  { name: 'bolt', category: 'workspace', label: '直连' },
  { name: 'relay', category: 'workspace', label: '中继' },
  { name: 'display', category: 'workspace', label: '显示器' },
  { name: 'window', category: 'workspace', label: '应用窗口' },
  { name: 'split', category: 'workspace', label: '分屏' },
  { name: 'split-horizontal', category: 'workspace', label: '上下分屏' },
  { name: 'split-vertical', category: 'workspace', label: '左右分屏' },
  { name: 'layout-quad', category: 'workspace', label: '四格布局' },
  { name: 'layout-single', category: 'workspace', label: '单格布局' },
  { name: 'fullscreen', category: 'workspace', label: '全屏' },
  { name: 'exit-fullscreen', category: 'workspace', label: '退出全屏' },
  { name: 'minimize', category: 'workspace', label: '最小化' },
  { name: 'terminal', category: 'workspace', label: '终端' },
  { name: 'mouse', category: 'workspace', label: '虚拟鼠标' },
  // Tools, Files & Media
  { name: 'screenshot', category: 'tools', label: '截图' },
  { name: 'file-hub', category: 'tools', label: '中转站' },
  { name: 'folder', category: 'tools', label: '文件夹' },
  { name: 'file', category: 'tools', label: '文件' },
  { name: 'file-text', category: 'tools', label: '文本' },
  { name: 'file-transfer', category: 'tools', label: '文件传输' },
  { name: 'paperclip', category: 'tools', label: '附件' },
  { name: 'upload', category: 'tools', label: '上传' },
  { name: 'download', category: 'tools', label: '下载' },
  { name: 'image', category: 'media', label: '图片' },
  { name: 'clipboard', category: 'tools', label: '剪贴板' },
  { name: 'copy', category: 'tools', label: '复制' },
  { name: 'paste', category: 'tools', label: '粘贴' },
  { name: 'mic', category: 'media', label: '麦克风' },
  { name: 'mic-off', category: 'media', label: '静音麦克风' },
  { name: 'volume-on', category: 'media', label: '开启声音' },
  { name: 'volume-off', category: 'media', label: '静音' },
  { name: 'input-compose', category: 'tools', label: '文本输入' },
  { name: 'send', category: 'tools', label: '发送' },
  // Status
  { name: 'info', category: 'status', label: '信息' },
  { name: 'warning', category: 'status', label: '警告' },
  { name: 'danger', category: 'status', label: '错误' },
  // Keyboard & Keycap Symbols
  { name: 'keyboard', category: 'keyboard', label: '电脑键盘' },
  { name: 'kbd-cmd', category: 'keyboard', label: 'Command' },
  { name: 'kbd-ctrl', category: 'keyboard', label: 'Control' },
  { name: 'kbd-shift', category: 'keyboard', label: 'Shift' },
  { name: 'kbd-alt', category: 'keyboard', label: 'Option / Alt' },
  { name: 'kbd-win', category: 'keyboard', label: 'Win' },
  { name: 'kbd-enter', category: 'keyboard', label: 'Enter' },
  { name: 'kbd-backspace', category: 'keyboard', label: 'Backspace' },
  { name: 'kbd-delete', category: 'keyboard', label: 'Delete' },
  { name: 'kbd-tab', category: 'keyboard', label: 'Tab' },
  { name: 'kbd-esc', category: 'keyboard', label: 'Esc' },
  { name: 'kbd-space', category: 'keyboard', label: 'Space' },
  { name: 'kbd-caps', category: 'keyboard', label: 'Caps Lock' },
  { name: 'kbd-combo', category: 'keyboard', label: '组合键' },
  { name: 'kbd-combo-active', category: 'keyboard', label: '组合键已开启' },
  { name: 'kbd-arrow-up', category: 'keyboard', label: '上' },
  { name: 'kbd-arrow-down', category: 'keyboard', label: '下' },
  { name: 'kbd-arrow-left', category: 'keyboard', label: '左' },
  { name: 'kbd-arrow-right', category: 'keyboard', label: '右' },
  { name: 'kbd-home', category: 'keyboard', label: 'Home' },
  { name: 'kbd-end', category: 'keyboard', label: 'End' },
  { name: 'kbd-page-up', category: 'keyboard', label: 'PgUp' },
  { name: 'kbd-page-down', category: 'keyboard', label: 'PgDn' },
  { name: 'kbd-ime', category: 'keyboard', label: '直输输入法' },
  { name: 'kbd-repeat', category: 'keyboard', label: '连发' },
]);
