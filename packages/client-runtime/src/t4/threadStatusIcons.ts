// Shared 20-unit paths keep the web and React Native rows aligned at small sizes.
// Both renderers inherit the color of the status label.
function line(d: string, strokeWidth: number, opacity = 1) {
  return { d, stroke: "currentColor", strokeWidth, opacity };
}

function fill(d: string, opacity = 1) {
  return { d, fill: "currentColor", opacity };
}

function outline(d: string, strokeWidth: number, strokeOpacity: number, fillOpacity: number) {
  return {
    d,
    stroke: "currentColor",
    strokeWidth,
    strokeOpacity,
    fill: "currentColor",
    fillOpacity,
  };
}

function dot(x: number, y: number, r: number) {
  return fill(`M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`);
}

type Layer = ReturnType<typeof line> | ReturnType<typeof fill>;

function badge(shape: string, ...symbol: Layer[]) {
  return [outline(shape, 1.55, 0.61, 0.072), ...symbol].map((layer) => ({
    ...layer,
    transform: "translate(0.7 0.7) scale(0.93)",
  }));
}

const disc = "M10 1.82a8.18 8.18 0 1 1 0 16.36 8.18 8.18 0 1 1 0-16.36Z";
const bubble =
  "M9.95 2C5 2 1.6 5.3 1.6 9.46c0 2.17 1.13 4.45 2.94 5.53l-.82 3.1 4.44-1.45c.65.12 1.12.14 1.79.14 4.77 0 8.45-3.13 8.45-7.32S14.72 2 9.95 2Z";
const cloud = "M5.42 16.25a4.2 4.2 0 0 1-1-8.3A5.8 5.8 0 0 1 15.6 7a4.83 4.83 0 0 1-.9 9.25Z";
const pin = "M6.9 2.92 6.28 8.2Q3.83 9.59 3.83 12.38H16.17Q16.17 9.59 13.72 8.2L13.1 2.92Z";

export const threadStatusIcons = {
  waiting: badge(disc, line("M7.6 7v6m4.8-6v6", 2.3)),
  done: badge(disc, line("M5.74 10.07l2.87 2.95 5.87-6.16", 2.32)),
  input: badge(
    bubble,
    line("M7.5 7.74c.16-2.72 5.11-3.03 5.11-.13 0 1.98-2.57 1.88-2.57 3.45", 2.05),
    dot(10, 13.6, 1.04),
  ),
  approval: badge(
    "M10 1.55c2.2 1.4 4.77 2.26 7.15 2.77v5.02c0 4.23-2.83 7.05-7.15 9.14-4.32-2.09-7.15-4.91-7.15-9.14V4.32C5.23 3.81 7.8 2.95 10 1.55Z",
    line("M6.41 9.48l2.51 2.55 4.71-5.02", 2.07),
  ),
  action: badge(
    "M3.34 2.55 17.74 9.2c.69.34.52 1.17-.15 1.32l-5.04 1.24-1.72 5.69c-.23.69-1.12.7-1.44.01L2.41 3.54c-.36-.75.22-1.31.93-.99Z",
    line("M5.9 6.03 10.81 10.86", 1.8),
  ),
  request: badge(bubble, dot(10, 7.34, 2.27), fill("M5.87 13.4c0-3.57 8.26-3.57 8.26 0Z")),
  woke: badge(
    "M4.06 8.28a5.94 5.94 0 0 1 11.88 0v1.27c0 2.08 1.84 2.88 1.84 4.26 0 .69-.59 1.13-1.46 1.13H3.68c-.87 0-1.46-.44-1.46-1.13 0-1.38 1.84-2.18 1.84-4.26Z",
    line("M7.73 16.81Q10 19.23 12.27 16.81M10 1.2V2.1", 1.78),
  ),
  failed: badge(disc, line("M6.98 6.98l6.04 6.04m0-6.04-6.04 6.04", 2.28)),
  limited: badge(disc, line("M5.75 10h8.5", 2.25)),
  connecting: [
    line("M2.4 7.68q7.62-7.28 15.2 0M5.67 10.9q4.3-4.02 8.66 0", 1.84),
    dot(10, 14.06, 1.48),
  ],
  reconnecting: [
    line(
      "M3.02 7.68A7.36 7.36 0 0 1 16.55 6.4M16.9 2.92V7.1h-4.16M16.92 12.21a7.28 7.28 0 0 1-13.53 1.3m-.32 3.55V12.9h4.17",
      1.84,
    ),
  ],
  offline: [
    fill(cloud, 0.12),
    line(
      "M8.1 4a5.62 5.62 0 0 1 7.43 3.1 4.72 4.72 0 0 1 2.4 7.6M5.57 6.88a5 5 0 0 0-.54 1.76 3.89 3.89 0 0 0 .75 7.61h9.44M2.4 2.45l15.17 15.1",
      1.73,
    ),
  ],
  pending: badge(cloud, line("M10 14.5V7.82M7.11 10.67 10 7.68l2.89 2.99", 1.83)),
  pin: [
    line("M10 12.45v5.67", 1.86),
    fill("M6.28 8.2Q3.83 9.59 3.83 12.38H16.17Q16.17 9.59 13.72 8.2Z", 0.235),
    outline(pin, 1.65, 0.8, 0.08),
    line("M5.83 2.58h8.34", 2.03),
  ].map((layer) => ({ ...layer, transform: "rotate(31 10 10)" })),
  draft: badge(
    "m2.46 17.49 1.21-5.03L13 3.11a2.62 2.62 0 0 1 3.87 3.87l-9.36 9.34Z",
    line("M11.62 4.71l3.7 3.73M4.19 12.5l3.29 3.2M2.55 17.5l2.44-2.44", 1.7),
  ),
  queue: [
    line("M3.5 6.11V3.92a1.7 1.7 0 0 1 1.7-1.7h9.6a1.7 1.7 0 0 1 1.7 1.7v2.19", 1.52),
    ...badge(
      "M2.3 8.16h15.4v7.29a2.06 2.06 0 0 1-2.06 2.05H4.36a2.06 2.06 0 0 1-2.06-2.05Z",
      line("M7.6 11.33h4.8", 1.76),
    ),
  ],
  snoozed: badge(disc, line("M10 5.5v4.69l3.14 1.7", 1.89)),
  settled: [line("m1.7 10.44 3.06 3.27L11 6.44m-2.92 4.21 2.75 3.06 7.45-8.01", 1.94)],
  waits: badge(bubble, dot(6.38, 9.55, 1.2), dot(10, 9.55, 1.2), dot(13.62, 9.55, 1.2)),
  pressure: badge(
    "M8.68 3.15c.64-1.1 2-1.1 2.64 0l7.22 12.25a1.47 1.47 0 0 1-1.32 2.2H2.78a1.47 1.47 0 0 1-1.32-2.2Z",
    line("M10 7.25v4.12", 2.06),
    dot(10, 14.22, 1.09),
  ),
} as const;

export type ThreadStatusIconName = keyof typeof threadStatusIcons;
