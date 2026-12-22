import { describe, expect, it } from "vite-plus/test";

import {
  fitDeviceBezelFrame,
  resolveAppleDeviceBezelId,
  resolveBezelRotation,
  resolveDeviceBezel,
} from "./deviceBezels";

describe("resolveAppleDeviceBezelId & resolveDeviceBezel", () => {
  it("matches iPhone 17/18/Air, modern iPads, and older Dynamic Island iPhones to official Apple bezels", () => {
    expect(resolveAppleDeviceBezelId("ios", "iPhone 18 Pro")).toBe("iphone-18-pro");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 18 Pro Max")).toBe("iphone-18-pro-max");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 17 Pro")).toBe("iphone-17-pro");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 17 Pro Max")).toBe("iphone-17-pro-max");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 17")).toBe("iphone-17");
    expect(resolveAppleDeviceBezelId("ios", "iPhone Air")).toBe("iphone-air");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 16 Pro")).toBe("iphone-17-pro");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 16 Pro Max")).toBe("iphone-17-pro-max");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 16")).toBe("iphone-17");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 15 Pro")).toBe("iphone-17");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 14 Pro Max")).toBe("iphone-17-pro-max");
    expect(resolveAppleDeviceBezelId("ios", "iPad Pro 13-inch (M5) (16GB)")).toBe("ipad-pro-13");
    expect(resolveAppleDeviceBezelId("ios", "iPad Pro 11-inch (M5)")).toBe("ipad-pro-11");
    expect(resolveAppleDeviceBezelId("ios", "iPad Air 13-inch (M4)")).toBe("ipad-air-13");
    expect(resolveAppleDeviceBezelId("ios", "iPad Air 11-inch (M4)")).toBe("ipad-air-11");
    expect(resolveAppleDeviceBezelId("ios", "iPad mini (A20 Pro)")).toBe("ipad-mini");
    expect(resolveAppleDeviceBezelId("ios", "iPad (A16)")).toBe("ipad-a16");
  });

  it("provides flagship synthetic bezels for Android and non-Dynamic-Island iOS devices, skipping Duo", () => {
    expect(resolveDeviceBezel("ios", "iPhone Duo", 0.46)).toBeNull();

    const pixel = resolveDeviceBezel("android", "Pixel 9 Pro", 9 / 20);
    expect(pixel?.kind).toBe("synthetic");
    if (pixel?.kind === "synthetic") {
      expect(pixel.spec.variant).toBe("android-phone");
      expect(pixel.spec.screenWidth / pixel.spec.screenHeight).toBeCloseTo(9 / 20, 2);
      expect(pixel.spec.bezelX).toBe(pixel.spec.bezelY);
      expect(pixel.spec.screenRx).toBeLessThan(40);
      expect(pixel.screen.radiusRatio).toBeLessThan(0.09);
    }

    const tab = resolveDeviceBezel("android", "Pixel Tablet", 0.65);
    expect(tab?.kind).toBe("synthetic");
    if (tab?.kind === "synthetic") {
      expect(tab.spec.variant).toBe("android-tablet");
    }

    const iphone16e = resolveDeviceBezel("ios", "iPhone 16e", 9 / 19.5);
    expect(iphone16e?.kind).toBe("synthetic");
    if (iphone16e?.kind === "synthetic") {
      expect(iphone16e.spec.variant).toBe("ios-phone");
    }
  });
});

describe("fitDeviceBezelFrame & resolveBezelRotation", () => {
  it("fits portrait and landscape bezel frames accurately within the host viewport", () => {
    const bezel = resolveDeviceBezel("ios", "iPhone 17 Pro", 0.46);
    expect(bezel?.kind).toBe("apple-image");

    const portrait = fitDeviceBezelFrame(bezel!, 500, 824, 56, 0);
    expect(portrait.outerHeight).toBeCloseTo(800, 3);
    expect(portrait.outerWidth).toBeCloseTo((800 * 584) / 1200, 3);
    expect(portrait.screenWidth).toBeGreaterThan(0);
    expect(portrait.screenHeight).toBeGreaterThan(portrait.screenWidth);

    const widthLimited = fitDeviceBezelFrame(bezel!, 460, 824, 56, 0);
    expect(widthLimited.outerWidth).toBeCloseTo(380, 3);
    expect(widthLimited.outerHeight).toBeCloseTo((380 * 1200) / 584, 3);

    const landscape = fitDeviceBezelFrame(bezel!, 900, 500, 56, 90);
    expect(landscape.outerWidth).toBeGreaterThan(landscape.outerHeight);
    expect(landscape.screenWidth).toBeGreaterThan(landscape.screenHeight);
    expect(landscape.portraitBezelWidth).toBeCloseTo(landscape.outerHeight, 3);
    expect(landscape.portraitBezelHeight).toBeCloseTo(landscape.outerWidth, 3);
  });

  it("derives bezel rotation from orientation even when framebuffer is already landscape", () => {
    expect(resolveBezelRotation({ width: 2622, height: 1206, orientation: "landscape_left" })).toBe(
      90,
    );
    expect(
      resolveBezelRotation({ width: 2622, height: 1206, orientation: "landscape_right" }),
    ).toBe(-90);
    expect(resolveBezelRotation({ width: 1206, height: 2622, orientation: "portrait" })).toBe(0);
  });
});
