import { BrowserWindow, Notification, screen, shell } from 'electron';
import {
  computeHubPopoverBounds,
  createDesktopHubFloatingOrbController,
  HUB_POPOVER_HEIGHT,
  HUB_POPOVER_WIDTH,
  isIgnorableInboxFileName,
  type DesktopHubElectronAdapter,
  type DesktopHubFloatingOrbController,
  type DesktopHubWindowLike,
  type RecentHubInboxItem,
} from '@zterm/desktop-gateway';

export {
  computeHubPopoverBounds as computeWindowsHubPopoverBounds,
  HUB_POPOVER_HEIGHT as WIN_HUB_POPOVER_HEIGHT,
  HUB_POPOVER_WIDTH as WIN_HUB_POPOVER_WIDTH,
  isIgnorableInboxFileName as isIgnorableWindowsInboxFileName,
};
export type WindowsHubFloatingOrbController = DesktopHubFloatingOrbController;
export type WindowsRecentInboxItem = RecentHubInboxItem;

const WIN_ADAPTER: DesktopHubElectronAdapter = {
  platformGlobalKey: 'ztermWindows',
  fontFamily: '"Segoe UI","PingFang SC",sans-serif',
  allWorkspacesFloating: false,
  createWindow: (opts) => new BrowserWindow(opts) as unknown as DesktopHubWindowLike,
  getPrimaryWorkArea: () => screen.getPrimaryDisplay().workArea,
  getDisplayWorkAreaForRect: (rect) => screen.getDisplayMatching(rect).workArea,
  isNotificationSupported: () => Notification.isSupported(),
  showNotification: (title, body, onClick) => {
    const notif = new Notification({ title, body });
    notif.on('click', onClick);
    notif.show();
  },
  showItemInFolder: (fullPath) => shell.showItemInFolder(fullPath),
};

export function createWindowsHubFloatingOrbController(options: {
  readonly statePath: string;
  readonly preloadPath: string;
  readonly rendererIndexPath: string;
  readonly getDevServerUrl: () => string | null;
  readonly inboxDir?: string;
}): WindowsHubFloatingOrbController {
  return createDesktopHubFloatingOrbController(WIN_ADAPTER, options);
}
