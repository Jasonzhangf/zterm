import type { CSSProperties } from 'react';
import { MinimalIcon as SharedMinimalIcon, type MinimalIconName } from '@zterm/shared';

export function MinimalIcon({
  name,
  size = 14,
  strokeWidth = 1.6,
  className,
  style,
}: {
  name: MinimalIconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <SharedMinimalIcon
      name={name}
      size={size}
      strokeWidth={strokeWidth}
      className={className}
      style={style}
    />
  );
}
