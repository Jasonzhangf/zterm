import type { CSSProperties } from 'react';
import { MINIMAL_ICON_SPECS, type MinimalIconName } from '../ui/minimal-icons';

export type { MinimalIconName };

export type MinimalIconProps = {
  name: MinimalIconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
};

export function MinimalIcon({
  name,
  size = 18,
  strokeWidth = 1.6,
  className,
  style,
}: MinimalIconProps) {
  const spec = MINIMAL_ICON_SPECS[name] ?? MINIMAL_ICON_SPECS.more;
  return (
    <svg
      aria-hidden="true"
      className={className}
      data-icon={name}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{
        width: size,
        height: size,
        display: 'inline-block',
        verticalAlign: 'middle',
        flexShrink: 0,
        pointerEvents: 'none',
        ...style,
      }}
    >
      {spec.rects?.map((r, idx) => (
        <rect key={`r-${idx}`} x={r.x} y={r.y} width={r.width} height={r.height} rx={r.rx} />
      ))}
      {spec.circles?.map((c, idx) => (
        <circle
          key={`c-${idx}`}
          cx={c.cx}
          cy={c.cy}
          r={c.r}
          fill={c.fill ? 'currentColor' : 'none'}
          stroke={c.fill ? 'none' : 'currentColor'}
        />
      ))}
      {spec.filledPaths?.map((d, idx) => (
        <path key={`fp-${idx}`} d={d} fill="currentColor" stroke="none" />
      ))}
      {spec.paths.map((d, idx) => (
        <path key={`p-${idx}`} d={d} />
      ))}
    </svg>
  );
}
