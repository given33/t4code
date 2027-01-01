import { useEffect, useId } from "react";
import { AppState } from "react-native";
import Animated, {
  useAnimatedProps,
  useDerivedValue,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
} from "react-native-reanimated";
import Svg, { Circle, ClipPath, Defs, G, Path } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

const AnimatedPath = Animated.createAnimatedComponent(Path);

const SAMPLE_COUNT = 13;
const INITIAL_TIME_SEC = 1.45;
// ~33fps cap on high-refresh displays: fluid at 14pt without pegging 120Hz ProMotion.
const FRAME_INTERVAL_SEC = 0.03;

const DROP_1_PERIOD = 1.63;
const DROP_1_OFFSET = 0.12;
const DROP_1_X0 = 5.2;
const DROP_1_X1 = 9.8;
const DROP_1_PEAK_H = 3.7;
const DROP_1_R = 0.84;

const DROP_2_PERIOD = 2.27;
const DROP_2_OFFSET = 0.58;
const DROP_2_X0 = 10.4;
const DROP_2_X1 = 6.0;
const DROP_2_PEAK_H = 3.1;
const DROP_2_R = 0.68;

const FLIGHT_START = 0.06;
const FLIGHT_END = 0.62;
const FLIGHT_SPAN = FLIGHT_END - FLIGHT_START;

export interface WorkingWaterFrame {
  readonly frontPath: string;
  readonly backPath: string;
  readonly crestPath: string;
  readonly dropsPath: string;
}

export function hashPhaseSeed(key?: string): number {
  if (!key) return 0.35;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ((hash >>> 0) % 628) / 100;
}

function round2(n: number): number {
  "worklet";
  return Math.round(n * 100) / 100;
}

function baseFrontY(u: number, t: number, tilt: number): number {
  "worklet";
  const w1 = Math.sin(u * 5.9 - t * 5.2) * 1.05;
  const w2 = Math.sin(u * 9.5 - t * 7.9 + 1.3) * 0.44;
  const w3 = Math.cos(u * 4.1 + t * 3.25) * 0.34;
  return 9.15 + (u - 0.5) * tilt + w1 + w2 + w3;
}

function appendDropCircle(cx: number, cy: number, r: number): string {
  "worklet";
  const xL = round2(cx - r);
  const xR = round2(cx + r);
  const y = round2(cy);
  const rr = round2(r);
  return `M ${xL} ${y} A ${rr} ${rr} 0 1 0 ${xR} ${y} A ${rr} ${rr} 0 1 0 ${xL} ${y} Z`;
}

function buildSplinePaths(xs: number[], ys: number[], closed: boolean): string {
  "worklet";
  const n = xs.length;
  let d = `M ${round2(xs[0]!)} ${round2(ys[0]!)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const i0 = i > 0 ? i - 1 : 0;
    const i3 = i + 2 < n ? i + 2 : n - 1;
    const x0 = xs[i0]!;
    const y0 = ys[i0]!;
    const x1 = xs[i]!;
    const y1 = ys[i]!;
    const x2 = xs[i + 1]!;
    const y2 = ys[i + 1]!;
    const x3 = xs[i3]!;
    const y3 = ys[i3]!;
    const cp1x = round2(x1 + (x2 - x0) / 6);
    const cp1y = round2(y1 + (y2 - y0) / 6);
    const cp2x = round2(x2 - (x3 - x1) / 6);
    const cp2y = round2(y2 - (y3 - y1) / 6);
    d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${round2(x2)} ${round2(y2)}`;
  }
  return closed ? `${d} L 18 22 L -2 22 Z` : d;
}

