import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("expo", () => ({
  requireOptionalNativeModule: () => null,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { currentState: "active", addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
}));

import { createLowPowerModeStore, type NativeLowPowerModeModule } from "./lowPowerMode";

describe("createLowPowerModeStore", () => {
  it("reads initial iOS low power state synchronously and reacts to native events", () => {
    let enabled = true;
    const nativeListeners = new Set<(event: { readonly enabled: boolean }) => void>();
    const appStateListeners = new Set<(state: string) => void>();

    const nativeModule: NativeLowPowerModeModule = {
      isLowPowerModeEnabled: () => enabled,
      addListener: (_event, listener) => {
        nativeListeners.add(listener);
        return { remove: () => nativeListeners.delete(listener) };
      },
    };

    const store = createLowPowerModeStore({
      platformOS: "ios",
      getNativeModule: () => nativeModule,
      appState: {
        addEventListener: (_event, listener) => {
          appStateListeners.add(listener);
          return { remove: () => appStateListeners.delete(listener) };
        },
      },
    });

    expect(store.read()).toBe(true);

    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange);

    for (const listener of nativeListeners) listener({ enabled: false });
    expect(store.read()).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Duplicate notifications do not trigger extra re-renders.
    for (const listener of nativeListeners) listener({ enabled: false });
    expect(onChange).toHaveBeenCalledTimes(1);

    // Returning to foreground re-reads the native state.
    enabled = true;
    for (const listener of appStateListeners) listener("active");
    expect(store.read()).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(2);

    unsubscribe();
  });

  it("falls back safely to false on older native binaries without the API", () => {
    const store = createLowPowerModeStore({
      platformOS: "ios",
      getNativeModule: () => ({}),
      appState: {
        addEventListener: vi.fn(() => ({ remove: vi.fn() })),
      },
    });

    expect(store.read()).toBe(false);
    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange);
    expect(store.read()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("returns false and skips native observation on Android", () => {
    const getNativeModule = vi.fn(() => ({
      isLowPowerModeEnabled: () => true,
    }));
    const addEventListener = vi.fn(() => ({ remove: vi.fn() }));
    const store = createLowPowerModeStore({
      platformOS: "android",
      getNativeModule,
      appState: { addEventListener },
    });

    expect(store.read()).toBe(false);
    const unsubscribe = store.subscribe(() => undefined);
    expect(getNativeModule).not.toHaveBeenCalled();
    expect(addEventListener).not.toHaveBeenCalled();
    unsubscribe();
  });
});
