import { useEffect, useId, useRef } from "react";

const SAMPLE_COUNT = 13;
const INITIAL_TIME_SEC = 1.45;
// ~33fps cap on high-refresh displays so visible working rows stay fluid without pegging 120Hz GPUs.
const FRAME_INTERVAL_MS = 30;

const DROP_1 = {
  period: 1.63,
  offset: 0.12,
  x0: 5.2,
  x1: 9.8,
  peakH: 3.7,
  r: 0.84,
} as const;

const DROP_2 = {
  period: 2.27,
  offset: 0.58,
  x0: 10.4,
  x1: 6.0,
  peakH: 3.1,
  r: 0.68,
} as const;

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
  return Math.round(n * 100) / 100;
}

function baseFrontY(u: number, t: number, tilt: number): number {
  const w1 = Math.sin(u * 5.9 - t * 5.2) * 1.05;
  const w2 = Math.sin(u * 9.5 - t * 7.9 + 1.3) * 0.44;
  const w3 = Math.cos(u * 4.1 + t * 3.25) * 0.34;
  return 9.15 + (u - 0.5) * tilt + w1 + w2 + w3;
}

function appendDropCircle(cx: number, cy: number, r: number): string {
  const xL = round2(cx - r);
  const xR = round2(cx + r);
  const y = round2(cy);
  const rr = round2(r);
  return `M ${xL} ${y} A ${rr} ${rr} 0 1 0 ${xR} ${y} A ${rr} ${rr} 0 1 0 ${xL} ${y} Z`;
}

function buildSplinePath(xs: number[], ys: number[], closed: boolean): string {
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
  const tilt = Math.sin(t * 2.15) * 1.15 + Math.sin(t * 3.47 + 1.2) * 0.55;

  let dropsPath = "";
  let ripple1Hit = -1;
  let ripple1Dt = 0;
  let ripple2Hit = -1;
  let ripple2Dt = 0;

  const p1 = (((t / DROP_1.period + DROP_1.offset) % 1) + 1) % 1;
  if (p1 >= FLIGHT_START && p1 <= FLIGHT_END) {
    const u = (p1 - FLIGHT_START) / FLIGHT_SPAN;
    const x = DROP_1.x0 + (DROP_1.x1 - DROP_1.x0) * u;
    const yLaunch = baseFrontY((DROP_1.x0 - 0.8) / 14.4, t, tilt);
    const yLand = baseFrontY((DROP_1.x1 - 0.8) / 14.4, t, tilt) + 0.4;
    const y = yLaunch + (yLand - yLaunch) * u - 4 * u * (1 - u) * DROP_1.peakH;
    const edge = u < 0.16 ? u / 0.16 : u > 0.84 ? (1 - u) / 0.16 : 1;
    const r = DROP_1.r * edge * (0.78 + 0.28 * Math.sin(u * Math.PI));
    if (r > 0.08) dropsPath += appendDropCircle(x, y, r);
  } else if (p1 > FLIGHT_END) {
    ripple1Hit = DROP_1.x1;
    ripple1Dt = (p1 - FLIGHT_END) * DROP_1.period;
  }

  const p2 = (((t / DROP_2.period + DROP_2.offset) % 1) + 1) % 1;
  if (p2 >= FLIGHT_START && p2 <= FLIGHT_END) {
    const u = (p2 - FLIGHT_START) / FLIGHT_SPAN;
    const x = DROP_2.x0 + (DROP_2.x1 - DROP_2.x0) * u;
    const yLaunch = baseFrontY((DROP_2.x0 - 0.8) / 14.4, t, tilt);
    const yLand = baseFrontY((DROP_2.x1 - 0.8) / 14.4, t, tilt) + 0.4;
    const y = yLaunch + (yLand - yLaunch) * u - 4 * u * (1 - u) * DROP_2.peakH;
    const edge = u < 0.16 ? u / 0.16 : u > 0.84 ? (1 - u) / 0.16 : 1;
    const r = DROP_2.r * edge * (0.78 + 0.28 * Math.sin(u * Math.PI));
    if (r > 0.08) {
      const circle = appendDropCircle(x, y, r);
      dropsPath += dropsPath.length > 0 ? ` ${circle}` : circle;
    }
  } else if (p2 > FLIGHT_END) {
    ripple2Hit = DROP_2.x1;
    ripple2Dt = (p2 - FLIGHT_END) * DROP_2.period;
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
      yF += DROP_1.r * 1.45 * env * Math.cos(ripple1Dt * 22 - dist * 1.35);
    }
    if (ripple2Hit >= 0) {
      const dist = Math.abs(x - ripple2Hit);
      const env =
        Math.exp(-ripple2Dt * 5.2) * Math.exp(-Math.pow((dist - ripple2Dt * 8.1) / 2.6, 2));
      yF += DROP_2.r * 1.45 * env * Math.cos(ripple2Dt * 22 - dist * 1.35);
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
    frontPath: buildSplinePath(xs, frontYs, true),
    backPath: buildSplinePath(xs, backYs, true),
    crestPath: buildSplinePath(xs, frontYs, false),
    dropsPath: dropsPath.length > 0 ? dropsPath : "M 0 0",
  };
}

interface WaterInstance {
  svg: SVGSVGElement;
  doc: Document;
  phaseSeed: number;
  intersecting: boolean;
  back: SVGPathElement;
  front: SVGPathElement;
  crest: SVGPathElement;
  drops: SVGPathElement;
}

const instances = new Map<SVGSVGElement, WaterInstance>();
const docCounts = new Map<Document, number>();
let io: IntersectionObserver | null = null;
let reducedMotionQuery: MediaQueryList | null = null;
let rafId: number | null = null;
let lastFrameTs = 0;
let sharedClockSec = INITIAL_TIME_SEC;

