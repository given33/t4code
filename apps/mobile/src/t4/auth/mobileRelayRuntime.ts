import {
  createRelayClerk,
  T4RelayAuthClient,
  type RelayClerkInstance,
} from "@t3tools/client-runtime/t4/auth";

import {
  createMobileRelayAuthStorage,
  startMobileGoogleSignInFlow,
} from "./mobileAuthStorage";

export interface MobileRelayAuthRuntime {
  readonly relayUrl: string;
  readonly authClient: T4RelayAuthClient;
  readonly relayClerk: RelayClerkInstance;
}

let cachedMobileRuntime: MobileRelayAuthRuntime | null = null;

export function getOrCreateMobileRelayAuthRuntime(relayUrl: string): MobileRelayAuthRuntime {
  if (cachedMobileRuntime?.relayUrl === relayUrl) {
    return cachedMobileRuntime;
  }
  cachedMobileRuntime?.relayClerk.dispose();

  const authClient = new T4RelayAuthClient({
    relayUrl,
    clientId: "t4-mobile",
    storage: createMobileRelayAuthStorage(),
  });
  const relayClerk = createRelayClerk({
    authClient,
    onOpenSignIn: () => {
      void startMobileGoogleSignInFlow(authClient).catch((error) => {
        console.error("[T4 Mobile Auth] Google sign-in failed:", error);
      });
    },
  });

  cachedMobileRuntime = {
    relayUrl,
    authClient,
    relayClerk,
  };
  return cachedMobileRuntime;
}

export function getActiveMobileRelayAuthRuntime(): MobileRelayAuthRuntime | null {
  return cachedMobileRuntime;
}
