/* oxlint-disable shadcn/no-raw-colors -- physical device hardware chassis, glass, and optical lens palette */
import { useId } from "react";

import type { SyntheticBezelSpec } from "./deviceBezels";

export function SyntheticDeviceBezel(props: {
  readonly spec: SyntheticBezelSpec;
  readonly style: React.CSSProperties;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const { spec, style } = props;
  const { width, height, bezelX, bezelY, screenWidth, screenHeight, screenRx, bodyRx, variant } =
    spec;

  const metalHId = `${uid}-mh`;
  const metalVId = `${uid}-mv`;
  const chamferId = `${uid}-ch`;
  const glassId = `${uid}-gl`;
  const btnId = `${uid}-bt`;
  const lensId = `${uid}-ln`;
  const cutoutId = `${uid}-co`;

  const isTablet = variant === "android-tablet" || variant === "ios-tablet";
  const isAndroidPhone = variant === "android-phone";
  const isIosPhone = variant === "ios-phone";

  const glassInset = isTablet ? 9.5 : 10.5;
  const chamferInset = isTablet ? 7 : 7.5;
  const antennaTop = Math.round(height * 0.097);
  const antennaBottom = Math.round(height * 0.896);

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 max-w-none overflow-visible select-none drop-shadow-xl"
      style={style}
    >
      <defs>
        <linearGradient id={metalHId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#2a3140" />
          <stop offset={isTablet ? "1.2%" : "1.8%"} stopColor="#7c879c" />
          <stop offset={isTablet ? "2.4%" : "3.5%"} stopColor="#3c4454" />
          <stop offset="15%" stopColor="#5a6478" />
          <stop offset="50%" stopColor={isTablet ? "#697385" : "#7b869b"} />
          <stop offset="85%" stopColor="#5a6478" />
          <stop offset={isTablet ? "97.6%" : "96.5%"} stopColor="#3c4454" />
          <stop offset={isTablet ? "98.8%" : "98.2%"} stopColor="#7c879c" />
          <stop offset="100%" stopColor="#252b38" />
        </linearGradient>
        <linearGradient id={metalVId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#b6c1d6" stopOpacity="0.70" />
          <stop offset="3%" stopColor="#6b768c" stopOpacity="0.30" />
          <stop offset="14%" stopColor="#1e2430" stopOpacity="0.26" />
          <stop offset="50%" stopColor="#8b97ad" stopOpacity="0.14" />
          <stop offset="86%" stopColor="#1a1f2a" stopOpacity="0.30" />
          <stop offset="97.5%" stopColor="#687389" stopOpacity="0.36" />
          <stop offset="100%" stopColor="#9ca8be" stopOpacity="0.60" />
        </linearGradient>
        <linearGradient id={chamferId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#dde6f5" stopOpacity="0.72" />
          <stop offset="8%" stopColor="#8895ad" stopOpacity="0.32" />
          <stop offset="50%" stopColor="#4e586b" stopOpacity="0.22" />
          <stop offset="92%" stopColor="#8895ad" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#cbd6ea" stopOpacity="0.58" />
        </linearGradient>
        <linearGradient id={glassId} x1="0.1" y1="0" x2="0.9" y2="1">
          <stop offset="0%" stopColor="#161920" />
          <stop offset="22%" stopColor="#0a0c10" />
          <stop offset="78%" stopColor="#08090c" />
          <stop offset="100%" stopColor="#14171e" />
        </linearGradient>
        <linearGradient id={btnId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#98a4ba" />
          <stop offset="14%" stopColor="#586274" />
          <stop offset="50%" stopColor="#424a59" />
          <stop offset="86%" stopColor="#5b6578" />
          <stop offset="100%" stopColor="#222731" />
        </linearGradient>
        <radialGradient id={lensId} cx="38%" cy="34%" r="60%">
          <stop offset="0%" stopColor="#4a6fb0" stopOpacity="0.82" />
          <stop offset="42%" stopColor="#152036" stopOpacity="0.96" />
          <stop offset="100%" stopColor="#050609" />
        </radialGradient>
        <mask id={cutoutId}>
          <rect x={0} y={0} width={width} height={height} fill="white" />
          <rect
            x={bezelX}
            y={bezelY}
            width={screenWidth}
            height={screenHeight}
            rx={screenRx}
            fill="black"
          />
        </mask>
      </defs>

      {isAndroidPhone ? (
        <>
          <rect
            x={width - 5}
            y={Math.round(height * 0.228)}
            width={6.5}
            height={Math.round(height * 0.066)}
            rx={3}
            fill={`url(#${btnId})`}
            stroke="#1b2029"
            strokeWidth={0.8}
          />
          <line
            x1={width - 3.8}
            y1={Math.round(height * 0.228) + 4}
            x2={width - 3.8}
            y2={Math.round(height * 0.228) + Math.round(height * 0.066) - 4}
            stroke="rgba(255,255,255,0.28)"
            strokeWidth={0.9}
          />
          <rect
            x={width - 5}
            y={Math.round(height * 0.325)}
            width={6.5}
            height={Math.round(height * 0.124)}
            rx={3}
            fill={`url(#${btnId})`}
            stroke="#1b2029"
            strokeWidth={0.8}
          />
          <line
            x1={width - 3.8}
            y1={Math.round(height * 0.325) + 4}
            x2={width - 3.8}
            y2={Math.round(height * 0.325) + Math.round(height * 0.124) - 4}
            stroke="rgba(255,255,255,0.28)"
            strokeWidth={0.9}
          />
        </>
      ) : null}

      {isIosPhone ? (
        <>
          <rect
            x={-1.5}
            y={Math.round(height * 0.168)}
            width={6}
            height={Math.round(height * 0.038)}
            rx={2.8}
            fill={`url(#${btnId})`}
            stroke="#1b2029"
            strokeWidth={0.8}
          />
          <rect
            x={-1.5}
            y={Math.round(height * 0.236)}
            width={6}
            height={Math.round(height * 0.072)}
            rx={2.8}
            fill={`url(#${btnId})`}
            stroke="#1b2029"
            strokeWidth={0.8}
          />
          <rect
            x={-1.5}
            y={Math.round(height * 0.328)}
            width={6}
            height={Math.round(height * 0.072)}
            rx={2.8}
            fill={`url(#${btnId})`}
            stroke="#1b2029"
            strokeWidth={0.8}
          />
          <rect
            x={width - 4.5}
            y={Math.round(height * 0.268)}
            width={6}
            height={Math.round(height * 0.104)}
            rx={2.8}
            fill={`url(#${btnId})`}
            stroke="#1b2029"
            strokeWidth={0.8}
          />
        </>
      ) : null}

      {isTablet ? (
        <>
          <rect
            x={Math.round(width * 0.83)}
            y={-2.5}
            width={Math.round(width * 0.074)}
            height={5}
            rx={2.2}
            fill="#5e6778"
            stroke="#1e232d"
            strokeWidth={0.8}
          />
          <rect
            x={width - 3}
            y={Math.round(height * 0.096)}
            width={5}
            height={Math.round(height * 0.1)}
            rx={2.2}
            fill="#5e6778"
            stroke="#1e232d"
            strokeWidth={0.8}
          />
        </>
      ) : null}

      <g mask={`url(#${cutoutId})`}>
        <rect
          x={3}
          y={2}
          width={width - 6}
          height={height - 4}
          rx={bodyRx}
          fill={`url(#${metalHId})`}
        />
        <rect
          x={3}
          y={2}
          width={width - 6}
          height={height - 4}
          rx={bodyRx}
          fill={`url(#${metalVId})`}
        />
        {!isTablet ? (
          <>
            <rect x={3} y={antennaTop} width={8.5} height={5} fill="#2c3342" opacity={0.65} />
            <rect
              x={width - 11.5}
              y={antennaTop}
              width={8.5}
              height={5}
              fill="#2c3342"
              opacity={0.65}
            />
            <rect x={3} y={antennaBottom} width={8.5} height={5} fill="#2c3342" opacity={0.65} />
            <rect
              x={width - 11.5}
              y={antennaBottom}
              width={8.5}
              height={5}
              fill="#2c3342"
              opacity={0.65}
            />
          </>
        ) : null}
        <rect
          x={3.5}
          y={2.5}
          width={width - 7}
          height={height - 5}
          rx={bodyRx - 0.5}
          fill="none"
          stroke="rgba(16,20,28,0.72)"
          strokeWidth={1.2}
        />
        <rect
          x={chamferInset}
          y={chamferInset - 1}
          width={width - chamferInset * 2}
          height={height - (chamferInset - 1) * 2}
          rx={Math.max(8, bodyRx - 4.5)}
          fill="none"
          stroke={`url(#${chamferId})`}
          strokeWidth={isTablet ? 1.8 : 2}
        />
        <rect
          x={glassInset}
          y={glassInset - 1}
          width={width - glassInset * 2}
          height={height - (glassInset - 1) * 2}
          rx={Math.max(8, bodyRx - 7.5)}
          fill={`url(#${glassId})`}
        />
        <rect
          x={glassInset + 0.5}
          y={glassInset - 0.5}
          width={width - (glassInset + 0.5) * 2}
          height={height - (glassInset - 0.5) * 2}
          rx={Math.max(8, bodyRx - 8)}
          fill="none"
          stroke="rgba(255,255,255,0.13)"
          strokeWidth={0.9}
        />
        <rect
          x={bezelX - 0.5}
          y={bezelY - 0.5}
          width={screenWidth + 1}
          height={screenHeight + 1}
          rx={screenRx + 0.5}
          fill="none"
          stroke="rgba(255,255,255,0.08)"
          strokeWidth={1}
        />
        {!isTablet ? (
          <rect
            x={Math.round(width / 2 - 38)}
            y={9.5}
            width={76}
            height={3.2}
            rx={1.6}
            fill="#040507"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth={0.6}
          />
        ) : null}
      </g>

      {isAndroidPhone ? (
        <>
          <circle
            cx={width / 2}
            cy={bezelY + 20.5}
            r={8.2}
            fill="#050608"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth={0.6}
          />
          <circle cx={width / 2} cy={bezelY + 20.5} r={4.8} fill={`url(#${lensId})`} />
          <circle cx={width / 2 - 1.6} cy={bezelY + 18.9} r={1.2} fill="rgba(195,222,255,0.65)" />
        </>
      ) : null}

      {isTablet ? (
        <>
          <circle
            cx={width / 2}
            cy={bezelY / 2 + 4}
            r={5.5}
            fill="#06070a"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth={0.8}
          />
          <circle cx={width / 2} cy={bezelY / 2 + 4} r={3} fill={`url(#${lensId})`} />
          <circle cx={width / 2 - 1.2} cy={bezelY / 2 + 2.9} r={0.8} fill="rgba(195,222,255,0.6)" />
        </>
      ) : null}
    </svg>
  );
}
