import { assert, describe, it } from "@effect/vitest";
import type { ManagedPolicyLimits } from "@t3tools/contracts/managedPolicy";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ManagedPolicyFileError } from "@t3tools/shared/managedPolicyFile";
import type * as Electron from "electron";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as DesktopManagedPolicy from "../../app/DesktopManagedPolicy.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopShellEnvironment from "../../shell/DesktopShellEnvironment.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { installRelayTelemetryEnabled, wheelZoom } from "./window.ts";

describe("installRelayTelemetryEnabled (T4)", () => {
  const relayTelemetryEnabled = (
    env: NodeJS.ProcessEnv,
    policy?: Parameters<typeof DesktopManagedPolicy.layerTest>[0],
    loginShellEnv: NodeJS.ProcessEnv = {},
  ) =>
    Effect.gen(function* () {
      const listeners = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
      const ipcMain: DesktopIpc.DesktopIpcMain = {
        removeHandler: () => undefined,
        handle: () => undefined,
        removeAllListeners: (channel) => void listeners.delete(channel),
        on: (channel, listener) => void listeners.set(channel, listener),
      };
      let discoveryFinished = false;
      const ask = () => {
        const event = { returnValue: undefined as unknown };
        listeners.get(IpcChannels.GET_RELAY_TELEMETRY_ENABLED_CHANNEL)?.(event as never);
        return event.returnValue;
      };
      yield* installRelayTelemetryEnabled().pipe(
        Effect.provideService(HostProcess.Environment, env),
        Effect.provideService(DesktopShellEnvironment.DesktopShellEnvironment, {
          installIntoProcess: Effect.succeed(true),
          awaitDiscovery: Effect.succeed(true),
          awaitUserShellDiscovery: Effect.succeed(true),
          discoveryFinished: Effect.sync(() => discoveryFinished),
          updates: Stream.empty,
        }),
        Effect.provide(
          Layer.mergeAll(DesktopIpc.layerTest(ipcMain), DesktopManagedPolicy.layerTest(policy)),
        ),
      );
      const beforeDiscovery = ask();
      Object.assign(env, loginShellEnv);
      discoveryFinished = true;
      return { beforeDiscovery, afterDiscovery: ask() };
    }).pipe(Effect.scoped);

  it.effect("permanently reports relay telemetry as disabled", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* relayTelemetryEnabled({ T3CODE_TELEMETRY_ENABLED: "false" }), {
        beforeDiscovery: false,
        afterDiscovery: false,
      });
      assert.deepEqual(yield* relayTelemetryEnabled({}), {
        beforeDiscovery: false,
        afterDiscovery: false,
      });
      assert.deepEqual(
        yield* relayTelemetryEnabled({}, undefined, { T3CODE_TELEMETRY_ENABLED: "true" }),
        { beforeDiscovery: false, afterDiscovery: false },
      );
    }),
  );

  it.effect("keeps relay tracing off regardless of managed policy", () =>
    Effect.gen(function* () {
      const policy = (limits: ManagedPolicyLimits) => ({
        schemaVersion: 1 as const,
        organization: "Example Corp",
        limits,
      });
      const after = function* (...args: Parameters<typeof relayTelemetryEnabled>) {
        return (yield* relayTelemetryEnabled(...args)).afterDiscovery;
      };
      assert.isFalse(yield* after({}, policy({ telemetry: false })));
      assert.isFalse(yield* after({}, policy({ telemetry: true })));
      assert.isFalse(yield* after({}, policy({ webhookTasks: false })));
      assert.isFalse(
        yield* after({}, new ManagedPolicyFileError({ path: "/test", reason: "bad JSON" })),
      );
    }),
  );
});

describe("wheelZoom (T4)", () => {
  const unexpected = Effect.die("Unexpected window operation during wheel zoom");
  const wheelZoomLayer = (
    zooms: Array<DesktopWindow.MainWindowZoomDirection>,
    wheelZoomEnabled = true,
  ) =>
    Layer.mergeAll(
      DesktopClientSettings.layerTest(
        Option.some({
          ...DEFAULT_CLIENT_SETTINGS,
          wheelZoomEnabled,
        }),
      ),
      Layer.succeed(ElectronWindow.ElectronWindow, {
        create: () => unexpected,
        currentMainOrFirst: unexpected,
        focusedMainOrFirst: unexpected,
        setMain: () => unexpected,
        clearMain: () => unexpected,
        prepareReveal: () => unexpected,
        reveal: () => unexpected,
        sendAll: () => unexpected,
        destroyAll: unexpected,
        syncAllAppearance: () => unexpected,
        main: Effect.succeedSome({
          webContents: { id: 1 },
          isDestroyed: () => false,
        } as unknown as Electron.BrowserWindow),
      }),
      Layer.succeed(DesktopWindow.DesktopWindow, {
        createMain: unexpected,
        ensureMain: unexpected,
        revealOrCreateMain: unexpected,
        activate: unexpected,
        createMainIfBackendReady: unexpected,
        showConnectingSplash: unexpected,
        handleBackendReady: () => unexpected,
        handleBackendNotReady: unexpected,
        flushMainWindowBounds: unexpected,
        prepareCaptureReveal: unexpected,
        activateForCapture: unexpected,
        dispatchMenuAction: () => unexpected,
        dispatchSnapShotEvent: () => unexpected,
        allowThreadPopout: () => unexpected,
        revealThreadPopout: () => unexpected,
        threadPopout: () => unexpected,
        workingThreadPopout: Effect.succeedNone,
        runMainContentsCommand: () => unexpected,
        syncAppearance: unexpected,
        zoomMain: (direction) =>
          Effect.sync(() => {
            zooms.push(direction);
          }),
      }),
    );

  it.effect("zooms the app like the menu does when scroll-wheel zoom is enabled", () => {
    const zooms: Array<DesktopWindow.MainWindowZoomDirection> = [];
    return Effect.gen(function* () {
      yield* wheelZoom.handler("in", { sender: { id: 1 } });
      yield* wheelZoom.handler("out", { sender: { id: 1 } });
      assert.deepEqual(zooms, ["in", "out"]);
    }).pipe(Effect.provide(wheelZoomLayer(zooms, true)));
  });

  it.effect("ignores wheel zoom requests when scroll-wheel zoom is disabled", () => {
    const zooms: Array<DesktopWindow.MainWindowZoomDirection> = [];
    return Effect.gen(function* () {
      yield* wheelZoom.handler("in", { sender: { id: 1 } });
      yield* wheelZoom.handler("out", { sender: { id: 1 } });
      assert.deepEqual(zooms, []);
    }).pipe(Effect.provide(wheelZoomLayer(zooms, false)));
  });

  it.effect("ignores renderers other than the main window's", () => {
    const zooms: Array<DesktopWindow.MainWindowZoomDirection> = [];
    return Effect.gen(function* () {
      yield* wheelZoom.handler("in", { sender: { id: 2 } });
      assert.deepEqual(zooms, []);
    }).pipe(Effect.provide(wheelZoomLayer(zooms, true)));
  });
});
