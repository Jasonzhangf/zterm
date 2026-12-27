import { ConnectionSection } from './ConnectionSection';
import { mobileTheme } from '../../lib/mobile-ui';
import { AmbientButton } from '../ambient';

interface AppearanceSectionProps {
  pinned: boolean;
  onPinnedChange: (value: boolean) => void;
}

export function AppearanceSection({ pinned, onPinnedChange }: AppearanceSectionProps) {
  return (
    <ConnectionSection title="外观" description="卡片显示位置与视觉重点。">
      <AmbientButton
        type="button"
        onClick={() => onPinnedChange(!pinned)}
        style={{
          width: '100%',
          minHeight: '58px',
          padding: '0 16px',
          borderRadius: '20px',
          border: `1px solid ${mobileTheme.colors.lightBorder}`,
          backgroundColor: pinned ? 'var(--zterm-skeu-material-active)' : 'var(--zterm-settings-field)',
          color: pinned ? 'var(--zterm-settings-accent)' : 'var(--zterm-settings-text)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontWeight: 700,
          cursor: 'pointer',
        }}
      >
        <span>置顶此连接</span>
        <span>{pinned ? '已开启' : '已关闭'}</span>
      </AmbientButton>
    </ConnectionSection>
  );
}
