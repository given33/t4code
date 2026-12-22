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
  // Slightly inset the mask cutout so the opaque black bezel overlaps the screen box
  // and prevents 1px light-mode background bleed from subpixel CSS/SVG rounding.
  const cutoutOverlap = 1.5;

  const bodyInsetX = isAndroidPhone ? 2.5 : 3;
  const bodyInsetY = isAndroidPhone ? 2.5 : 2;
  const chamferInset = isTablet ? 7 : isAndroidPhone ? 5.2 : 7.5;
  const chamferInsetY = isAndroidPhone ? 5.2 : chamferInset - 1;
  const glassInset = isTablet ? 9.5 : isAndroidPhone ? 7.2 : 10.5;
  const glassInsetY = isAndroidPhone ? 7.2 : glassInset - 1;
  const chamferRx = isAndroidPhone ? screenRx + (bezelX - chamferInset) : Math.max(8, bodyRx - 4.5);
  const glassRx = isAndroidPhone ? screenRx + (bezelX - glassInset) : Math.max(8, bodyRx - 7.5);
  const antennaTop = Math.round(height * (isAndroidPhone ? 0.088 : 0.097));
  const antennaBottom = Math.round(height * (isAndroidPhone ? 0.91 : 0.896));
  const antennaWidth = isAndroidPhone ? 5 : 8.5;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 max-w-none overflow-visible select-none drop-shadow-xl"
      style={style}
    >
      <defs>
        <linearGradient id={metalHId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={isAndroidPhone ? "#25282e" : "#2a3140"} />
          <stop
            offset={isTablet ? "1.2%" : isAndroidPhone ? "1.1%" : "1.8%"}
            stopColor={isAndroidPhone ? "#7b8089" : "#7c879c"}
          />
          <stop
            offset={isTablet ? "2.4%" : isAndroidPhone ? "2.2%" : "3.5%"}
            stopColor={isAndroidPhone ? "#393d45" : "#3c4454"}
          />
          <stop offset="15%" stopColor={isAndroidPhone ? "#565b65" : "#5a6478"} />
          <stop
            offset="50%"
            stopColor={isTablet ? "#697385" : isAndroidPhone ? "#6e747f" : "#7b869b"}
          />
          <stop offset="85%" stopColor={isAndroidPhone ? "#565b65" : "#5a6478"} />
          <stop
            offset={isTablet ? "97.6%" : isAndroidPhone ? "97.8%" : "96.5%"}
            stopColor={isAndroidPhone ? "#393d45" : "#3c4454"}
          />
          <stop
            offset={isTablet ? "98.8%" : isAndroidPhone ? "98.9%" : "98.2%"}
            stopColor={isAndroidPhone ? "#7b8089" : "#7c879c"}
          />
          <stop offset="100%" stopColor={isAndroidPhone ? "#202329" : "#252b38"} />
        </linearGradient>
        <linearGradient id={metalVId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={isAndroidPhone ? "#c5cbd4" : "#b6c1d6"} stopOpacity="0.65" />
          <stop offset="3%" stopColor={isAndroidPhone ? "#6b707a" : "#6b768c"} stopOpacity="0.28" />
          <stop offset="14%" stopColor="#1e2229" stopOpacity="0.24" />
          <stop offset="50%" stopColor="#8b929e" stopOpacity="0.14" />
          <stop offset="86%" stopColor="#1a1d24" stopOpacity="0.28" />
          <stop offset="97.5%" stopColor="#686e78" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#a6adb8" stopOpacity="0.56" />
        </linearGradient>
        <linearGradient id={chamferId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#e4e8ef" stopOpacity="0.68" />
          <stop offset="8%" stopColor="#8d939e" stopOpacity="0.30" />
          <stop offset="50%" stopColor="#525761" stopOpacity="0.20" />
          <stop offset="92%" stopColor="#8d939e" stopOpacity="0.26" />
          <stop offset="100%" stopColor="#cfd5de" stopOpacity="0.54" />
        </linearGradient>
        <linearGradient id={glassId} x1="0.1" y1="0" x2="0.9" y2="1">
          <stop offset="0%" stopColor="#13151a" />
          <stop offset="22%" stopColor="#08090c" />
          <stop offset="78%" stopColor="#060709" />
          <stop offset="100%" stopColor="#111318" />
        </linearGradient>
        <linearGradient id={btnId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#9aa0aa" />
          <stop offset="14%" stopColor="#585e68" />
          <stop offset="50%" stopColor="#424750" />
          <stop offset="86%" stopColor="#5c626d" />
          <stop offset="100%" stopColor="#22252b" />
        </linearGradient>
        <radialGradient id={lensId} cx="38%" cy="34%" r="60%">
          <stop offset="0%" stopColor="#4a6fb0" stopOpacity="0.82" />
          <stop offset="42%" stopColor="#152036" stopOpacity="0.96" />
          <stop offset="100%" stopColor="#050609" />
        </radialGradient>
        <mask id={cutoutId}>
          <rect x={0} y={0} width={width} height={height} fill="white" />
          <rect
            x={bezelX + cutoutOverlap}
            y={bezelY + cutoutOverlap}
            width={screenWidth - cutoutOverlap * 2}
            height={screenHeight - cutoutOverlap * 2}
            rx={Math.max(1, screenRx - cutoutOverlap)}
            fill="black"
          />
        </mask>
      </defs>

      {isAndroidPhone ? (
        <>
          {/* Flagship Android right rail: longer volume rocker above, shorter power key below */}
          <rect
            x={width - 4}
            y={Math.round(height * 0.21)}
            width={5}
            height={Math.round(height * 0.128)}
            rx={2.2}
            fill={`url(#${btnId})`}
            stroke="#1b1e24"
            strokeWidth={0.7}
          />
          <line
            x1={width - 2.9}
            y1={Math.round(height * 0.21) + 4}
            x2={width - 2.9}
            y2={Math.round(height * 0.21) + Math.round(height * 0.128) - 4}
            stroke="rgba(255,255,255,0.26)"
            strokeWidth={0.8}
          />
          <rect
            x={width - 4}
            y={Math.round(height * 0.376)}
            width={5}
            height={Math.round(height * 0.066)}
            rx={2.2}
            fill={`url(#${btnId})`}
            stroke="#1b1e24"
            strokeWidth={0.7}
          />
          <line
            x1={width - 2.9}
            y1={Math.round(height * 0.376) + 4}
            x2={width - 2.9}
            y2={Math.round(height * 0.376) + Math.round(height * 0.066) - 4}
            stroke="rgba(255,255,255,0.26)"
            strokeWidth={0.8}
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
          x={bodyInsetX}
          y={bodyInsetY}
          width={width - bodyInsetX * 2}
          height={height - bodyInsetY * 2}
          rx={bodyRx}
          fill={`url(#${metalHId})`}
        />
        <rect
          x={bodyInsetX}
          y={bodyInsetY}
          width={width - bodyInsetX * 2}
          height={height - bodyInsetY * 2}
          rx={bodyRx}
          fill={`url(#${metalVId})`}
        />
        {!isTablet ? (
          <>
            <rect
              x={bodyInsetX}
              y={antennaTop}
              width={antennaWidth}
              height={4.2}
              fill="#2c3038"
              opacity={0.62}
            />
            <rect
              x={width - bodyInsetX - antennaWidth}
              y={antennaTop}
              width={antennaWidth}
              height={4.2}
              fill="#2c3038"
              opacity={0.62}
            />
            <rect
              x={bodyInsetX}
              y={antennaBottom}
              width={antennaWidth}
              height={4.2}
              fill="#2c3038"
              opacity={0.62}
            />
            <rect
              x={width - bodyInsetX - antennaWidth}
              y={antennaBottom}
              width={antennaWidth}
              height={4.2}
              fill="#2c3038"
              opacity={0.62}
            />
          </>
        ) : null}
        <rect
          x={bodyInsetX + 0.5}
          y={bodyInsetY + 0.5}
          width={width - (bodyInsetX + 0.5) * 2}
          height={height - (bodyInsetY + 0.5) * 2}
          rx={bodyRx - 0.5}
          fill="none"
          stroke="rgba(16,18,24,0.72)"
          strokeWidth={1.1}
        />
        <rect
          x={chamferInset}
          y={chamferInsetY}
          width={width - chamferInset * 2}
          height={height - chamferInsetY * 2}
          rx={chamferRx}
          fill="none"
          stroke={`url(#${chamferId})`}
          strokeWidth={isTablet ? 1.8 : isAndroidPhone ? 1.4 : 2}
        />
        <rect
          x={glassInset}
          y={glassInsetY}
          width={width - glassInset * 2}
          height={height - glassInsetY * 2}
          rx={glassRx}
          fill={`url(#${glassId})`}
        />
        <rect
          x={glassInset + 0.5}
          y={glassInsetY + 0.5}
          width={width - (glassInset + 0.5) * 2}
          height={height - (glassInsetY + 0.5) * 2}
          rx={Math.max(8, glassRx - 0.5)}
          fill="none"
          stroke="rgba(255,255,255,0.12)"
          strokeWidth={0.85}
        />
        {!isTablet ? (
          <rect
            x={Math.round(width / 2 - (isAndroidPhone ? 29 : 38))}
            y={isAndroidPhone ? 7.4 : 9.5}
            width={isAndroidPhone ? 58 : 76}
            height={isAndroidPhone ? 2.2 : 3.2}
            rx={isAndroidPhone ? 1.1 : 1.6}
            fill="#040507"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth={0.55}
          />
        ) : null}
      </g>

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
