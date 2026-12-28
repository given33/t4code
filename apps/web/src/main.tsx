import "./browserPolyfills";
import { probeRelayAuthConfig } from "@t3tools/client-runtime/t4/auth";
import { isOfficialRelayOrigin } from "@t3tools/shared/t4RelayAuth";
import "./i18n/initializeI18n";
import React from "react";
import ReactDOM from "react-dom/client";

import "@fontsource-variable/inter";
import "./index.css";

import { trackKeyboardLayout } from "@t3tools/shared/keyboardLayout";
import {
  hasCloudPublicConfig,
  resolveCloudAuthMode,
  resolveCloudPublicConfig,
} from "./cloud/publicConfig";
import { isElectron } from "./env";
import { startAppServices } from "./appInit";
import { AppRoot } from "./AppRoot";
import { preloadConnectOnboardingDialog } from "./components/cloud/ConnectOnboardingDialogHost";
import { whenLocaleReady } from "./i18n/runtime";
import { chunkLoadState } from "./lib/chunkReloadGuard";
import { writeCachedWebRelayAuthMode } from "./t4/auth/webAuthStorage";

const stopTrackingKeyboardLayout = trackKeyboardLayout();
import.meta.hot?.dispose(stopTrackingKeyboardLayout);

const router = startAppServices();

const cloudConfig = resolveCloudPublicConfig();
const cloudAuthMode = resolveCloudAuthMode();
const clerkPublishableKey = cloudConfig.clerkPublishableKey ?? undefined;
const relayUrl = cloudConfig.relayUrl ?? undefined;

const app = <AppRoot router={router} />;

// When a self-hosted relay migrated from Clerk to Google OAuth, probe its discovery endpoint
// with a short timeout so stale saved Clerk keys automatically switch to Google OAuth on startup.
const resolvedAuthShellPromise = (async () => {
  if (!relayUrl || !hasCloudPublicConfig(cloudConfig)) {
    return { t4Shell: null, clerkShell: null };
  }
  let effectiveMode = cloudAuthMode;
  if (effectiveMode !== "relay-google" && !isOfficialRelayOrigin(relayUrl)) {
    const probed = await probeRelayAuthConfig(relayUrl, { timeoutMs: 1_500 });
    if (probed.ok && probed.mode === "relay-google") {
      writeCachedWebRelayAuthMode(relayUrl, "relay-google");
      effectiveMode = "relay-google";
    }
  }
  if (effectiveMode === "relay-google") {
    const mod = await import("./t4/auth/T4RelayManagedAuthShell");
    return { t4Shell: mod.default, clerkShell: null };
  }
  if (clerkPublishableKey) {
    const mod = isElectron
      ? await import("./components/clerk/ElectronManagedAuthShell")
      : await import("./components/clerk/BrowserManagedAuthShell");
    return { t4Shell: null, clerkShell: mod.default };
  }
  return { t4Shell: null, clerkShell: null };
})();

const initialRouteLoad = router.load();
if (isElectron) {
  // Preload the /_chat route chunk while Electron's root auth check waits on the local server.
  const chatRoute = router.routesById["/_chat"];
  const { matchedRoutes } = router.getMatchedRoutes(router.state.location.pathname);
  if (matchedRoutes.includes(chatRoute)) {
    void router.loadRouteChunk(chatRoute)?.catch(() => undefined);
  }
}

export const startup = Promise.all([
  resolvedAuthShellPromise,
  hasCloudPublicConfig(cloudConfig)
    ? preloadConnectOnboardingDialog().catch(() => undefined)
    : null,
  // Chained so settings have usually hydrated; English resolves without a chunk load.
  initialRouteLoad.then(whenLocaleReady),
])
  .then(([{ t4Shell: T4RelayAuthShell, clerkShell: ManagedAuthShell }]) => {
    // Route chunk failures resolve router.load() and surface later through the error boundary.
    if (chunkLoadState.reloadScheduled) return;
    ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
      <React.StrictMode>
        {T4RelayAuthShell && relayUrl ? (
          <T4RelayAuthShell relayUrl={relayUrl}>{app}</T4RelayAuthShell>
        ) : ManagedAuthShell && clerkPublishableKey ? (
          <ManagedAuthShell publishableKey={clerkPublishableKey}>{app}</ManagedAuthShell>
        ) : (
          app
        )}
      </React.StrictMode>,
    );
  })
  .catch((error: unknown) => {
    if (chunkLoadState.reloadScheduled) return;
    throw error;
  });
