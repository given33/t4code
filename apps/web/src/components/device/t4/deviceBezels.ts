import type { DevicePlatform } from "@t3tools/contracts/device";

import ipadA16Url from "./bezels/ipad-a16.webp?url";
import ipadAir11Url from "./bezels/ipad-air-11.webp?url";
import ipadAir13Url from "./bezels/ipad-air-13.webp?url";
import ipadMiniUrl from "./bezels/ipad-mini.webp?url";
import ipadPro11Url from "./bezels/ipad-pro-11.webp?url";
import ipadPro13Url from "./bezels/ipad-pro-13.webp?url";
import iphone17ProMaxUrl from "./bezels/iphone-17-pro-max.webp?url";
import iphone17ProUrl from "./bezels/iphone-17-pro.webp?url";
import iphone17Url from "./bezels/iphone-17.webp?url";
import iphone18ProMaxUrl from "./bezels/iphone-18-pro-max.webp?url";
import iphone18ProUrl from "./bezels/iphone-18-pro.webp?url";
import iphoneAirUrl from "./bezels/iphone-air.webp?url";

export type AppleBezelId =
  | "iphone-18-pro"
  | "iphone-18-pro-max"
  | "iphone-17-pro"
  | "iphone-17-pro-max"
  | "iphone-17"
  | "iphone-air"
  | "ipad-pro-13"
  | "ipad-pro-11"
  | "ipad-air-13"
  | "ipad-air-11"
  | "ipad-mini"
  | "ipad-a16";

export type SyntheticBezelVariant = "android-phone" | "android-tablet" | "ios-phone" | "ios-tablet";

export interface BezelScreenRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** Circular CSS corner radius as a ratio of screen short edge. */
  readonly radiusRatio: number;
}

export interface AppleImageBezel {
  readonly kind: "apple-image";
  readonly id: AppleBezelId;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly screen: BezelScreenRect;
}

export interface SyntheticBezelSpec {
  readonly variant: SyntheticBezelVariant;
  readonly width: number;
  readonly height: number;
  readonly bezelX: number;
  readonly bezelY: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly screenRx: number;
  readonly bodyRx: number;
}

export interface SyntheticDeviceBezelModel {
  readonly kind: "synthetic";
  readonly spec: SyntheticBezelSpec;
  readonly width: number;
  readonly height: number;
  readonly screen: BezelScreenRect;
}

export type DeviceBezel = AppleImageBezel | SyntheticDeviceBezelModel;

const APPLE_BEZELS: Readonly<Record<AppleBezelId, AppleImageBezel>> = {
  "iphone-18-pro": {
    kind: "apple-image",
    id: "iphone-18-pro",
    url: iphone18ProUrl,
    width: 584,
    height: 1200,
    screen: { left: 0.0411, top: 0.0167, width: 0.9178, height: 0.9667, radiusRatio: 0.13 },
  },
  "iphone-18-pro-max": {
    kind: "apple-image",
    id: "iphone-18-pro-max",
    url: iphone18ProMaxUrl,
    width: 580,
    height: 1200,
    screen: { left: 0.0362, top: 0.0142, width: 0.9276, height: 0.9717, radiusRatio: 0.12 },
  },
  "iphone-17-pro": {
    kind: "apple-image",
    id: "iphone-17-pro",
    url: iphone17ProUrl,
    width: 584,
    height: 1200,
    screen: { left: 0.0411, top: 0.0167, width: 0.9178, height: 0.9667, radiusRatio: 0.13 },
  },
  "iphone-17-pro-max": {
    kind: "apple-image",
    id: "iphone-17-pro-max",
    url: iphone17ProMaxUrl,
    width: 580,
    height: 1200,
    screen: { left: 0.0362, top: 0.0142, width: 0.9276, height: 0.9717, radiusRatio: 0.12 },
  },
  "iphone-17": {
    kind: "apple-image",
    id: "iphone-17",
    url: iphone17Url,
    width: 582,
    height: 1200,
    screen: { left: 0.0378, top: 0.015, width: 0.9244, height: 0.97, radiusRatio: 0.13 },
  },
  "iphone-air": {
    kind: "apple-image",
    id: "iphone-air",
    url: iphoneAirUrl,
    width: 582,
    height: 1200,
    screen: { left: 0.0378, top: 0.0158, width: 0.9244, height: 0.9692, radiusRatio: 0.124 },
  },
  "ipad-pro-13": {
    kind: "apple-image",
    id: "ipad-pro-13",
    url: ipadPro13Url,
    width: 920,
    height: 1200,
    screen: { left: 0.0391, top: 0.0308, width: 0.9196, height: 0.9392, radiusRatio: 0.023 },
  },
  "ipad-pro-11": {
    kind: "apple-image",
    id: "ipad-pro-11",
    url: ipadPro11Url,
    width: 854,
    height: 1200,
    screen: { left: 0.048, top: 0.0358, width: 0.9016, height: 0.93, radiusRatio: 0.028 },
  },
  "ipad-air-13": {
    kind: "apple-image",
    id: "ipad-air-13",
    url: ipadAir13Url,
    width: 920,
    height: 1200,
    screen: { left: 0.0413, top: 0.0333, width: 0.9152, height: 0.935, radiusRatio: 0.013 },
  },
  "ipad-air-11": {
    kind: "apple-image",
    id: "ipad-air-11",
    url: ipadAir11Url,
    width: 866,
    height: 1200,
    screen: { left: 0.0577, top: 0.0433, width: 0.8822, height: 0.915, radiusRatio: 0.018 },
  },
  "ipad-mini": {
    kind: "apple-image",
    id: "ipad-mini",
    url: ipadMiniUrl,
    width: 814,
    height: 1200,
    screen: { left: 0.0528, top: 0.0383, width: 0.8943, height: 0.925, radiusRatio: 0.05 },
  },
  "ipad-a16": {
    kind: "apple-image",
    id: "ipad-a16",
    url: ipadA16Url,
    width: 868,
    height: 1200,
    screen: { left: 0.0599, top: 0.045, width: 0.8779, height: 0.9117, radiusRatio: 0.023 },
  },
};

