import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Electron from "electron";
import type { DesktopTrayState } from "@t3tools/contracts/ipc";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { onLocaleChange } from "../i18n/messages.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import {
  buildT4TrayMenuTemplate,
  createT4MacTrayTemplateImage,
  DEFAULT_T4_TRAY_STATE,
  formatT4TrayTitle,
  isTrayAlive,
} from "../t4/desktopMacTray.ts";
import * as DesktopWindow from "./DesktopWindow.ts";
import { linuxTrayIconRegistered } from "./LinuxTrayHost.ts";

const { logWarning: logTrayWarning } = makeComponentLogger("desktop-tray");

export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (keepRunningInTray: boolean) => Effect.Effect<void>;
    readonly updateState: (state: DesktopTrayState) => Effect.Effect<void>;
    readonly dispose: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const desktopState = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);

  const trayStateRef = yield* Ref.make<DesktopTrayState>(DEFAULT_T4_TRAY_STATE);
  const configureMutex = yield* Semaphore.make(1);
  let tray: Electron.Tray | null = null;

  const dispatchAction = (action: string) => {
    void runPromise(
      desktopWindow
        .dispatchMenuAction(action, { reveal: true })
        .pipe(
          Effect.catchCause((cause) =>
            logTrayWarning("Desktop tray action failed", { action, cause }),
          ),
        ),
    );
  };

  const activateApp = () => {
    void runPromise(
      desktopWindow.activate.pipe(
        Effect.catchCause((cause) => logTrayWarning("Desktop tray activate failed", { cause })),
      ),
    );
  };

  const quitApp = () => {
    void runPromise(electronApp.quit);
  };

  const destroyTray = Effect.sync(() => {
    const previous = tray;
    tray = null;
    if (isTrayAlive(previous)) {
      previous.destroy();
    }
  });

  const cleanup = Ref.set(desktopState.closeToTray, false).pipe(Effect.andThen(destroyTray));

  yield* Effect.addFinalizer(() => cleanup);

  const applyTrayPresentation = (targetTray: Electron.Tray, state: DesktopTrayState) => {
    if (environment.platform === "darwin") {
      targetTray.setTitle(formatT4TrayTitle(state), { fontType: "monospacedDigit" });
    }
    targetTray.setContextMenu(
      Electron.Menu.buildFromTemplate(
        buildT4TrayMenuTemplate({
          state,
          displayName: environment.displayName,
          dispatchAction,
          activateApp,
          quitApp,
        }),
      ),
    );
  };

  const syncMacTray = Effect.gen(function* () {
    const state = yield* Ref.get(trayStateRef);
    if (!state.enabled) {
      yield* destroyTray;
      return;
    }

    let creating = false;
    let currentTray: Electron.Tray;
    if (isTrayAlive(tray)) {
      currentTray = tray;
    } else {
      creating = true;
      currentTray = yield* Effect.sync(() => {
        const nextTray = new Electron.Tray(createT4MacTrayTemplateImage());
        tray = nextTray;
        return nextTray;
      });
    }

    yield* Effect.sync(() => {
      if (creating) {
        currentTray.setToolTip(environment.displayName);
      }
      applyTrayPresentation(currentTray, state);
    }).pipe(
      Effect.catchCause((cause) =>
        (creating
          ? destroyTray.pipe(
              Effect.catchCause((cleanupCause) =>
                logTrayWarning("failed to destroy the unfinished tray", { cause: cleanupCause }),
              ),
            )
          : Effect.void
        ).pipe(Effect.andThen(logTrayWarning("failed to configure the menu bar tray", { cause }))),
      ),
    );
  }).pipe(
    Effect.catchCause((cause) =>
      destroyTray.pipe(
        Effect.catchCause((cleanupCause) =>
          logTrayWarning("failed to destroy the unfinished tray", { cause: cleanupCause }),
        ),
        Effect.andThen(logTrayWarning("failed to configure the menu bar tray", { cause })),
      ),
    ),
  );

  const applyCloseToTrayEnabled = Effect.gen(function* () {
    if (environment.platform === "darwin" || isTrayAlive(tray)) return;
    const iconPaths = yield* assets.iconPaths;
    // Tray icons need a real image; a missing or undecodable asset leaves the
    // feature off so window close keeps its normal quit behavior.
    const created = yield* Effect.sync(() => {
      if (environment.platform === "win32") {
        const icoPath = Option.getOrNull(iconPaths.ico);
        return icoPath === null ? null : new Electron.Tray(icoPath);
      }
      const pngPath = Option.getOrNull(iconPaths.png);
      if (pngPath === null) return null;
      const image = Electron.nativeImage.createFromPath(pngPath).resize({ width: 32, height: 32 });
      return image.isEmpty() ? null : new Electron.Tray(image);
    });
    if (created === null) {
      yield* Ref.set(desktopState.closeToTray, false);
      yield* logTrayWarning("no tray icon image is available; close to tray stays off");
      return;
    }
    tray = created;
    const state = yield* Ref.get(trayStateRef);
    yield* Effect.sync(() => {
      created.setToolTip(environment.displayName);
      applyTrayPresentation(created, state);
      created.on("click", activateApp);
    });
    yield* Ref.set(desktopState.closeToTray, true);
  }).pipe(
    Effect.catchCause((cause) =>
      Ref.set(desktopState.closeToTray, false).pipe(
        Effect.andThen(
          destroyTray.pipe(
            Effect.catchCause((cleanupCause) =>
              logTrayWarning("failed to destroy the unfinished tray", { cause: cleanupCause }),
            ),
          ),
        ),
        Effect.andThen(logTrayWarning("failed to configure the system tray", { cause })),
      ),
    ),
  );

  // Electron looks for a tray host only when it creates the icon, so an icon older than the host
  // never shows up there.
  const restoreIcon = Effect.gen(function* () {
    if (tray === null || (yield* linuxTrayIconRegistered)) return;
    yield* destroyTray;
    yield* applyCloseToTrayEnabled;
  }).pipe(
    configureMutex.withPermits(1),
    Effect.catchCause((cause) =>
      Ref.set(desktopState.closeToTray, false).pipe(
        Effect.andThen(logTrayWarning("failed to restore the tray icon", { cause })),
      ),
    ),
    Effect.withSpan("desktop.tray.restoreIcon"),
  );
  yield* Ref.set(desktopState.restoreTrayIcon, restoreIcon);

  const applyCloseToTrayDisabled = Effect.gen(function* () {
    if (environment.platform === "darwin") return;
    if (tray === null) return;
    yield* Ref.set(desktopState.closeToTray, false);
    yield* destroyTray;
    const mainWindow = yield* electronWindow.currentMainOrFirst;
    if (
      Option.isSome(mainWindow) &&
      !mainWindow.value.isDestroyed() &&
      !mainWindow.value.isVisible()
    ) {
      yield* desktopWindow.activate.pipe(
        Effect.catchCause((cause) =>
          logTrayWarning("failed to reveal the hidden desktop window", { cause }),
        ),
      );
    }
  });

  const refreshActiveTray = Effect.gen(function* () {
    if (!isTrayAlive(tray)) return;
    const currentTray = tray;
    const state = yield* Ref.get(trayStateRef);
    yield* Effect.sync(() => applyTrayPresentation(currentTray, state));
  }).pipe(
    Effect.catchCause((cause) => logTrayWarning("failed to refresh the system tray", { cause })),
  );

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      onLocaleChange(() => {
        void runPromise(configureMutex.withPermits(1)(refreshActiveTray));
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  );

  return DesktopTray.of({
    initialize: clientSettings.get.pipe(
      Effect.flatMap((stored) => {
        if (environment.platform === "darwin") {
          const enabled = Option.isSome(stored) ? stored.value.menuBarIconEnabled : true;
          return Ref.update(trayStateRef, (current) => ({ ...current, enabled })).pipe(
            Effect.andThen(syncMacTray),
          );
        }
        return Option.isSome(stored) && stored.value.keepRunningInTray
          ? applyCloseToTrayEnabled
          : Effect.void;
      }),
      // Covers the read too, so a toggle made meanwhile is applied after it, not overwritten.
      configureMutex.withPermits(1),
      Effect.catch((error) =>
        logTrayWarning("could not read client settings for the tray", {
          message: error.message,
        }),
      ),
      Effect.withSpan("desktop.tray.initialize"),
    ),
    configure: Effect.fn("desktop.tray.configure")(function* (keepRunningInTray) {
      if (environment.platform === "darwin") return;
      yield* configureMutex
        .withPermits(1)(keepRunningInTray ? applyCloseToTrayEnabled : applyCloseToTrayDisabled)
        .pipe(
          Effect.catchCause((cause) =>
            logTrayWarning("failed to update the system tray", { cause }),
          ),
        );
    }),
    updateState: Effect.fn("desktop.tray.updateState")(function* (nextState) {
      yield* Ref.set(desktopState.localWorkingCount, nextState.localWorkingCount ?? 0);
      yield* configureMutex.withPermits(1)(
        Effect.gen(function* () {
          yield* Ref.set(trayStateRef, nextState);
          if (environment.platform === "darwin") {
            yield* syncMacTray;
          } else if (isTrayAlive(tray)) {
            const currentTray = tray;
            yield* Effect.sync(() => applyTrayPresentation(currentTray, nextState)).pipe(
              Effect.catchCause((cause) =>
                logTrayWarning("failed to update the system tray menu", { cause }),
              ),
            );
          }
        }),
      );
    }),
    dispose: cleanup,
  });
});

export const layer = Layer.effect(DesktopTray, make);
