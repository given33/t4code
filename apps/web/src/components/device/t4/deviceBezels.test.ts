import { describe, expect, it } from "vite-plus/test";

import {
  fitAppleBezelFrame,
  resolveAppleDeviceBezel,
  resolveAppleDeviceBezelId,
  resolveBezelRotation,
} from "./deviceBezels";

describe("resolveAppleDeviceBezelId", () => {
  it("matches modern iPhone and iPad simulator names to official Apple bezels", () => {
    expect(resolveAppleDeviceBezelId("ios", "iPhone 18 Pro")).toBe("iphone-18-pro");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 18 Pro Max")).toBe("iphone-18-pro-max");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 17 Pro")).toBe("iphone-17-pro");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 17 Pro Max")).toBe("iphone-17-pro-max");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 17")).toBe("iphone-17");
    expect(resolveAppleDeviceBezelId("ios", "iPhone Air")).toBe("iphone-air");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 16 Pro")).toBe("iphone-16-pro");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 16 Pro Max")).toBe("iphone-16-pro-max");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 16")).toBe("iphone-16");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 16 Plus")).toBe("iphone-16-plus");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 15 Pro")).toBe("iphone-16");
    expect(resolveAppleDeviceBezelId("ios", "iPhone 14 Pro Max")).toBe("iphone-16-plus");
    expect(resolveAppleDeviceBezelId("ios", "iPad Pro 13-inch (M5) (16GB)")).toBe("ipad-pro-13");
    expect(resolveAppleDeviceBezelId("ios", "iPad Pro 11-inch (M5)")).toBe("ipad-pro-11");
    expect(resolveAppleDeviceBezelId("ios", "iPad Air 13-inch (M4)")).toBe("ipad-air-13");
    expect(resolveAppleDeviceBezelId("ios", "iPad Air 11-inch (M4)")).toBe("ipad-air-11");
    expect(resolveAppleDeviceBezelId("ios", "iPad mini (A20 Pro)")).toBe("ipad-mini");
    expect(resolveAppleDeviceBezelId("ios", "iPad (A16)")).toBe("ipad-a16");
  });

  it("skips non-iOS, foldable Duo, and notch/home-button iPhones", () => {
    expect(resolveAppleDeviceBezelId("android", "iPhone 17 Pro")).toBeNull();
    expect(resolveAppleDeviceBezelId("ios", "iPhone Duo")).toBeNull();
    expect(resolveAppleDeviceBezelId("ios", "iPhone 16e")).toBeNull();
    expect(resolveAppleDeviceBezelId("ios", "iPhone 17e")).toBeNull();
    expect(resolveAppleDeviceBezelId("ios", "iPhone SE (3rd generation)")).toBeNull();
    expect(resolveAppleDeviceBezelId("ios", "iPhone 13")).toBeNull();
  });
});

describe("fitAppleBezelFrame & resolveBezelRotation", () => {
  it("fits portrait and landscape bezel frames accurately within the host viewport", () => {
    const bezel = resolveAppleDeviceBezel("ios", "iPhone 17 Pro");
    expect(bezel).not.toBeNull();

    const portrait = fitAppleBezelFrame(bezel!, 500, 824, 56, 0);
    expect(portrait.outerHeight).toBeCloseTo(800, 3);
    expect(portrait.outerWidth).toBeCloseTo((800 * 584) / 1200, 3);
    expect(portrait.screenWidth).toBeGreaterThan(0);
    expect(portrait.screenHeight).toBeGreaterThan(portrait.screenWidth);

    const widthLimited = fitAppleBezelFrame(bezel!, 460, 824, 56, 0);
    expect(widthLimited.outerWidth).toBeCloseTo(380, 3);
    expect(widthLimited.outerHeight).toBeCloseTo((380 * 1200) / 584, 3);

    const landscape = fitAppleBezelFrame(bezel!, 900, 500, 56, 90);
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
