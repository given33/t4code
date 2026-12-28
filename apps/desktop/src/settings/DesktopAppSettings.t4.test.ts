import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopAppSettings from "./DesktopAppSettings.ts";

function layerEnvironment(baseDir: string, appVersion = "0.0.17") {
  return DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "x64",
    appVersion,
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        DesktopConfig.layerTest({ T3CODE_HOME: baseDir }),
      ),
    ),
  );
}

const withSettings = <A, E, R>(
  effect: Effect.Effect<
    A,
    E,
    R | DesktopAppSettings.DesktopAppSettings | DesktopEnvironment.DesktopEnvironment
  >,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t4-desktop-settings-test-",
    });
    return yield* effect.pipe(
      Effect.provide(
        DesktopAppSettings.layer.pipe(
          Layer.provideMerge(layerEnvironment(baseDir)),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    );
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped);

describe("DesktopSettings (T4)", () => {
  it.effect("defaults autoUpdateMode to auto and persists changes round-trip", () =>
    withSettings(
      Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        assert.equal((yield* settings.load).autoUpdateMode, "auto");

        const changed = yield* settings.setAutoUpdateMode("notify");
        assert.isTrue(changed.changed);
        assert.equal(changed.settings.autoUpdateMode, "notify");
        assert.equal((yield* settings.load).autoUpdateMode, "notify");

        const manual = yield* settings.setAutoUpdateMode("manual");
        assert.isTrue(manual.changed);
        assert.equal((yield* settings.load).autoUpdateMode, "manual");
      }),
    ),
  );

  it.effect("defaults tailscaleDirectEnabled to false and persists changes round-trip", () =>
    withSettings(
      Effect.gen(function* () {
        const settings = yield* DesktopAppSettings.DesktopAppSettings;
        assert.equal((yield* settings.load).tailscaleDirectEnabled, false);

        const enabled = yield* settings.setTailscaleDirect(true);
        assert.isTrue(enabled.changed);
        assert.equal(enabled.settings.tailscaleDirectEnabled, true);
        assert.equal((yield* settings.load).tailscaleDirectEnabled, true);

        const same = yield* settings.setTailscaleDirect(true);
        assert.isFalse(same.changed);

        const disabled = yield* settings.setTailscaleDirect(false);
        assert.isTrue(disabled.changed);
        assert.equal((yield* settings.load).tailscaleDirectEnabled, false);
      }),
    ),
  );
});