function hasAnyActiveInstance(): boolean {
  if (reducedMotionQuery?.matches) return false;
  for (const inst of instances.values()) {
    if (inst.intersecting && inst.doc.visibilityState === "visible") return true;
  }
  return false;
}

function stopLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  lastFrameTs = 0;
}

function tick(ts: number) {
  rafId = null;
  if (!hasAnyActiveInstance()) {
    lastFrameTs = 0;
    return;
  }
  if (lastFrameTs === 0) {
    lastFrameTs = ts;
  } else {
    const elapsedMs = ts - lastFrameTs;
    if (elapsedMs >= FRAME_INTERVAL_MS) {
      sharedClockSec += Math.min(0.05, elapsedMs / 1000);
      lastFrameTs = ts;
      for (const inst of instances.values()) {
        if (!inst.intersecting || inst.doc.visibilityState !== "visible") continue;
        const frame = buildWorkingWaterFrame(sharedClockSec + inst.phaseSeed);
        inst.back.setAttribute("d", frame.backPath);
        inst.front.setAttribute("d", frame.frontPath);
        inst.crest.setAttribute("d", frame.crestPath);
        inst.drops.setAttribute("d", frame.dropsPath);
      }
    }
  }
  rafId = requestAnimationFrame(tick);
}

function syncLoop() {
  if (hasAnyActiveInstance()) {
    if (rafId === null) {
      rafId = requestAnimationFrame(tick);
    }
  } else {
    stopLoop();
  }
}

function releaseDoc(doc: Document) {
  const remaining = (docCounts.get(doc) ?? 1) - 1;
  if (remaining > 0) {
    docCounts.set(doc, remaining);
    return;
  }
  docCounts.delete(doc);
  doc.removeEventListener("visibilitychange", syncLoop);
}

function registerWaterInstance(inst: WaterInstance): () => void {
  if (typeof window === "undefined" || typeof IntersectionObserver === "undefined") {
    return () => undefined;
  }
  if (io === null) {
    reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotionQuery.addEventListener("change", syncLoop);
    io = new IntersectionObserver((entries, source) => {
      if (source !== io) return;
      for (const entry of entries) {
        const target = instances.get(entry.target as SVGSVGElement);
        if (!target) continue;
        target.intersecting = entry.isIntersecting;
      }
      syncLoop();
    });
  }
  const prevCount = docCounts.get(inst.doc) ?? 0;
  if (prevCount === 0) inst.doc.addEventListener("visibilitychange", syncLoop);
  docCounts.set(inst.doc, prevCount + 1);
  instances.set(inst.svg, inst);
  io.observe(inst.svg);

  return () => {
    instances.delete(inst.svg);
    io?.unobserve(inst.svg);
    releaseDoc(inst.doc);
    if (instances.size === 0) {
      stopLoop();
      io?.disconnect();
      io = null;
      reducedMotionQuery?.removeEventListener("change", syncLoop);
      reducedMotionQuery = null;
    } else {
      syncLoop();
    }
  };
}

export function WorkingWaterIcon(props: {
  readonly className?: string | undefined;
  readonly phaseKey?: string | undefined;
}) {
  const rawId = useId();
  const clipId = `t4w_${rawId.replace(/[^a-zA-Z0-9]/g, "")}`;
  const phaseSeed = hashPhaseSeed(props.phaseKey ?? rawId);
  const initialFrame = buildWorkingWaterFrame(INITIAL_TIME_SEC + phaseSeed);

  const svgRef = useRef<SVGSVGElement | null>(null);
  const backRef = useRef<SVGPathElement | null>(null);
  const frontRef = useRef<SVGPathElement | null>(null);
  const crestRef = useRef<SVGPathElement | null>(null);
  const dropsRef = useRef<SVGPathElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the SVG node to the shared visible-only rAF ticker and unregisters on unmount
  useEffect(() => {
    const svg = svgRef.current;
    const back = backRef.current;
    const front = frontRef.current;
    const crest = crestRef.current;
    const drops = dropsRef.current;
    if (!svg || !back || !front || !crest || !drops) return;
    return registerWaterInstance({
      svg,
      doc: svg.ownerDocument,
      phaseSeed,
      intersecting: false,
      back,
      front,
      crest,
      drops,
    });
  }, [phaseSeed]);

  return (
    <svg
      ref={svgRef}
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      className={props.className}
    >
      <defs>
        <clipPath id={clipId}>
          <circle cx="8" cy="8" r="6.05" />
        </clipPath>
      </defs>
      <circle cx="8" cy="8" r="6.38" fill="currentColor" opacity="0.13" />
      <g clipPath={`url(#${clipId})`}>
        <path ref={backRef} d={initialFrame.backPath} fill="currentColor" opacity="0.3" />
        <path ref={frontRef} d={initialFrame.frontPath} fill="currentColor" opacity="0.93" />
        <path
          ref={crestRef}
          d={initialFrame.crestPath}
          stroke="var(--color-zinc-25)"
          strokeWidth="0.62"
          strokeLinecap="round"
          opacity="0.54"
          fill="none"
        />
        <path ref={dropsRef} d={initialFrame.dropsPath} fill="currentColor" opacity="0.95" />
      </g>
      <path
        d="M 4.3 5.2 A 4.8 4.8 0 0 1 7.6 3.2"
        stroke="var(--color-zinc-25)"
        strokeWidth="0.95"
        strokeLinecap="round"
        opacity="0.48"
        fill="none"
      />
      <circle
        cx="8"
        cy="8"
        r="6.35"
        stroke="currentColor"
        strokeWidth="1.18"
        opacity="0.44"
        fill="none"
      />
    </svg>
  );
}