export function buildWorkingWaterFrame(t: number): WorkingWaterFrame {
  "worklet";
  const tilt = Math.sin(t * 2.15) * 1.15 + Math.sin(t * 3.47 + 1.2) * 0.55;

  let dropsPath = "";
  let ripple1Hit = -1;
  let ripple1Dt = 0;
  let ripple2Hit = -1;
  let ripple2Dt = 0;

  // Droplet 1
  const p1 = (((t / DROP_1_PERIOD + DROP_1_OFFSET) % 1) + 1) % 1;
  if (p1 >= FLIGHT_START && p1 <= FLIGHT_END) {
    const u = (p1 - FLIGHT_START) / FLIGHT_SPAN;
    const x = DROP_1_X0 + (DROP_1_X1 - DROP_1_X0) * u;
    const yLaunch = baseFrontY((DROP_1_X0 - 0.8) / 14.4, t, tilt);
    const yLand = baseFrontY((DROP_1_X1 - 0.8) / 14.4, t, tilt) + 0.4;
    const y = yLaunch + (yLand - yLaunch) * u - 4 * u * (1 - u) * DROP_1_PEAK_H;
    const edge = u < 0.16 ? u / 0.16 : u > 0.84 ? (1 - u) / 0.16 : 1;
    const r = DROP_1_R * edge * (0.78 + 0.28 * Math.sin(u * Math.PI));
    if (r > 0.08) {
      dropsPath += appendDropCircle(x, y, r);
    }
  } else if (p1 > FLIGHT_END) {
    ripple1Hit = DROP_1_X1;
    ripple1Dt = (p1 - FLIGHT_END) * DROP_1_PERIOD;
  }

  // Droplet 2
  const p2 = (((t / DROP_2_PERIOD + DROP_2_OFFSET) % 1) + 1) % 1;
  if (p2 >= FLIGHT_START && p2 <= FLIGHT_END) {
    const u = (p2 - FLIGHT_START) / FLIGHT_SPAN;
    const x = DROP_2_X0 + (DROP_2_X1 - DROP_2_X0) * u;
    const yLaunch = baseFrontY((DROP_2_X0 - 0.8) / 14.4, t, tilt);
    const yLand = baseFrontY((DROP_2_X1 - 0.8) / 14.4, t, tilt) + 0.4;
    const y = yLaunch + (yLand - yLaunch) * u - 4 * u * (1 - u) * DROP_2_PEAK_H;
    const edge = u < 0.16 ? u / 0.16 : u > 0.84 ? (1 - u) / 0.16 : 1;
    const r = DROP_2_R * edge * (0.78 + 0.28 * Math.sin(u * Math.PI));
    if (r > 0.08) {
      dropsPath +=
        dropsPath.length > 0 ? ` ${appendDropCircle(x, y, r)}` : appendDropCircle(x, y, r);
    }
  } else if (p2 > FLIGHT_END) {
    ripple2Hit = DROP_2_X1;
    ripple2Dt = (p2 - FLIGHT_END) * DROP_2_PERIOD;
  }

  const xs: number[] = [];
  const frontYs: number[] = [];
  const backYs: number[] = [];

  for (let i = 0; i < SAMPLE_COUNT; i += 1) {
    const u = i / (SAMPLE_COUNT - 1);
    const x = 0.8 + u * 14.4;
    let yF = baseFrontY(u, t, tilt);

    if (ripple1Hit >= 0) {
      const dist = Math.abs(x - ripple1Hit);
      const env =
        Math.exp(-ripple1Dt * 5.2) * Math.exp(-Math.pow((dist - ripple1Dt * 8.1) / 2.6, 2));
      yF += DROP_1_R * 1.45 * env * Math.cos(ripple1Dt * 22 - dist * 1.35);
    }
    if (ripple2Hit >= 0) {
      const dist = Math.abs(x - ripple2Hit);
      const env =
        Math.exp(-ripple2Dt * 5.2) * Math.exp(-Math.pow((dist - ripple2Dt * 8.1) / 2.6, 2));
      yF += DROP_2_R * 1.45 * env * Math.cos(ripple2Dt * 22 - dist * 1.35);
    }

    const yB =
      8.65 +
      (u - 0.5) * tilt * 0.62 +
      Math.sin(u * 4.9 - t * 3.85 + 2.4) * 1.02 +
      Math.sin(u * 8.4 - t * 6.2) * 0.38;

    xs.push(x);
    frontYs.push(Math.max(5.4, Math.min(13.2, yF)));
    backYs.push(Math.max(5.2, Math.min(13.0, yB)));
  }

  return {
    frontPath: buildSplinePaths(xs, frontYs, true),
    backPath: buildSplinePaths(xs, backYs, true),
    crestPath: buildSplinePaths(xs, frontYs, false),
    dropsPath: dropsPath.length > 0 ? dropsPath : "M 0 0",
  };
}