export function resolveAppleDeviceBezelId(
  platform: DevicePlatform,
  deviceName: string,
): AppleBezelId | null {
  if (platform !== "ios") return null;
  const name = deviceName.trim();
  if (!name || /\bduo\b/i.test(name)) return null;

  // Official Apple Product Bezels for iPhone 17/18/Air (older Dynamic Island generations reuse matching 17 sizes).
  if (/^iPhone\b/i.test(name)) {
    if (/\b18\b.*\bPro\s+Max\b/i.test(name)) return "iphone-18-pro-max";
    if (/\b18\b/i.test(name)) return "iphone-18-pro";
    if (/\b17\b.*\bPro\s+Max\b/i.test(name)) return "iphone-17-pro-max";
    if (/\b17\b.*\bPro\b/i.test(name)) return "iphone-17-pro";
    if (/\b17\b(?!e\b)/i.test(name)) return "iphone-17";
    if (/\bAir\b/i.test(name)) return "iphone-air";
    if (/\b1[456]\b.*\b(Pro\s+Max|Plus)\b/i.test(name)) return "iphone-17-pro-max";
    if (/\b16\b.*\bPro\b/i.test(name)) return "iphone-17-pro";
    if (/\b16\b(?!e\b)/i.test(name) || /\b15\b/i.test(name) || /\b14\b.*\bPro\b/i.test(name)) {
      return "iphone-17";
    }
    return null;
  }

  if (/^iPad\b/i.test(name)) {
    if (/\bmini\b/i.test(name)) {
      return /\b(4|5th)\b/i.test(name) ? null : "ipad-mini";
    }
    if (/\bPro\b/i.test(name)) {
      if (/\b(13|12\.9)\b/i.test(name)) return "ipad-pro-13";
      if (/\b11\b/i.test(name)) return "ipad-pro-11";
      return null;
    }
    if (/\bAir\b/i.test(name)) {
      if (/\b13\b/i.test(name)) return "ipad-air-13";
      if (/\b(11|4th|5th|M[2-9])\b/i.test(name)) return "ipad-air-11";
      return null;
    }
    if (/\b(A16|10th)\b/i.test(name)) return "ipad-a16";
    return null;
  }

  return null;
}

export function createSyntheticDeviceBezel(
  variant: SyntheticBezelVariant,
  portraitAspect: number,
): SyntheticDeviceBezelModel {
  const safeAspect = Math.min(0.95, Math.max(0.38, portraitAspect || 9 / 20));
  const isTablet = variant === "android-tablet" || variant === "ios-tablet";
  const isAndroidPhone = variant === "android-phone";
  const screenHeight = isTablet ? 856 : isAndroidPhone ? 920 : 911;
  const screenWidth = Math.round(screenHeight * safeAspect);
  const bezelX = isTablet ? 32 : isAndroidPhone ? 14 : 20;
  const bezelY = isTablet ? 33 : isAndroidPhone ? 14 : 18.5;
  const width = screenWidth + bezelX * 2;
  const height = screenHeight + bezelY * 2;
  const screenRx = isTablet ? 22 : isAndroidPhone ? 34 : 56;
  // Keep outer frame radius concentric with screenRx + bezel thickness.
  const bodyRx = isTablet ? 42 : isAndroidPhone ? 45 : 71;
  return {
    kind: "synthetic",
    spec: {
      variant,
      width,
      height,
      bezelX,
      bezelY,
      screenWidth,
      screenHeight,
      screenRx,
      bodyRx,
    },
    width,
    height,
    screen: {
      left: bezelX / width,
      top: bezelY / height,
      width: screenWidth / width,
      height: screenHeight / height,
      radiusRatio:
        (screenRx * (isAndroidPhone ? 0.98 : 0.96)) / Math.min(screenWidth, screenHeight),
    },
  };
}

