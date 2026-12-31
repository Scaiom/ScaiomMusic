import React from 'react';

export interface DesktopLyricIconProps {
  active?: boolean;
  size?: number;
  strokeWidth?: number;
  className?: string;
}

/**
 * Compact desktop floating lyric ("词" inside floating rounded frame) icon.
 * Uses `dominantBaseline="central"` at optical vertical center (`y="12.15"`)
 * and converged control-icon stroke weight (`1.8` idle / `2.0` active).
 */
export const DesktopLyricIcon: React.FC<DesktopLyricIconProps> = React.memo(
  ({ active = false, size = 17, strokeWidth, className }) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth ?? (active ? 2 : 1.8)}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="3.5" y="4.5" width="17" height="15" rx="4" />
      <text
        x="12"
        y="12.15"
        textAnchor="middle"
        dominantBaseline="central"
        fill="currentColor"
        stroke="none"
        fontSize="10.5"
        fontWeight={active ? 700 : 600}
        fontFamily="'Inter', 'HarmonyOS Sans SC', 'Noto Sans SC', 'Source Han Sans CN', 'PingFang SC', 'Microsoft YaHei UI', sans-serif"
      >
        词
      </text>
    </svg>
  )
);

DesktopLyricIcon.displayName = 'DesktopLyricIcon';

export default DesktopLyricIcon;
