// @policy-table
import { useEffect } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { parseAndroidNotificationDeepLink } from '../lib/android-notification-deep-link';
import {
  setZtermVerificationDownload,
  type ZtermVerificationDownloadTarget,
} from '../lib/zterm-verification-queue';
import { parseZtermVerificationDownloadLink } from '../lib/zterm-verification-download-link';
import { emitTerminalUiIntent } from './terminal-ui-intent-channel';

interface AppDialogState {
  tone: 'error' | 'warning' | 'success' | 'info';
  title: string;
  message: string;
}

export interface UseAppUrlAndNotificationListenersParams {
  handleImportConnectionShareLink: (url: string) =>
    | { ok: true; name: string }
    | { ok: false; error: string };
  openSessionDeepLinkRef: MutableRefObject<((targetKey: string, channelId: string, sessionName: string) => void) | null>;
  handleStoppedSessionNotificationRef: MutableRefObject<((sessionName: string) => void) | null>;
  setPendingVerificationSessionTarget: Dispatch<SetStateAction<ZtermVerificationDownloadTarget | null>>;
  setAppDialog: Dispatch<SetStateAction<AppDialogState | null>>;
}

export function useAppUrlAndNotificationListeners(
  params: UseAppUrlAndNotificationListenersParams,
): void {
  const {
    handleImportConnectionShareLink,
    openSessionDeepLinkRef,
    handleStoppedSessionNotificationRef,
    setPendingVerificationSessionTarget,
    setAppDialog,
  } = params;

  useEffect(() => {
    let disposed = false;
    let listenerHandle: { remove: () => Promise<void> | void } | null = null;
    const handleAppUrl = (url: unknown) => {
return (typeof url !== 'string' || !url.trim()) ? (() => {
        return;
      })() : (url.startsWith('zterm://file-download-verification')) ? (() => {
        const parsed = parseZtermVerificationDownloadLink(url);
        const remoteCwd = parsed.remotePath;
        const fileName = parsed.fileName;
        const size = parsed.size;
        console.log('[zterm:file-download-verification]', { remoteCwd, fileName, size, url });
        setZtermVerificationDownload({
          remotePath: remoteCwd,
          fileName: fileName || '',
          size,
        });
        setPendingVerificationSessionTarget((current) => {
return (current?.remotePath === remoteCwd
            && current.fileName === fileName
            && current.size === size) ? (() => {
            return current;
          })() : (() => {
return {
            remotePath: remoteCwd,
            fileName: fileName || '',
            size,
          };
})();
});
        return;
      })() : (() => {
const deepLink = parseAndroidNotificationDeepLink(url);
return (deepLink.kind === 'session-open') ? (() => {
        openSessionDeepLinkRef.current?.(
          deepLink.value.targetKey,
          deepLink.value.channelId,
          deepLink.value.sessionName,
        );
        return;
      })() : (deepLink.kind === 'invalid') ? (() => {
        setAppDialog({
          tone: 'error',
          title: '会话入口无效',
          message: deepLink.message,
        });
        return;
      })() : (!url.startsWith('zterm://connection/import') && !url.startsWith('https://zterm.app/connection/import')) ? (() => {
        return;
      })() : (() => {
const result = handleImportConnectionShareLink(url);
return (!result.ok) ? (() => {
        setAppDialog({
          tone: 'error',
          title: '导入失败',
          message: result.error,
        });
        return;
      })() : (() => {
setAppDialog({
        tone: 'success',
        title: '导入成功',
        message: `已导入连接：${result.name}`,
      });
})();
})();
})();
};
    const listenerResult = CapacitorApp.addListener('appUrlOpen', (event) => {
      handleAppUrl(event.url);
    });
    void Promise.resolve(listenerResult).then((handle) => {
return (!handle) ? (() => {
        return;
      })() : (disposed) ? (() => {
        void handle.remove();
        return;
      })() : (() => {
listenerHandle = handle;
})();
}).catch((error) => {
      setAppDialog({
        tone: 'error',
        title: '会话入口监听失败',
        message: error instanceof Error ? error.message : String(error),
      });
    });
    void (typeof CapacitorApp.getLaunchUrl === 'function'
      ? CapacitorApp.getLaunchUrl()
      : Promise.resolve({ url: undefined })).then((launch) => {
      ((!disposed && launch?.url) ? (() => {
        handleAppUrl(launch.url);
      })() : undefined);
    }).catch((error) => {
      ((!disposed) ? (() => {
        setAppDialog({
          tone: 'error',
          title: '读取启动入口失败',
          message: error instanceof Error ? error.message : String(error),
        });
      })() : undefined);
    });
    return () => {
      disposed = true;
      ((listenerHandle) ? (() => {
        void listenerHandle.remove();
      })() : undefined);
    };
  }, [handleImportConnectionShareLink, openSessionDeepLinkRef, setAppDialog, setPendingVerificationSessionTarget]);

  useEffect(() => {
return (!Capacitor.isNativePlatform()) ? (() => {
      return;
    })() : (() => {
let handle: { remove: () => Promise<void> } | null = null;
let disposed = false;
void LocalNotifications.addListener('localNotificationActionPerformed', (data: { actionId: string; notification?: { title?: string | null; extra?: Record<string, unknown> | null } }) => {
const { notification } = data;
const title = notification?.title;
const extra = notification?.extra as { kind?: string; sessionName?: string; attachmentId?: string } | undefined;
const isAttachmentNotification = extra?.kind === 'attachment'
        || (typeof title === 'string' && title.includes('附件'));
return (isAttachmentNotification) ? (() => {
        emitTerminalUiIntent({
          kind: 'open-attachment-drawer',
          ...(extra?.kind === 'attachment' && typeof extra.attachmentId === 'string'
            ? { previewAttachmentId: extra.attachmentId }
            : {}),
        });
        return;
      })() : (() => {
((extra?.kind === 'session-stopped'
        && typeof extra.sessionName === 'string'
        && extra.sessionName.trim()) ? (() => {
        handleStoppedSessionNotificationRef.current?.(extra.sessionName.trim());
      })() : undefined);
})();
}).then((listener) => {
return (disposed) ? (() => {
        void listener.remove();
        return;
      })() : (() => {
handle = listener;
})();
});
return () => {
      disposed = true;
      ((handle) ? (() => {
        void handle.remove();
      })() : undefined);
    };
})();
}, [handleStoppedSessionNotificationRef]);
}