export function resolveDeviceBezel(
  platform: DevicePlatform,
  deviceName: string,
  portraitAspect: number,
): DeviceBezel | null {
  const name = deviceName.trim();
  if (platform === "ios" && /\bduo\b/i.test(name)) return null;

  const appleId = resolveAppleDeviceBezelId(platform, name);
  if (appleId) return APPLE_BEZELS[appleId];

  const namedTablet = /\b(ipad|tablet|pad)\b/i.test(name);
  const namedPhone = /\b(iphone|phone)\b/i.test(name);
  const isTablet = namedTablet || (!namedPhone && portraitAspect >= 0.6);
  const variant: SyntheticBezelVariant =
    platform === "ios"
      ? isTablet
        ? "ios-tablet"
        : "ios-phone"
      : isTablet
        ? "android-tablet"
        : "android-phone";
  return createSyntheticDeviceBezel(variant, portraitAspect);
}

export interface BezelFrameLayout {
  readonly outerWidth: number;
  readonly outerHeight: number;
  readonly portraitBezelWidth: number;
  readonly portraitBezelHeight: number;
  readonly screenLeft: number;
  readonly screenTop: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly screenRadius: number;
}

const BEZEL_PADDING_X = 24;
const BEZEL_PADDING_Y = 24;

export function resolveBezelRotation(
  screen: {
    readonly width: number;
    readonly height: number;
    readonly orientation?: string;
  } | null,
): number {
  if (!screen) return 0;
  switch (screen.orientation) {
    case "landscape_left":
      return 90;
    case "landscape_right":
      return -90;
    case "portrait_upside_down":
      return 180;
    default:
      return screen.width > screen.height ? -90 : 0;
  }
}

export function fitDeviceBezelFrame(
  bezel: DeviceBezel,
  hostWidth: number,
  hostHeight: number,
  rightInset: number,
  rotation: number,
): BezelFrameLayout {
  const availW = Math.max(0, hostWidth - rightInset - BEZEL_PADDING_X);
  const availH = Math.max(0, hostHeight - BEZEL_PADDING_Y);
  if (availW === 0 || availH === 0) {
    return {
      outerWidth: 0,
      outerHeight: 0,
      portraitBezelWidth: 0,
      portraitBezelHeight: 0,
      screenLeft: 0,
      screenTop: 0,
      screenWidth: 0,
      screenHeight: 0,
      screenRadius: 0,
    };
  }

  const sideways = rotation === 90 || rotation === -90;
  const bezelAspect = sideways ? bezel.height / bezel.width : bezel.width / bezel.height;
  const byHeightW = availH * bezelAspect;
  const outerWidth = byHeightW <= availW ? byHeightW : availW;
  const outerHeight = byHeightW <= availW ? availH : availW / bezelAspect;

  const portraitBezelWidth = sideways ? outerHeight : outerWidth;
  const portraitBezelHeight = sideways ? outerWidth : outerHeight;

  const sLeft = portraitBezelWidth * bezel.screen.left;
  const sTop = portraitBezelHeight * bezel.screen.top;
  const sWidth = portraitBezelWidth * bezel.screen.width;
  const sHeight = portraitBezelHeight * bezel.screen.height;
  const sRight = portraitBezelWidth - sLeft - sWidth;
  const sBottom = portraitBezelHeight - sTop - sHeight;

  let screenLeft = sLeft;
  let screenTop = sTop;
  let screenWidth = sWidth;
  let screenHeight = sHeight;

  if (rotation === 180) {
    screenLeft = sRight;
    screenTop = sBottom;
  } else if (rotation === 90) {
    screenLeft = sBottom;
    screenTop = sLeft;
    screenWidth = sHeight;
    screenHeight = sWidth;
  } else if (rotation === -90) {
    screenLeft = sTop;
    screenTop = sRight;
    screenWidth = sHeight;
    screenHeight = sWidth;
  }

  const screenRadius = Math.min(screenWidth, screenHeight) * bezel.screen.radiusRatio;
  return {
    outerWidth,
    outerHeight,
    portraitBezelWidth,
    portraitBezelHeight,
    screenLeft,
    screenTop,
    screenWidth,
    screenHeight,
    screenRadius,
  };
}
