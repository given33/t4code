import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronUpdater from "../electron/ElectronUpdater.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { flushCallbacks, makeHarness } from "./updatesTestHarness.ts";

describe("DesktopUpdates automatic updates (T4)", () => {
  it.effect("clears a stale same-track release floor on a plain manual update check", () => {
    const harness = makeHarness({
      appVersion: "0.1.12-t4.9",
      beforeSetUpdateChannel: Effect.void,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        yield* updates.setChannel("latest", { minimumVersion: "0.1.13" });

        harness.emit("update-available", { version: "0.1.12-t4.12" });
        yield* flushCallbacks;
        assert.isNull((yield* updates.getState).availableVersion);

        yield* updates.check("manual");
        harness.emit("update-available", { version: "0.1.12-t4.12" });
        yield* flushCallbacks;
        assert.equal((yield* updates.getState).availableVersion, "0.1.12-t4.12");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("defaults desktop settings to automatic updates", () =>
    Effect.sync(() => {
      assert.equal(DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS.autoUpdateMode, "auto");
    }),
  );

  it.effect("automatically downloads an available update in auto mode", () => {
    const harness = makeHarness({ autoUpdateMode: "auto" });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* flushCallbacks;

        assert.equal(harness.downloadCount(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("notifies when unfocused and installs immediately on screen lock in auto mode", () => {
    const harness = makeHarness({ autoUpdateMode: "auto", hasFocusedWindow: false });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* flushCallbacks;

        const downloaded = yield* updates.getState;
        assert.equal(downloaded.status, "downloaded");
        assert.equal(downloaded.autoUpdateMode, "auto");
        assert.isString(downloaded.autoInstallAt);
        assert.equal(harness.notifications.length, 1);
        assert.include(harness.notifications[0]?.title ?? "", "1.2.4");

        harness.emitPowerEvent("lock-screen");
        yield* flushCallbacks;
        yield* flushCallbacks;
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("installs silently once system idle time reaches 10 minutes in auto mode", () => {
    const harness = makeHarness({ autoUpdateMode: "auto", initialIdleTimeSeconds: 0 });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* flushCallbacks;

        yield* TestClock.adjust("5 minutes");
        assert.equal(harness.quitAndInstalls(), 0);

        harness.setIdleTimeSeconds(DesktopUpdates.AUTO_INSTALL_IDLE_THRESHOLD_SECONDS);
        yield* TestClock.adjust("1 minute");
        yield* flushCallbacks;
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("force-installs after the 2-hour deadline even when the user remains active", () => {
    const harness = makeHarness({ autoUpdateMode: "auto", initialIdleTimeSeconds: 0 });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* flushCallbacks;

        yield* TestClock.adjust("119 minutes");
        assert.equal(harness.quitAndInstalls(), 0);

        yield* TestClock.adjust("1 minute");
        yield* flushCallbacks;
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("defers every auto-install trigger while local agent work is running", () => {
    const harness = makeHarness({
      autoUpdateMode: "auto",
      initialIdleTimeSeconds: DesktopUpdates.AUTO_INSTALL_IDLE_THRESHOLD_SECONDS,
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        const desktopState = yield* DesktopState.DesktopState;
        yield* Ref.set(desktopState.localWorkingCount, 1);
        yield* updates.configure;

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* flushCallbacks;

        yield* TestClock.adjust("1 minute");
        assert.equal(harness.quitAndInstalls(), 0);

        harness.emitPowerEvent("lock-screen");
        yield* flushCallbacks;
        yield* flushCallbacks;
        assert.equal(harness.quitAndInstalls(), 0);

        harness.setIdleTimeSeconds(0);
        yield* TestClock.adjust("150 minutes");
        assert.equal(harness.quitAndInstalls(), 0);

        yield* Ref.set(desktopState.localWorkingCount, 0);
        yield* TestClock.adjust("1 minute");
        yield* flushCallbacks;
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("auto-downloads in notify mode without ever auto-installing", () => {
    const harness = makeHarness({ autoUpdateMode: "notify", initialIdleTimeSeconds: 999 });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 1);

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* flushCallbacks;

        assert.isNull((yield* updates.getState).autoInstallAt);
        harness.emitPowerEvent("lock-screen");
        yield* TestClock.adjust("3 hours");
        yield* flushCallbacks;
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("never auto-downloads or auto-installs a version that failed to apply", () => {
    const harness = makeHarness({
      autoUpdateMode: "auto",
      appVersion: "1.2.3",
      installRecord: JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" }),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* flushCallbacks;
        assert.equal(harness.downloadCount(), 0);

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        yield* TestClock.adjust("3 hours");
        assert.equal(harness.quitAndInstalls(), 0);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("switches modes dynamically and disarms or arms auto-install immediately", () => {
    const harness = makeHarness({ autoUpdateMode: "auto" });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;
        assert.isString((yield* updates.getState).autoInstallAt);

        const notifyState = yield* updates.setAutoUpdateMode("notify");
        assert.equal(notifyState.autoUpdateMode, "notify");
        assert.isNull(notifyState.autoInstallAt);

        harness.emitPowerEvent("lock-screen");
        yield* TestClock.adjust("3 hours");
        assert.equal(harness.quitAndInstalls(), 0);

        const autoAgain = yield* updates.setAutoUpdateMode("auto");
        assert.equal(autoAgain.autoUpdateMode, "auto");
        assert.isString(autoAgain.autoInstallAt);

        harness.emitPowerEvent("lock-screen");
        yield* flushCallbacks;
        yield* flushCallbacks;
        assert.equal(harness.quitAndInstalls(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("checks for updates shortly after waking from sleep", () => {
    const harness = makeHarness({ autoUpdateMode: "manual" });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emitPowerEvent("resume");
        yield* flushCallbacks;
        assert.equal(harness.checkCount(), 0);

        yield* TestClock.adjust("10 seconds");
        yield* flushCallbacks;
        assert.equal(harness.checkCount(), 1);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });

  it.effect("enters downloading state immediately while refreshing the feed before download", () =>
    Effect.gen(function* () {
      const checkStarted = yield* Deferred.make<void>();
      const releaseCheck = yield* Deferred.make<void>();
      let checks = 0;
      const harness = makeHarness({
        autoUpdateMode: "manual",
        checkForUpdates: Effect.suspend(() => {
          checks += 1;
          if (checks === 1) {
            harness.emit("update-available", { version: "1.2.4" });
            return Effect.void;
          }
          return Deferred.succeed(checkStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releaseCheck)),
            Effect.andThen(
              Effect.sync(() => {
                harness.emit("update-available", { version: "1.2.5" });
              }),
            ),
          );
        }),
        downloadUpdate: Effect.sync(() => {
          harness.emit("update-downloaded", { version: "1.2.5" });
        }),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          yield* updates.check("manual");
          yield* flushCallbacks;
          assert.equal((yield* updates.getState).status, "available");

          const downloadFiber = yield* updates.download.pipe(Effect.forkScoped);
          yield* Deferred.await(checkStarted);

          const pendingState = yield* updates.getState;
          assert.equal(pendingState.status, "downloading");
          assert.isNull(pendingState.downloadPercent);
          assert.equal(pendingState.availableVersion, "1.2.4");

          yield* Deferred.succeed(releaseCheck, undefined);
          const result = yield* Fiber.join(downloadFiber);
          yield* flushCallbacks;
          assert.isTrue(result.completed);
          assert.equal((yield* updates.getState).downloadedVersion, "1.2.5");
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("broadcasts fine-grained download progress with speed and byte totals", () =>
    Effect.gen(function* () {
      const downloadStarted = yield* Deferred.make<void>();
      const releaseDownload = yield* Deferred.make<void>();
      const harness = makeHarness({
        autoUpdateMode: "manual",
        downloadUpdate: Deferred.succeed(downloadStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseDownload)),
        ),
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;
          harness.emit("update-available", { version: "1.2.4" });
          yield* flushCallbacks;

          const downloadFiber = yield* updates.download.pipe(Effect.forkScoped);
          yield* Deferred.await(downloadStarted);

          harness.emit("download-progress", {
            percent: 12.2,
            bytesPerSecond: 4_200_000,
            transferred: 12_200_000,
            total: 100_000_000,
          });
          yield* flushCallbacks;
          const first = yield* updates.getState;
          assert.equal(first.status, "downloading");
          assert.equal(first.downloadPercent, 12.2);
          assert.equal(first.downloadBytesPerSecond, 4_200_000);
          assert.equal(first.downloadTransferredBytes, 12_200_000);
          assert.equal(first.downloadTotalBytes, 100_000_000);

          const countAfterFirst = harness.sentStates.length;
          harness.emit("download-progress", {
            percent: 12.6,
            bytesPerSecond: 3_900_000,
            transferred: 12_600_000,
            total: 100_000_000,
          });
          yield* flushCallbacks;
          assert.equal(harness.sentStates.length, countAfterFirst);

          harness.emit("download-progress", {
            percent: 13.1,
            bytesPerSecond: 5_100_000,
            transferred: 13_100_000,
            total: 100_000_000,
          });
          yield* flushCallbacks;
          const second = yield* updates.getState;
          assert.equal(second.downloadPercent, 13.1);
          assert.equal(second.downloadBytesPerSecond, 5_100_000);

          yield* TestClock.adjust("500 millis");
          harness.emit("download-progress", {
            percent: 13.4,
            bytesPerSecond: 2_800_000,
            transferred: 13_400_000,
            total: 100_000_000,
          });
          yield* flushCallbacks;
          const third = yield* updates.getState;
          assert.equal(third.downloadBytesPerSecond, 2_800_000);
          assert.equal(third.downloadTransferredBytes, 13_400_000);

          yield* Deferred.succeed(releaseDownload, undefined);
          yield* Fiber.join(downloadFiber);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    }),
  );

  it.effect("broadcasts installing state while restarting and clears it if install fails", () => {
    let sawInstallingDuringStop = false;
    const harness = makeHarness({
      autoUpdateMode: "manual",
      stopBackend: Effect.sync(() => {
        sawInstallingDuringStop = harness.sentStates.at(-1)?.installing === true;
      }),
      quitAndInstall: Effect.fail(
        new ElectronUpdater.ElectronUpdaterQuitAndInstallError({
          channel: "latest",
          isSilent: true,
          isForceRunAfter: true,
          cause: new Error("OSStatus error -60006"),
        }),
      ),
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;
        harness.emit("update-downloaded", { version: "1.2.4" });
        yield* flushCallbacks;

        const result = yield* updates.install;
        assert.isTrue(result.accepted);
        assert.isFalse(result.completed);
        assert.isTrue(sawInstallingDuringStop);
        const state = yield* updates.getState;
        assert.isUndefined(state.installing);
        assert.equal(state.errorContext, "install");
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});
