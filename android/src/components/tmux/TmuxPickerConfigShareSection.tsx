// @policy-table
import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { buildConnectionConfigShareLink } from '@zterm/shared';
import { mobileTheme } from '../../lib/mobile-ui';
import type { ConfigShareQuickAction, ConfigShareShortcutAction, Host } from '../../lib/types';
import { decodeQrImageFile } from './tmux-session-picker-helpers';
import { AmbientButton, AmbientInput, AmbientTextarea } from '../ambient';

type ShareScope = 'all' | 'single';

export interface TmuxPickerConfigShareSectionProps {
  open: boolean;
  shareableHosts: Host[];
  quickActions: ConfigShareQuickAction[];
  shortcutActions: ConfigShareShortcutAction[];
  onImportConnectionLink?: (input: string) => { ok: true; name: string } | { ok: false; error: string };
}

/**
 * Single owner for the Connection Config Share & QR Import card inside
 * TmuxSessionPickerSheet (`new-connection` mode).
 */
export function TmuxPickerConfigShareSection({
  open,
  shareableHosts,
  quickActions,
  shortcutActions,
  onImportConnectionLink,
}: TmuxPickerConfigShareSectionProps) {
  const [connectionImportInput, setConnectionImportInput] = useState('');
  const [connectionImportStatus, setConnectionImportStatus] = useState('');
  const [shareScope, setShareScope] = useState<ShareScope>('all');
  const [selectedShareHostId, setSelectedShareHostId] = useState('');
  const [shareQrSvg, setShareQrSvg] = useState('');
  const [shareCopyStatus, setShareCopyStatus] = useState('');
  const qrScanInputRef = useRef<HTMLInputElement | null>(null);

  const shareableHostIds = useMemo(
    () => shareableHosts.map((host) => host.id).join(','),
    [shareableHosts],
  );
  const selectedShareHost = useMemo(
    () => shareableHosts.find((host) => host.id === selectedShareHostId),
    [selectedShareHostId, shareableHosts],
  );
  const shareExportedAt = useMemo(
    () => Math.max(...shareableHosts.map((host) => host.lastConnected || host.createdAt || 0), 0),
    [shareableHosts],
  );
  const selectedShareLink = useMemo(() => {
return (shareableHosts.length === 0) ? (() => {
      return '';
    })() : (shareScope === 'single') ? (() => {
      return selectedShareHost
        ? buildConnectionConfigShareLink({
            host: selectedShareHost,
            exportedAt: selectedShareHost.lastConnected || selectedShareHost.createdAt || shareExportedAt,
          })
        : '';
    })() : (() => {
return buildConnectionConfigShareLink({
      hosts: shareableHosts,
      quickActions,
      shortcutActions,
      exportedAt: shareExportedAt,
    });
})();
}, [quickActions, selectedShareHost, shareExportedAt, shareScope, shareableHosts, shortcutActions]);

  const shareTitle = shareScope === 'single' && selectedShareHost
    ? `分享单个连接：${selectedShareHost.name}`
    : `分享全部连接：${shareableHosts.length} 个`;
  const shareSubtitle = shareScope === 'single'
    ? '另一台机器导入后只会新增或更新这个连接。'
    : '另一台机器导入后会同步本机全部已保存连接和快捷指令配置。';

  useEffect(() => {
return (!open) ? (() => {
      return;
    })() : (() => {
setConnectionImportInput('');
setConnectionImportStatus('');
setShareScope('all');
setSelectedShareHostId(shareableHosts[0]?.id || '');
setShareQrSvg('');
setShareCopyStatus('');
})();
}, [open, shareableHostIds]);

  useEffect(() => {
return (shareableHosts.length === 0) ? (() => {
      ((selectedShareHostId) ? (() => {
        setSelectedShareHostId('');
      })() : undefined);
      return;
    })() : (() => {
((!selectedShareHostId || !shareableHosts.some((host) => host.id === selectedShareHostId)) ? (() => {
      setSelectedShareHostId(shareableHosts[0]!.id);
    })() : undefined);
})();
}, [selectedShareHostId, shareableHostIds, shareableHosts]);

  useEffect(() => {
let cancelled = false;
setShareQrSvg('');
setShareCopyStatus('');
return (!selectedShareLink) ? (() => {
      return () => {
        cancelled = true;
      };
    })() : (() => {
QRCode.toString(selectedShareLink, {
      type: 'svg',
      margin: 1,
      width: 192,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#0b0c10',
        light: '#f7f8fa',
      },
    })
      .then((svg) => {
        ((!cancelled) ? (() => {
          setShareQrSvg(svg);
        })() : undefined);
      })
      .catch((error) => {
        ((!cancelled) ? (() => {
          setShareCopyStatus(`二维码生成失败：${error instanceof Error ? error.message : String(error)}`);
        })() : undefined);
      });
return () => {
      cancelled = true;
    };
})();
}, [selectedShareLink]);

  const handleImportConnectionLink = (input: string) => {
return (!onImportConnectionLink) ? (() => {
      setConnectionImportStatus('当前版本未启用连接导入入口。');
      return;
    })() : (() => {
const result = onImportConnectionLink(input);
return (!result.ok) ? (() => {
      setConnectionImportStatus(`导入失败：${result.error}`);
      return;
    })() : (() => {
setConnectionImportInput('');
setConnectionImportStatus(`已导入：${result.name}`);
})();
})();
};

  const handleCopyShareLink = async () => {
return (!selectedShareLink) ? (() => {
      return;
    })() : (!navigator.clipboard?.writeText) ? (() => {
      setShareCopyStatus('系统剪贴板不可用，无法复制分享链接。');
      return;
    })() : (async () => {
try {
      await navigator.clipboard.writeText(selectedShareLink);
      setShareCopyStatus('分享链接已复制');
    } catch (error) {
      setShareCopyStatus(`复制失败：${error instanceof Error ? error.message : String(error)}`);
    }
})();
};

  const handleScanQrFile = async (file?: File | null) => {
return (!file) ? (() => {
      return;
    })() : (async () => {
try {
      setConnectionImportStatus('正在识别二维码...');
      const decoded = await decodeQrImageFile(file);
      setConnectionImportInput(decoded);
      handleImportConnectionLink(decoded);
    } catch (error) {
      setConnectionImportStatus(`扫码失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      ((qrScanInputRef.current) ? (() => {
        qrScanInputRef.current.value = '';
      })() : undefined);
    }
})();
};

  return (
    <div
      style={{
        borderRadius: '22px',
        padding: '16px',
        backgroundColor: 'var(--zterm-settings-surface)',
        boxShadow: mobileTheme.shadow.soft,
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
      }}
    >
      <div>
        <div style={{ fontSize: '14px', fontWeight: 900, color: mobileTheme.colors.lightText }}>
          导入 / 分享连接
        </div>
        <div style={{ marginTop: '3px', fontSize: '12px', color: mobileTheme.colors.lightMuted }}>
          粘贴分享链接、扫描二维码图片，或选择已有连接生成二维码给另一台机器同步。
        </div>
      </div>
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
        <AmbientButton
          type="button"
          onClick={() => handleImportConnectionLink(connectionImportInput)}
          style={{
            minHeight: '40px',
            padding: '0 14px',
            borderRadius: '14px',
            border: '1px solid var(--zterm-settings-accent-border)',
            backgroundColor: 'var(--zterm-skeu-material)',
            color: 'var(--zterm-settings-accent)',
            fontWeight: 800,
          }}
        >
          导入链接
        </AmbientButton>
        <AmbientButton
          type="button"
          onClick={() => qrScanInputRef.current?.click()}
          style={{
            minHeight: '40px',
            padding: '0 14px',
            borderRadius: '14px',
            border: 'none',
            backgroundColor: 'var(--zterm-settings-field)',
            color: 'var(--zterm-settings-text)',
            fontWeight: 800,
          }}
        >
          扫描二维码图片
        </AmbientButton>
        <AmbientInput
          ref={qrScanInputRef}
          aria-label="Scan connection QR image"
          type="file"
          accept="image/*"
          capture="environment"
          style={{ display: 'none' }}
          onChange={(event) => void handleScanQrFile(event.target.files?.[0])}
        />
      </div>
      <AmbientTextarea
        aria-label="Connection share link"
        value={connectionImportInput}
        onChange={(event) => {
          setConnectionImportInput(event.target.value);
          setConnectionImportStatus('');
        }}
        placeholder="zterm://connection/import?payload=..."
        rows={3}
        style={{
          width: '100%',
          border: `1px solid ${mobileTheme.colors.lightBorder}`,
          borderRadius: '18px',
          padding: '12px 14px',
          backgroundColor: 'var(--zterm-settings-field)',
          color: 'var(--zterm-settings-text)',
          boxSizing: 'border-box',
          resize: 'vertical',
        }}
      />
      {connectionImportStatus && (
        <div
          role="status"
          style={{
            fontSize: '12px',
            color: connectionImportStatus.includes('失败') || connectionImportStatus.includes('未启用')
              ? mobileTheme.colors.danger
              : mobileTheme.colors.lightMuted,
          }}
        >
          {connectionImportStatus}
        </div>
      )}

      {selectedShareLink && (
        <div style={{ display: 'grid', gap: '10px' }}>
          <div>
            <div style={{ fontSize: '15px', fontWeight: 900, color: mobileTheme.colors.lightText }}>
              {shareTitle}
            </div>
            <div style={{ marginTop: '4px', fontSize: '12px', color: mobileTheme.colors.lightMuted }}>
              {shareSubtitle} 可以扫下面二维码，或复制链接后导入。
            </div>
          </div>
          <div
            data-testid="tmux-session-picker-share-qr"
            aria-label="Connection share QR code"
            style={{
              width: '216px',
              minHeight: '216px',
              borderRadius: '24px',
              backgroundColor: 'var(--zterm-settings-surface)',
              boxShadow: mobileTheme.shadow.soft,
              border: '1px solid var(--zterm-settings-accent-border)',
              display: 'grid',
              placeItems: 'center',
              padding: '12px',
              overflow: 'hidden',
            }}
            dangerouslySetInnerHTML={{ __html: shareQrSvg || '<span>QR building...</span>' }}
          />
          <AmbientTextarea
            data-testid="tmux-session-picker-share-link"
            readOnly
            value={selectedShareLink}
            rows={3}
            style={{
              width: '100%',
              border: `1px solid ${mobileTheme.colors.lightBorder}`,
              borderRadius: '18px',
              padding: '12px 14px',
              backgroundColor: 'var(--zterm-settings-field)',
              color: 'var(--zterm-settings-text)',
              fontSize: '12px',
              lineHeight: 1.5,
              resize: 'vertical',
              boxSizing: 'border-box',
            }}
          />
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            {shareScope === 'single' && shareableHosts.length > 1 && (
              <AmbientButton
                type="button"
                onClick={() => setShareScope('all')}
                style={{
                  minHeight: '40px',
                  padding: '0 14px',
                  borderRadius: '14px',
                  border: `1px solid ${mobileTheme.colors.lightBorder}`,
                  backgroundColor: 'var(--zterm-settings-field)',
                  color: 'var(--zterm-settings-text)',
                  fontWeight: 800,
                }}
              >
                改为分享全部连接
              </AmbientButton>
            )}
            <AmbientButton
              type="button"
              onClick={() => void handleCopyShareLink()}
              style={{
                minHeight: '40px',
                padding: '0 14px',
                borderRadius: '14px',
                border: '1px solid var(--zterm-settings-accent-border)',
                backgroundColor: 'var(--zterm-skeu-material)',
                color: 'var(--zterm-settings-accent)',
                fontWeight: 800,
              }}
            >
              复制分享链接
            </AmbientButton>
            {shareCopyStatus && (
              <span style={{ fontSize: '12px', color: shareCopyStatus.includes('失败') ? mobileTheme.colors.danger : mobileTheme.colors.lightMuted }}>
                {shareCopyStatus}
              </span>
            )}
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gap: '8px' }}>
        <div style={{ fontSize: '13px', fontWeight: 800, color: mobileTheme.colors.lightText }}>
          可选：只分享某一个连接
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
          {shareableHosts.length > 0 ? shareableHosts.map((host) => {
            const active = shareScope === 'single' && host.id === selectedShareHostId;
            return (
              <AmbientButton
                key={host.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setShareScope('single');
                  setSelectedShareHostId(host.id);
                }}
                style={{
                  border: active ? '2px solid var(--zterm-settings-accent)' : 'none',
                  borderRadius: '16px',
                  padding: active ? '8px 10px' : '10px 12px',
                  backgroundColor: active ? 'color-mix(in srgb, var(--zterm-settings-accent) 10%, transparent)' : 'var(--zterm-settings-field)',
                  color: mobileTheme.colors.lightText,
                  boxShadow: mobileTheme.shadow.soft,
                  textAlign: 'left',
                }}
              >
                <div style={{ fontWeight: 800 }}>{host.name}</div>
                <div style={{ fontSize: '11px', opacity: 0.78 }}>{host.bridgeHost}:{host.bridgePort}</div>
              </AmbientButton>
            );
          }) : (
            <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted }}>
              还没有可分享的已保存连接。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
