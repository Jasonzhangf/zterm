import type { CSSProperties } from 'react';
import { MINIMAL_ICON_SPECS, type MinimalIconName } from '@zterm/shared/ui/minimal-icons';

export type RemoteWindowIconName = MinimalIconName;

export function RemoteWindowIcon({
  name,
  size = 18,
  strokeWidth = 1.5,
  style,
}: {
  name: RemoteWindowIconName;
  size?: number;
  strokeWidth?: number;
  style?: CSSProperties;
}) {
  const spec = MINIMAL_ICON_SPECS[name] ?? MINIMAL_ICON_SPECS.more;
  return (
    <svg
      aria-hidden="true"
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
      {spec.paths.map((d, idx) => (
        <path key={`p-${idx}`} d={d} />
      ))}
    </svg>
  );
}
