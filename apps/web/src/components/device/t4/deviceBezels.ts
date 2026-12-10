import type { DevicePlatform } from "@t3tools/contracts";

import ipadA16Url from "./bezels/ipad-a16.webp?url";
import ipadAir11Url from "./bezels/ipad-air-11.webp?url";
import ipadAir13Url from "./bezels/ipad-air-13.webp?url";
import ipadMiniUrl from "./bezels/ipad-mini.webp?url";
import ipadPro11Url from "./bezels/ipad-pro-11.webp?url";
import ipadPro13Url from "./bezels/ipad-pro-13.webp?url";
import iphone16PlusUrl from "./bezels/iphone-16-plus.webp?url";
import iphone16ProMaxUrl from "./bezels/iphone-16-pro-max.webp?url";
import iphone16ProUrl from "./bezels/iphone-16-pro.webp?url";
import iphone16Url from "./bezels/iphone-16.webp?url";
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
  | "iphone-16-pro"
  | "iphone-16-pro-max"
  | "iphone-16"
  | "iphone-16-plus"
  | "ipad-pro-13"
  | "ipad-pro-11"
  | "ipad-air-13"
  | "ipad-air-11"
  | "ipad-mini"
  | "ipad-a16";

export interface AppleDeviceBezel {
  readonly id: AppleBezelId;
  readonly url: string;
  readonly width: number;
  readonly height: number;
  /** Portrait-normalized transparent screen opening inside the trimmed bezel image. */
  readonly screen: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
    /** Circular CSS corner radius as a ratio of screen short edge (kept slightly under squircle). */
    readonly radiusRatio: number;
  };
}

const APPLE_BEZELS: Readonly<Record<AppleBezelId, AppleDeviceBezel>> = {
  "iphone-18-pro": {
    id: "iphone-18-pro",
    url: iphone18ProUrl,
    width: 584,
    height: 1200,
    screen: { left: 0.0439, top: 0.0184, width: 0.9123, height: 0.9636, radiusRatio: 0.13 },
  },
  "iphone-18-pro-max": {
    id: "iphone-18-pro-max",
    url: iphone18ProMaxUrl,
    width: 580,
    height: 1200,
    screen: { left: 0.0391, top: 0.0162, width: 0.9218, height: 0.9679, radiusRatio: 0.12 },
  },
  "iphone-17-pro": {
    id: "iphone-17-pro",
    url: iphone17ProUrl,
    width: 584,
    height: 1200,
    screen: { left: 0.0439, top: 0.0184, width: 0.9123, height: 0.9636, radiusRatio: 0.13 },
  },
  "iphone-17-pro-max": {
    id: "iphone-17-pro-max",
    url: iphone17ProMaxUrl,
    width: 580,
    height: 1200,
    screen: { left: 0.0391, top: 0.0162, width: 0.9218, height: 0.9679, radiusRatio: 0.12 },
  },
  "iphone-17": {
    id: "iphone-17",
    url: iphone17Url,
    width: 582,
    height: 1200,
    screen: { left: 0.0418, top: 0.0166, width: 0.9171, height: 0.9668, radiusRatio: 0.13 },
  },
  "iphone-air": {
    id: "iphone-air",
    url: iphoneAirUrl,
    width: 582,
    height: 1200,
    screen: { left: 0.0415, top: 0.0173, width: 0.917, height: 0.9658, radiusRatio: 0.124 },
  },
  "iphone-16-pro": {
    id: "iphone-16-pro",
    url: iphone16ProUrl,
    width: 580,
    height: 1200,
    screen: { left: 0.0404, top: 0.0169, width: 0.9192, height: 0.9661, radiusRatio: 0.13 },
  },
  "iphone-16-pro-max": {
    id: "iphone-16-pro-max",
    url: iphone16ProMaxUrl,
    width: 580,
    height: 1200,
    screen: { left: 0.0378, top: 0.0155, width: 0.9244, height: 0.9689, radiusRatio: 0.119 },
  },
  "iphone-16": {
    id: "iphone-16",
    url: iphone16Url,
    width: 590,
    height: 1200,
    screen: { left: 0.0524, top: 0.0228, width: 0.8952, height: 0.9544, radiusRatio: 0.116 },
  },
  "iphone-16-plus": {
    id: "iphone-16-plus",
    url: iphone16PlusUrl,
    width: 588,
    height: 1200,
    screen: { left: 0.0483, top: 0.0209, width: 0.9034, height: 0.9582, radiusRatio: 0.106 },
  },
  "ipad-pro-13": {
    id: "ipad-pro-13",
    url: ipadPro13Url,
    width: 920,
    height: 1200,
    screen: { left: 0.0408, top: 0.0327, width: 0.9161, height: 0.9361, radiusRatio: 0.023 },
  },
  "ipad-pro-11": {
    id: "ipad-pro-11",
    url: ipadPro11Url,
    width: 854,
    height: 1200,
    screen: { left: 0.0501, top: 0.0372, width: 0.8977, height: 0.9272, radiusRatio: 0.028 },
  },
  "ipad-air-13": {
    id: "ipad-air-13",
    url: ipadAir13Url,
    width: 920,
    height: 1200,
    screen: { left: 0.0436, top: 0.0348, width: 0.911, height: 0.9318, radiusRatio: 0.013 },
  },
  "ipad-air-11": {
    id: "ipad-air-11",
    url: ipadAir11Url,
    width: 866,
    height: 1200,
    screen: { left: 0.06, top: 0.0448, width: 0.8779, height: 0.9119, radiusRatio: 0.018 },
  },
  "ipad-mini": {
    id: "ipad-mini",
    url: ipadMiniUrl,
    width: 814,
    height: 1200,
    screen: { left: 0.0558, top: 0.0402, width: 0.8884, height: 0.9216, radiusRatio: 0.05 },
  },
  "ipad-a16": {
    id: "ipad-a16",
    url: ipadA16Url,
    width: 868,
    height: 1200,
    screen: { left: 0.0623, top: 0.0466, width: 0.8733, height: 0.9087, radiusRatio: 0.023 },
  },
};

