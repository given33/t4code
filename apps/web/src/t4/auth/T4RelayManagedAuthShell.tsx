import { InternalClerkProvider } from "@clerk/react/internal";
import {
  createClerkLoadRecovery,
  setManagedRelayAuthLoadState,
} from "@t3tools/client-runtime/relay";
import {
  createRelayClerk,
  T4_RELAY_SYNTHETIC_PUBLISHABLE_KEY,
  T4RelayAuthClient,
  type RelayClerkInstance,
} from "@t3tools/client-runtime/t4/auth";
import type { T4RelayAuthUser } from "@t3tools/shared/t4RelayAuth";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { ManagedRelayAuthProvider } from "../../cloud/managedAuth";
import { registerClerkLoadRetryHandler } from "../../components/clerk/clerkLoadFailure";
import { isElectron } from "../../env";
import { I18nProvider } from "../../i18n/I18nProvider";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { T4RelayAccountModal, type T4AccountModalTab } from "./T4RelayAccountModal";
import {
  consumePendingBrowserCallback,
  createBrowserAuthBroadcast,
  createBrowserRelayAuthStorage,
  createDesktopRendererRelayAuthStorage,
  startBrowserGoogleSignIn,
  withBrowserCrossTabLock,
} from "./webAuthStorage";

type ClerkProp = NonNullable<ComponentProps<typeof InternalClerkProvider>["Clerk"]>;

function normalizeAccountModalTab(props: unknown): T4AccountModalTab {
  if (typeof props === "object" && props !== null && "__experimental_startPath" in props) {
    const startPath = String(
      (props as { __experimental_startPath?: unknown }).__experimental_startPath ?? "",
    );
    if (startPath.includes("mobile-clients")) return "mobile-clients";
    if (startPath.includes("sessions")) return "sessions";
  }
  return "t3-connect";
}