export interface WorkingWaterIconProps {
  readonly colorClassName?: string;
  readonly size?: number;
  readonly phaseKey?: string | undefined;
}

export function WorkingWaterIcon({
  colorClassName = "text-adaptive-sky-600-400",
  size = 16,
  phaseKey,
}: WorkingWaterIconProps) {
  const reducedMotion = useReducedMotion();
  const resolved = useResolveClassNames(colorClassName);
  const resolvedHighlight = useResolveClassNames("text-white");
  const color = typeof resolved.color === "string" ? resolved.color : "currentColor";
  const highlightColor =
    typeof resolvedHighlight.color === "string" ? resolvedHighlight.color : "currentColor";
  const rawId = useId();
  const clipId = `t4w_${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const phaseSeed = hashPhaseSeed(phaseKey);
  const initialFrame = buildWorkingWaterFrame(INITIAL_TIME_SEC + phaseSeed);

  const clockSec = useSharedValue(INITIAL_TIME_SEC + phaseSeed);
  const accumSec = useSharedValue(0);

  const frameCallback = useFrameCallback((frameInfo) => {
    "worklet";
    const deltaMs = frameInfo.timeSincePreviousFrame;
    if (deltaMs === null || deltaMs <= 0) return;
    const clampedSec = deltaMs > 50 ? 0.05 : deltaMs / 1000;
    accumSec.value += clampedSec;
    if (accumSec.value < FRAME_INTERVAL_SEC) return;
    clockSec.value += accumSec.value;
    accumSec.value = 0;
  }, false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to AppState so the UI-thread fluid ticker pauses when backgrounded or when reduced motion is enabled
  useEffect(() => {
    const syncActive = (state: string | null | undefined) => {
      frameCallback.setActive(!reducedMotion && state === "active");
    };
    syncActive(AppState.currentState);
    const sub = AppState.addEventListener("change", syncActive);
    return () => {
      sub.remove();
      frameCallback.setActive(false);
    };
  }, [frameCallback, reducedMotion]);

  const frame = useDerivedValue(() => {
    "worklet";
    return buildWorkingWaterFrame(clockSec.value);
  });

  const backProps = useAnimatedProps(() => ({ d: frame.value.backPath }));
  const frontProps = useAnimatedProps(() => ({ d: frame.value.frontPath }));
  const crestProps = useAnimatedProps(() => ({ d: frame.value.crestPath }));
  const dropsProps = useAnimatedProps(() => ({ d: frame.value.dropsPath }));

  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Defs>
        <ClipPath id={clipId}>
          <Circle cx={8} cy={8} r={6.05} />
        </ClipPath>
      </Defs>
      <Circle cx={8} cy={8} r={6.38} fill={color} opacity={0.13} />
      <G clipPath={`url(#${clipId})`}>
        <AnimatedPath
          d={initialFrame.backPath}
          animatedProps={backProps}
          fill={color}
          opacity={0.3}
        />
        <AnimatedPath
          d={initialFrame.frontPath}
          animatedProps={frontProps}
          fill={color}
          opacity={0.93}
        />
        <AnimatedPath
          d={initialFrame.crestPath}
          animatedProps={crestProps}
          stroke={highlightColor}
          strokeWidth={0.62}
          strokeLinecap="round"
          opacity={0.54}
          fill="none"
        />
        <AnimatedPath
          d={initialFrame.dropsPath}
          animatedProps={dropsProps}
          fill={color}
          opacity={0.95}
        />
      </G>
      <Path
        d="M 4.3 5.2 A 4.8 4.8 0 0 1 7.6 3.2"
        stroke={highlightColor}
        strokeWidth={0.95}
        strokeLinecap="round"
        opacity={0.48}
        fill="none"
      />
      <Circle cx={8} cy={8} r={6.35} stroke={color} strokeWidth={1.18} opacity={0.44} fill="none" />
    </Svg>
  );
}
