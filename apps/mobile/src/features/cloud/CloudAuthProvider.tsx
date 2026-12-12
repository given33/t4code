import { ClerkProvider, getClerkInstance } from "@clerk/expo";
import { resourceCache } from "@clerk/expo/resource-cache";
import { tokenCache } from "@clerk/expo/token-cache";
import type { InternalClerkProvider as InternalClerkProviderComponent } from "@clerk/react/internal";
import { type RecoverableClerkInstance } from "@t3tools/client-runtime/relay";
import {
  probeRelayAuthConfig,
  T4_RELAY_SYNTHETIC_PUBLISHABLE_KEY,
} from "@t3tools/client-runtime/t4/auth";
import { isOfficialRelayOrigin } from "@t3tools/shared/t4RelayAuth";
import type { ComponentProps, ReactNode } from "react";

import { writeMobileCachedRelayAuthMode } from "../../t4/auth/mobileRelayOverride";
import { getOrCreateMobileRelayAuthRuntime } from "../../t4/auth/mobileRelayRuntime";
import { attachMobileClerkLoadRecovery } from "./clerkLoadRecovery";
import { cloudAccountService, deactivateCloudRelayAccount } from "./cloudAccountService";
import { resolveCloudPublicConfig, resolveMobileCloudAuthMode } from "./publicConfig";

// Load via CJS `require` so Metro resolves `@clerk/react/internal` through the `"require"`
// export condition (`dist/internal.cjs`), sharing the exact same ClerkInstanceContext as
// `@clerk/expo`'s `require("@clerk/react")` (`dist/index.cjs`).
const { InternalClerkProvider } = require("@clerk/react/internal") as {
  readonly InternalClerkProvider: typeof InternalClerkProviderComponent;
};

type ClerkProp = NonNullable<ComponentProps<typeof InternalClerkProviderComponent>["Clerk"]>;

const cloudConfig = resolveCloudPublicConfig();
const authMode = resolveMobileCloudAuthMode();
const t4RelayRuntime =
  cloudConfig.relay.url && authMode === "relay-google"
    ? getOrCreateMobileRelayAuthRuntime(cloudConfig.relay.url)
    : null;
// Build-time constant: null when this build has no Clerk cloud config or uses Relay Google OAuth.
const publishableKey =
  !t4RelayRuntime && cloudConfig.relay.url ? cloudConfig.clerk.publishableKey : null;

if (t4RelayRuntime) {
  cloudAccountService.attach(
    t4RelayRuntime.relayClerk as unknown as Parameters<typeof cloudAccountService.attach>[0],
  );
  attachMobileClerkLoadRecovery(t4RelayRuntime.relayClerk);
  void t4RelayRuntime.relayClerk.load().catch(() => undefined);
} else if (publishableKey) {
  // The same native singleton ClerkProvider renders with, so the service
  // observes it for the app's lifetime without a React subscription. Clerk
  // reads the resource cache only when this creates the singleton; without
  // it, a launch load that fails offline is never retried.
  const clerk = getClerkInstance({ publishableKey, __experimental_resourceCache: resourceCache });
  cloudAccountService.attach(clerk);
  attachMobileClerkLoadRecovery(clerk as unknown as RecoverableClerkInstance);
  if (
    cloudConfig.relay.url &&
    !isOfficialRelayOrigin(cloudConfig.relay.url) &&
    typeof globalThis !== "undefined" &&
    "__DEV__" in globalThis
  ) {
    const relayUrlToProbe = cloudConfig.relay.url;
    void probeRelayAuthConfig(relayUrlToProbe, { timeoutMs: 3_000 })
      .then((res) => {
        if (res.ok && res.mode === "relay-google") {
          return writeMobileCachedRelayAuthMode(relayUrlToProbe, "relay-google");
        }
      })
      .catch(() => undefined);
  }
} else {
  // Without cloud config no account can ever activate, so drop anything a
  // previous build with cloud enabled left registered.
  deactivateCloudRelayAccount();
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  if (t4RelayRuntime) {
    return (
      <InternalClerkProvider
        publishableKey={T4_RELAY_SYNTHETIC_PUBLISHABLE_KEY}
        Clerk={t4RelayRuntime.relayClerk as unknown as ClerkProp}
        standardBrowser={false}
        experimental={{ runtimeEnvironment: "headless" }}
      >
        {props.children}
      </InternalClerkProvider>
    );
  }

  if (!publishableKey) {
    return props.children;
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      tokenCache={tokenCache}
      __experimental_resourceCache={resourceCache}
      experimental={{ rethrowOfflineNetworkErrors: true }}
    >
      {props.children}
    </ClerkProvider>
  );
}
