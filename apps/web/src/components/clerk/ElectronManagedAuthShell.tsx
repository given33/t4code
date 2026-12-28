import { passkeys } from "@clerk/electron/passkeys";
import { clerkUIScriptUrl, InternalClerkProvider, type Ui } from "@clerk/react/internal";
import {
  createClerkLoadRecovery,
  setManagedRelayAuthLoadState,
} from "@t3tools/client-runtime/relay";
import { useEffect, type ComponentProps, type ReactNode } from "react";

import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { clerkAppearance } from "./clerkAppearance";
import { registerClerkLoadRetryHandler } from "./clerkLoadFailure";
import { preloadClerkScript } from "./preloadClerkScript";
import {
  createElectronClerkOAuthTransport,
  createElectronClerkRouterHandlers,
  defaultElectronClerkRedirectProtocols,
  ELECTRON_CLERK_SDK_METADATA,
  getOrCreateElectronClerkInstance,
  getOrCreateRetryableClerkUILoader,
} from "./t4/electronClerkRuntime";

/** Load only lazily inside desktop; clerk-js is statically bundled and would otherwise enter every
 * client's startup graph. */
export default function ElectronManagedAuthShell({
  publishableKey,
  children,
}: {
  readonly publishableKey: string;
  readonly children: ReactNode;
}) {
  const clerk = getOrCreateElectronClerkInstance(publishableKey, passkeys);
  const uiLoader = getOrCreateRetryableClerkUILoader(publishableKey);
  const oauthTransport = createElectronClerkOAuthTransport();
  const routerHandlers = createElectronClerkRouterHandlers();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to Electron Clerk status and browser network/visibility events to recover in-place from offline startup failures
  useEffect(() => {
    const releaseUiLoader = uiLoader.acquire();
    const isNavigatorOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;
    const recovery = createClerkLoadRecovery({
      clerk,
      isOnline: isNavigatorOnline,
      onStateChange: (state) => {
        setManagedRelayAuthLoadState(appAtomRegistry, state);
      },
    });

    const unregisterManualRetry = registerClerkLoadRetryHandler(() => {
      uiLoader.retryNow();
      void recovery.retryNow();
    });

    const handleOnline = () => {
      uiLoader.retryNow();
      void recovery.wake("online");
    };
    const handleFocus = () => {
      if (!isNavigatorOnline()) return;
      uiLoader.retryNow();
      void recovery.wake("foreground");
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" && isNavigatorOnline()) {
        uiLoader.retryNow();
        void recovery.wake("foreground");
      }
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      unregisterManualRetry();
      recovery.dispose();
      releaseUiLoader();
    };
  }, [clerk, uiLoader]);

  const clerkProp = clerk as unknown as NonNullable<
    ComponentProps<typeof InternalClerkProvider>["Clerk"]
  >;
  const uiProp = { ClerkUI: uiLoader.promise } as unknown as Ui;
  const allowedRedirectProtocols = defaultElectronClerkRedirectProtocols();
  preloadClerkScript(clerkUIScriptUrl({ publishableKey }));

  return (
    <InternalClerkProvider
      appearance={clerkAppearance}
      publishableKey={publishableKey}
      sdkMetadata={ELECTRON_CLERK_SDK_METADATA}
      Clerk={clerkProp}
      standardBrowser={false}
      // Headless load starts clerk.load() without blocking on the CDN UI script and registers
      // replayWhenLoadIsFinished; rethrowOfflineNetworkErrors prevents offline cold starts from
      // resolving as a placeholder "ready" client with no client.id.
      experimental={
        {
          runtimeEnvironment: "headless",
          rethrowOfflineNetworkErrors: true,
        } as Record<string, unknown>
      }
      ui={uiProp}
      {...(allowedRedirectProtocols ? { allowedRedirectProtocols } : {})}
      {...(oauthTransport ? { __internal_oauthTransport: oauthTransport } : {})}
      {...routerHandlers}
    >
      <ManagedRelayAuthProvider>{children}</ManagedRelayAuthProvider>
    </InternalClerkProvider>
  );
}