export function T4UserButtonBadge(props: {
  readonly user: T4RelayAuthUser | null;
  readonly onClick: () => void;
}) {
  const label = props.user?.name || props.user?.email || "T4";
  const subtitle = props.user?.email && props.user.email !== label ? props.user.email : undefined;
  const initials = label.slice(0, 2).toUpperCase();
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-label={label}
      data-testid="t4-sidebar-account-button"
      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1.5 text-left text-sidebar-foreground transition-colors hover:bg-sidebar-row-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <span className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border/70 bg-primary/15 text-3xs font-semibold text-primary">
        {props.user?.picture ? (
          <img src={props.user.picture} alt={label} className="size-full object-cover" />
        ) : (
          initials
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs leading-4 font-medium text-sidebar-foreground">
          {label}
        </span>
        {subtitle ? (
          <span className="block truncate text-2xs leading-3.5 text-sidebar-muted-foreground">
            {subtitle}
          </span>
        ) : null}
      </span>
    </button>
  );
}

interface T4ShellRuntime {
  readonly relayUrl: string;
  readonly authClient: T4RelayAuthClient;
  readonly relayClerk: RelayClerkInstance;
  readonly disposeBroadcast: () => void;
}

let cachedRuntime: T4ShellRuntime | null = null;
let openProfileCallback: ((tab: T4AccountModalTab) => void) | null = null;
const mountedUserButtonNodes = new Set<HTMLElement>();
let portalNodesSnapshot: ReadonlyArray<HTMLElement> = [];
const portalNodeListeners = new Set<() => void>();

function notifyPortalNodesChanged() {
  portalNodesSnapshot = Array.from(mountedUserButtonNodes);
  for (const listener of portalNodeListeners) {
    listener();
  }
}

function subscribePortalNodes(listener: () => void): () => void {
  portalNodeListeners.add(listener);
  return () => {
    portalNodeListeners.delete(listener);
  };
}

function getPortalNodesSnapshot(): ReadonlyArray<HTMLElement> {
  return portalNodesSnapshot;
}

function getOrCreateRuntime(relayUrl: string): T4ShellRuntime {
  if (cachedRuntime?.relayUrl === relayUrl) {
    return cachedRuntime;
  }
  cachedRuntime?.disposeBroadcast();
  cachedRuntime?.relayClerk.dispose();

  const useDesktopHost = isElectron && typeof window.desktopBridge?.t4AuthGetSession === "function";
  let authClient!: T4RelayAuthClient;
  const broadcast = useDesktopHost
    ? { notify: () => undefined, dispose: () => undefined }
    : createBrowserAuthBroadcast(relayUrl, () => {
        void authClient.syncFromStorage();
      });

  authClient = new T4RelayAuthClient({
    relayUrl,
    clientId: useDesktopHost ? "t4-desktop" : "t4-web",
    storage: useDesktopHost
      ? createDesktopRendererRelayAuthStorage()
      : createBrowserRelayAuthStorage(),
    ...(useDesktopHost
      ? {
          refreshViaHost: async () => {
            const refreshed = await window.desktopBridge?.t4AuthRefreshSession?.(relayUrl);
            if (!refreshed) return null;
            return {
              relayOrigin: refreshed.relayOrigin,
              refreshToken: "__desktop_main_managed__",
              accessToken: refreshed.accessToken,
              accessTokenExpiresAtMs: refreshed.accessTokenExpiresAtMs,
              sessionId: refreshed.sessionId,
              user: refreshed.user,
            };
          },
          signOutViaHost: async () => {
            await window.desktopBridge?.t4AuthSignOut?.(relayUrl);
          },
        }
      : {
          withCrossTabLock: withBrowserCrossTabLock,
          onSessionMutated: (event) => broadcast.notify(event),
        }),
  });

  const relayClerk = createRelayClerk({
    authClient,
    onOpenSignIn: () => {
      if (useDesktopHost && window.desktopBridge?.t4AuthStartSignIn) {
        void window.desktopBridge
          .t4AuthStartSignIn(relayUrl)
          .then((session) =>
            authClient.applySession({
              relayOrigin: session.relayOrigin,
              refreshToken: "__desktop_main_managed__",
              accessToken: session.accessToken,
              accessTokenExpiresAtMs: session.accessTokenExpiresAtMs,
              sessionId: session.sessionId,
              user: session.user,
            }),
          )
          .catch((error) => {
            console.error("[T4 Auth] Desktop Google sign-in failed:", error);
          });
      } else {
        void startBrowserGoogleSignIn(authClient);
      }
    },
    onOpenUserProfile: (props) => {
      openProfileCallback?.(normalizeAccountModalTab(props));
    },
    onMountUserButton: (node) => {
      mountedUserButtonNodes.add(node);
      notifyPortalNodesChanged();
    },
    onUnmountUserButton: (node) => {
      mountedUserButtonNodes.delete(node);
      notifyPortalNodesChanged();
    },
  });

  if (!useDesktopHost) {
    void consumePendingBrowserCallback(authClient).catch((error) => {
      console.error("[T4 Auth] Failed to complete Google OAuth callback:", error);
    });
  }

  cachedRuntime = {
    relayUrl,
    authClient,
    relayClerk,
    disposeBroadcast: broadcast.dispose,
  };
  return cachedRuntime;
}

export default function T4RelayManagedAuthShell(props: {
  readonly relayUrl: string;
  readonly children: ReactNode;
}) {
  const runtime = getOrCreateRuntime(props.relayUrl);
  const snapshot = useSyncExternalStore(
    (listener) => runtime.authClient.subscribe(listener),
    () => runtime.authClient.getSnapshot(),
  );
  const portalNodes = useSyncExternalStore(subscribePortalNodes, getPortalNodesSnapshot);
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [accountModalTab, setAccountModalTab] = useState<T4AccountModalTab>("t3-connect");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the global openUserProfile callback for RelayClerk
  useEffect(() => {
    openProfileCallback = (tab) => {
      setAccountModalTab(tab);
      setAccountModalOpen(true);
    };
    return () => {
      openProfileCallback = null;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches startup failure recovery & retry handler for the RelayClerk instance
  useEffect(() => {
    const recovery = createClerkLoadRecovery({
      clerk: runtime.relayClerk,
      isOnline: () => (typeof navigator === "undefined" ? true : navigator.onLine),
      onStateChange: (state) => setManagedRelayAuthLoadState(appAtomRegistry, state),
    });
    const unregisterRetry = registerClerkLoadRetryHandler(() => {
      void recovery.retryNow();
    });
    const onOnline = () => {
      void recovery.wake("online");
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void recovery.wake("foreground");
      }
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      unregisterRetry();
      recovery.dispose();
    };
  }, [runtime]);

  return (
    <InternalClerkProvider
      publishableKey={T4_RELAY_SYNTHETIC_PUBLISHABLE_KEY}
      Clerk={runtime.relayClerk as unknown as ClerkProp}
      standardBrowser={false}
      experimental={{ runtimeEnvironment: "headless" }}
    >
      <ManagedRelayAuthProvider>{props.children}</ManagedRelayAuthProvider>
      <I18nProvider>
        <AppAtomRegistryProvider>
          <T4RelayAccountModal
            open={accountModalOpen}
            onOpenChange={setAccountModalOpen}
            initialTab={accountModalTab}
            authClient={runtime.authClient}
            user={snapshot.user}
            onSignOut={() => runtime.relayClerk.signOut()}
          />
          {portalNodes.map((node, index) =>
            createPortal(
              <T4UserButtonBadge
                user={snapshot.user}
                onClick={() => {
                  setAccountModalTab("t3-connect");
                  setAccountModalOpen(true);
                }}
              />,
              node,
              `t4-user-btn-${index}`,
            ),
          )}
        </AppAtomRegistryProvider>
      </I18nProvider>
    </InternalClerkProvider>
  );
}
