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

  const frameId = `${uid}-frame`;
  const rimId = `${uid}-rim`;
  const btnId = `${uid}-btn`;
  const lensId = `${uid}-lens`;
  const cutoutId = `${uid}-cutout`;

  const isTablet = variant === "android-tablet" || variant === "ios-tablet";
  const isAndroidPhone = variant === "android-phone";
  const isIosPhone = variant === "ios-phone";

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 max-w-none overflow-visible select-none drop-shadow-xl"
      style={style}
    >
      <defs>
        <linearGradient id={frameId} x1="0" y1="0" x2="1" y2="0.16">
          <stop offset="0%" stopColor="#3c4048" />
          <stop offset="13%" stopColor="#5e6470" />
          <stop offset="50%" stopColor="#262930" />
          <stop offset="87%" stopColor="#525862" />
          <stop offset="100%" stopColor="#2c3037" />
        </linearGradient>
        <linearGradient id={rimId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(255,255,255,0.40)" />
          <stop offset="18%" stopColor="rgba(255,255,255,0.10)" />
          <stop offset="82%" stopColor="rgba(255,255,255,0.08)" />
          <stop offset="100%" stopColor="rgba(255,255,255,0.26)" />
        </linearGradient>
        <linearGradient id={btnId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#2f333a" />
          <stop offset="55%" stopColor="#6c7380" />
          <stop offset="100%" stopColor="#3a3f47" />
        </linearGradient>
        <radialGradient id={lensId} cx="38%" cy="35%" r="60%">
          <stop offset="0%" stopColor="#3b5b96" stopOpacity="0.78" />
          <stop offset="45%" stopColor="#111827" stopOpacity="0.96" />
          <stop offset="100%" stopColor="#040507" />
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
            x={width - 2.5}
            y={Math.round(height * 0.24)}
            width={5}
            height={Math.round(height * 0.068)}
            rx={2.2}
            fill={`url(#${btnId})`}
          />
          <rect
            x={width - 2.5}
            y={Math.round(height * 0.34)}
            width={5}
            height={Math.round(height * 0.125)}
            rx={2.2}
            fill={`url(#${btnId})`}
          />
        </>
      ) : null}

      {isIosPhone ? (
        <>
          <rect
            x={-2.5}
            y={Math.round(height * 0.17)}
            width={5}
            height={Math.round(height * 0.038)}
            rx={2.2}
            fill={`url(#${btnId})`}
          />
          <rect
            x={-2.5}
            y={Math.round(height * 0.24)}
            width={5}
            height={Math.round(height * 0.072)}
            rx={2.2}
            fill={`url(#${btnId})`}
          />
          <rect
            x={-2.5}
            y={Math.round(height * 0.33)}
            width={5}
            height={Math.round(height * 0.072)}
            rx={2.2}
            fill={`url(#${btnId})`}
          />
          <rect
            x={width - 2.5}
            y={Math.round(height * 0.27)}
            width={5}
            height={Math.round(height * 0.105)}
            rx={2.2}
            fill={`url(#${btnId})`}
          />
        </>
      ) : null}

      {isTablet ? (
        <>
          <rect
            x={Math.round(width * 0.82)}
            y={-2.5}
            width={Math.round(width * 0.075)}
            height={4.5}
            rx={2}
            fill={`url(#${btnId})`}
          />
          <rect
            x={width - 2}
            y={Math.round(height * 0.11)}
            width={4.5}
            height={Math.round(height * 0.1)}
            rx={2}
            fill={`url(#${btnId})`}
          />
        </>
      ) : null}

      <g mask={`url(#${cutoutId})`}>
        <rect
          x={2}
          y={2}
          width={width - 4}
          height={height - 4}
          rx={bodyRx}
          fill={`url(#${frameId})`}
        />
        <rect
          x={6.5}
          y={6.5}
          width={width - 13}
          height={height - 13}
          rx={Math.max(8, bodyRx - 4.5)}
          fill="#0c0d10"
        />
        <rect
          x={3}
          y={3}
          width={width - 6}
          height={height - 6}
          rx={Math.max(8, bodyRx - 1)}
          fill="none"
          stroke={`url(#${rimId})`}
          strokeWidth={1.5}
        />
        <rect
          x={bezelX - 0.5}
          y={bezelY - 0.5}
          width={screenWidth + 1}
          height={screenHeight + 1}
          rx={screenRx + 0.5}
          fill="none"
          stroke="rgba(255,255,255,0.09)"
          strokeWidth={1}
        />
        {!isTablet ? (
          <rect
            x={Math.round(width / 2 - 32)}
            y={7.5}
            width={64}
            height={3}
            rx={1.5}
            fill="#040507"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth={0.6}
          />
        ) : null}
      </g>

      {isAndroidPhone ? (
        <>
          <circle cx={width / 2} cy={bezelY + 21} r={9.5} fill="#060709" />
          <circle cx={width / 2} cy={bezelY + 21} r={5.6} fill={`url(#${lensId})`} />
          <circle cx={width / 2 - 1.8} cy={bezelY + 19.2} r={1.5} fill="rgba(190,220,255,0.55)" />
        </>
      ) : null}

      {isTablet ? (
        <>
          <circle
            cx={width / 2}
            cy={bezelY / 2 + 2}
            r={5}
            fill="#060709"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth={0.8}
          />
          <circle cx={width / 2} cy={bezelY / 2 + 2} r={2.4} fill={`url(#${lensId})`} />
        </>
      ) : null}
    </svg>
  );
}