export function resolveAppleDeviceBezelId(
  platform: DevicePlatform,
  deviceName: string,
): AppleBezelId | null {
  if (platform !== "ios") return null;
  const name = deviceName.trim();
  if (!name || /\bduo\b/i.test(name)) return null;

  // iPhone (Dynamic Island generations only so notch/home-button simulators never get a false island)
  if (/^iPhone\b/i.test(name)) {
    if (/\b18\b.*\bPro\s+Max\b/i.test(name)) return "iphone-18-pro-max";
    if (/\b18\b.*\bPro\b/i.test(name)) return "iphone-18-pro";
    if (/\b18\b/i.test(name)) return "iphone-18-pro";
    if (/\b17\b.*\bPro\s+Max\b/i.test(name)) return "iphone-17-pro-max";
    if (/\b17\b.*\bPro\b/i.test(name)) return "iphone-17-pro";
    if (/\b17\b(?!e\b)/i.test(name)) return "iphone-17";
    if (/\bAir\b/i.test(name)) return "iphone-air";
    if (/\b16\b.*\bPro\s+Max\b/i.test(name)) return "iphone-16-pro-max";
    if (/\b16\b.*\bPro\b/i.test(name)) return "iphone-16-pro";
    if (/\b16\b.*\bPlus\b/i.test(name)) return "iphone-16-plus";
    if (/\b16\b(?!e\b)/i.test(name)) return "iphone-16";
    if (/\b1[45]\b.*\bPro\s+Max\b/i.test(name)) return "iphone-16-plus";
    if (/\b1[45]\b.*\bPro\b/i.test(name)) return "iphone-16";
    if (/\b15\b.*\bPlus\b/i.test(name)) return "iphone-16-plus";
    if (/\b15\b/i.test(name)) return "iphone-16";
    return null;
  }

  // iPad (modern edge-to-edge families)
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

export function resolveAppleDeviceBezel(
  platform: DevicePlatform,
  deviceName: string,
): AppleDeviceBezel | null {
  const id = resolveAppleDeviceBezelId(platform, deviceName);
  return id ? APPLE_BEZELS[id] : null;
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

export function fitAppleBezelFrame(
  bezel: AppleDeviceBezel,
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
