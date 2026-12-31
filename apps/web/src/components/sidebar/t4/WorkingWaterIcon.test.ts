import { describe, expect, it } from "vite-plus/test";

import { buildWorkingWaterFrame, hashPhaseSeed } from "./WorkingWaterIcon";

describe("WorkingWaterIcon fluid synthesis", () => {
  it("produces deterministic phase offsets within [0, 6.28)", () => {
    const a = hashPhaseSeed("thread-alpha");
    const b = hashPhaseSeed("thread-beta");
    expect(a).toBe(hashPhaseSeed("thread-alpha"));
    expect(a).not.toBe(b);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThan(6.28);
    expect(hashPhaseSeed(undefined)).toBe(0.35);
  });

  it("synthesizes closed liquid paths, crest strokes, and airborne droplets across time", () => {
    let sawDropletArc = false;
    let sawEmptyDropFallback = false;

    for (let step = 0; step < 60; step += 1) {
      const frame = buildWorkingWaterFrame(step * 0.08);
      expect(frame.frontPath).toMatch(/^M .+ C .+ L 18 22 L -2 22 Z$/);
      expect(frame.backPath).toMatch(/^M .+ C .+ L 18 22 L -2 22 Z$/);
      expect(frame.crestPath).toMatch(/^M .+ C /);
      expect(frame.crestPath).not.toContain("Z");
      if (frame.dropsPath.includes(" A ")) {
        sawDropletArc = true;
      } else {
        expect(frame.dropsPath).toBe("M 0 0");
        sawEmptyDropFallback = true;
      }
    }

    expect(sawDropletArc).toBe(true);
    expect(sawEmptyDropFallback).toBe(true);
  });
});
