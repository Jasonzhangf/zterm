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
  computeHubPopoverBounds,
  HUB_POPOVER_HEIGHT,
  HUB_POPOVER_WIDTH,
  isIgnorableInboxFileName,
};
export type HubFloatingOrbController = DesktopHubFloatingOrbController;
export type RecentInboxItem = RecentHubInboxItem;

const MAC_ADAPTER: DesktopHubElectronAdapter = {
  platformGlobalKey: 'ztermMac',
  fontFamily: '-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif',
  allWorkspacesFloating: true,
  roundedCornersFalse: true,
  acceptFirstMouse: true,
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

export function createHubFloatingOrbController(options: {
  readonly statePath: string;
  readonly preloadPath: string;
  readonly rendererIndexPath: string;
  readonly getDevServerUrl: () => string | null;
  readonly inboxDir?: string;
}): HubFloatingOrbController {
  return createDesktopHubFloatingOrbController(MAC_ADAPTER, options);
}
