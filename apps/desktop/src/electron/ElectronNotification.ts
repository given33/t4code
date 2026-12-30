import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as Electron from "electron";

export interface DesktopNotificationOptions {
  readonly title: string;
  readonly body: string;
  readonly onClick?: () => void;
}

export class ElectronNotification extends Context.Service<
  ElectronNotification,
  {
    readonly show: (options: DesktopNotificationOptions) => Effect.Effect<boolean>;
    readonly isSupported: Effect.Effect<boolean>;
    readonly create: (
      options: Electron.NotificationConstructorOptions,
    ) => Effect.Effect<Electron.Notification>;
    /** Windows only. Also delivers the click that started the app. */
    readonly onActivation: (
      listener: (details: Electron.ActivationArguments) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/electron/ElectronNotification") {}

/** @public */
export const make = ElectronNotification.of({
  show: Effect.fn("ElectronNotification.show")(function (options) {
    return Effect.sync(() => {
      if (!Electron.Notification.isSupported()) return false;
      const notification = new Electron.Notification({
        title: options.title,
        body: options.body,
      });
      if (options.onClick) {
        notification.on("click", options.onClick);
      }
      notification.show();
      return true;
    });
  }),
  isSupported: Effect.sync(() => Electron.Notification.isSupported()),
  create: Effect.fn("ElectronNotification.create")(function (options) {
    return Effect.sync(() => new Electron.Notification(options));
  }),
  onActivation: Effect.fn("ElectronNotification.onActivation")(function (listener) {
    return Effect.acquireRelease(
      Effect.sync(() => Electron.Notification.handleActivation(listener)),
      () => Effect.sync(() => Electron.Notification.handleActivation(() => undefined)),
    );
  }),
});

export const layer = Layer.succeed(ElectronNotification, make);
