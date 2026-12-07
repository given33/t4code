import type { T4RelayAuthUser } from "@t3tools/shared/t4RelayAuth";

import type { RecoverableClerkInstance } from "../../relay/clerkLoadRecovery.ts";
import type { CloudAccountSource } from "../../relay/cloudAccountService.ts";
import type { T4RelayAuthClient, T4RelayAuthSnapshot } from "./relayAuthClient.ts";

/**
 * Syntactically valid Clerk publishable key encoding `t4relay.local$` so
 * `InternalClerkProvider` accepts our injected `RelayClerk` instance without
 * ever contacting Clerk's CDN or frontend API.
 */
export const T4_RELAY_SYNTHETIC_PUBLISHABLE_KEY = "pk_live_dDRyZWxheS5sb2NhbCQ";

export interface RelayClerkUser {
  readonly id: string;
  readonly fullName: string | null;
  readonly firstName: string | null;
  readonly lastName: string | null;
  readonly username: string | null;
  readonly imageUrl: string;
  readonly hasImage: boolean;
  readonly primaryEmailAddress: { readonly emailAddress: string } | null;
  readonly emailAddresses: ReadonlyArray<{ readonly emailAddress: string }>;
}

export interface RelayClerkSession {
  readonly id: string;
  readonly status: "active";
  readonly actor: null;
  readonly factorVerificationAge: readonly [number, number] | null;
  readonly lastActiveToken: {
    readonly getRawString: () => string;
    readonly jwt: {
      readonly claims: {
        readonly sub: string;
        readonly sid: string;
        readonly email?: string;
      };
    };
  };
  readonly getToken: (_options?: unknown) => Promise<string | null>;
}

export interface RelayClerkResources {
  readonly client: { readonly id: string } | null;
  readonly session: RelayClerkSession | null;
  readonly user: RelayClerkUser | null;
  readonly organization: null;
}

export interface RelayClerkOptions {
  readonly authClient: T4RelayAuthClient;
  readonly onOpenSignIn?: (props?: unknown) => void;
  readonly onOpenUserProfile?: (props?: unknown) => void;
  readonly onMountUserButton?: (node: HTMLElement, props?: unknown) => void;
  readonly onUnmountUserButton?: (node: HTMLElement) => void;
}

export interface RelayClerkInstance extends CloudAccountSource, RecoverableClerkInstance {
  readonly version: string;
  readonly publishableKey: string;
  readonly frontendApi: string;
  readonly instanceType: "production";
  readonly isStandardBrowser: boolean;
  loaded: boolean;
  status: "loading" | "ready" | "error";
  client: { readonly id: string } | null;
  session: RelayClerkSession | null;
  user: RelayClerkUser | null;
  organization: null;
  __internal_lastEmittedResources: RelayClerkResources | null;
  readonly isSignedIn: boolean;
  readonly telemetry: {
    readonly record: () => void;
    readonly recordMethod: () => void;
  };
  readonly load: (_options?: unknown) => Promise<void>;
  readonly signOut: (_options?: unknown) => Promise<void>;
  readonly openSignIn: (props?: unknown) => void;
  readonly closeSignIn: () => void;
  readonly openSignUp: (props?: unknown) => void;
  readonly closeSignUp: () => void;
  readonly openUserProfile: (props?: unknown) => void;
  readonly closeUserProfile: () => void;
  readonly mountUserButton: (node: HTMLElement, props?: unknown) => void;
  readonly unmountUserButton: (node: HTMLElement) => void;
  readonly __internal_updateProps: (_props?: unknown) => Promise<void>;
  readonly __internal_reloadInitialResources: () => Promise<void>;
  readonly __internal_t4AuthClient: T4RelayAuthClient;
  readonly dispose: () => void;
}

function toClerkUser(user: T4RelayAuthUser): RelayClerkUser {
  const fullName = user.name?.trim() || null;
  const parts = fullName ? fullName.split(/\s+/u) : [];
  const email = user.email?.trim() || null;
  return {
    id: user.id,
    fullName,
    firstName: parts[0] ?? null,
    lastName: parts.length > 1 ? parts.slice(1).join(" ") : null,
    username: email ? (email.split("@")[0] ?? null) : null,
    imageUrl: user.picture ?? "",
    hasImage: Boolean(user.picture),
    primaryEmailAddress: email ? { emailAddress: email } : null,
    emailAddresses: email ? [{ emailAddress: email }] : [],
  };
}

/**
 * Clerk-compatible runtime adapter backed by `T4RelayAuthClient`.
 * Passing this instance to `@clerk/react/internal`'s real `InternalClerkProvider`
 * keeps all upstream `useAuth()`, `useUser()`, `useClerk()`, `<UserButton />`,
 * `managedAuth`, and `cloudAccountService` consumers working unchanged.
 */
export function createRelayClerk(options: RelayClerkOptions): RelayClerkInstance {
  const { authClient } = options;
  const resourceListeners = new Set<(resources: RelayClerkResources) => void>();
  const statusListeners = new Set<(status: string) => void>();
  let latestRawToken: string | null = null;

  const makeSession = (sessionId: string | null, user: T4RelayAuthUser): RelayClerkSession => {
    const resolvedSessionId = sessionId ?? "t4_relay_session";
    const claims = {
      sub: user.id,
      sid: resolvedSessionId,
      ...(user.email ? { email: user.email } : {}),
    };
    return {
      id: resolvedSessionId,
      status: "active",
      actor: null,
      factorVerificationAge: null,
      get lastActiveToken() {
        return {
          getRawString: () => latestRawToken ?? "",
          jwt: { claims },
        };
      },
      getToken: async (_opts?: unknown) => {
        const token = await authClient.getAccessToken();
        latestRawToken = token;
        return token;
      },
    };
  };

  const emitResources = () => {
    const payload: RelayClerkResources = {
      client: instance.client,
      session: instance.session,
      user: instance.user,
      organization: null,
    };
    instance.__internal_lastEmittedResources = payload;
    for (const listener of resourceListeners) {
      try {
        listener(payload);
      } catch {
        // Isolate subscriber exceptions.
      }
    }
  };

  const emitStatus = (nextStatus: "loading" | "ready" | "error") => {
    instance.status = nextStatus;
    instance.loaded = nextStatus === "ready";
    for (const listener of statusListeners) {
      try {
        listener(nextStatus);
      } catch {
        // Isolate subscriber exceptions.
      }
    }
  };

  const applySnapshot = (snapshot: T4RelayAuthSnapshot) => {
    if (snapshot.status === "signed-in") {
      instance.client = snapshot.confirmedByRelay ? { id: "t4_relay_client" } : null;
      instance.user = toClerkUser(snapshot.user);
      instance.session = makeSession(snapshot.sessionId, snapshot.user);
      emitStatus("ready");
      emitResources();
      return;
    }
    if (snapshot.status === "signed-out") {
      latestRawToken = null;
      instance.client = snapshot.confirmedByRelay ? { id: "t4_relay_client" } : null;
      instance.user = null;
      instance.session = null;
      emitStatus("ready");
      emitResources();
      return;
    }
    if (snapshot.status === "error") {
      // Keep client null so `isClientFromClerkApi` stays false and saved relay environments survive offline starts.
      instance.client = null;
      instance.user = snapshot.user ? toClerkUser(snapshot.user) : null;
      instance.session = snapshot.user ? makeSession(snapshot.sessionId, snapshot.user) : null;
      emitStatus("error");
      emitResources();
      return;
    }
    emitStatus("loading");
  };

  const unsubscribeAuth = authClient.subscribe(applySnapshot);

  const instance: RelayClerkInstance = {
    version: "t4-relay-1",
    publishableKey: T4_RELAY_SYNTHETIC_PUBLISHABLE_KEY,
    frontendApi: "t4relay.local",
    instanceType: "production",
    isStandardBrowser: true,
    loaded: false,
    status: "loading",
    client: null,
    session: null,
    user: null,
    organization: null,
    __internal_lastEmittedResources: null,
    get isSignedIn() {
      return instance.user !== null && instance.session !== null;
    },
    telemetry: {
      record: () => undefined,
      recordMethod: () => undefined,
    },
    async load() {
      const snapshot = await authClient.bootstrap();
      applySnapshot(snapshot);
    },
    async __internal_reloadInitialResources() {
      const snapshot = await authClient.bootstrap();
      applySnapshot(snapshot);
    },
    async __internal_updateProps() {
      // No-op: RelayClerk ignores Clerk appearance prop updates.
    },
    addListener(
      listener,
      listenerOptions?: { readonly skipInitialEmit?: boolean },
    ) {
      resourceListeners.add(listener as (resources: RelayClerkResources) => void);
      // Emit current state immediately unless caller opted out (e.g. Clerk v6 useSyncExternalStore).
      if (!listenerOptions?.skipInitialEmit) {
        listener({
          client: instance.client,
          user: instance.user,
          ...(instance.session ? { session: instance.session } : {}),
          organization: null,
        } as RelayClerkResources);
      }
      return () => {
        resourceListeners.delete(listener as (resources: RelayClerkResources) => void);
      };
    },
    on(event, listener, opts) {
      if (event !== "status") return;
      statusListeners.add(listener);
      if (opts?.notify) {
        listener(instance.status);
      } else if (instance.status === "ready" || instance.status === "error") {
        // React's ClerkProvider subscribes in useEffect without `{ notify: true }`;
        // if bootstrap finished from local cache before commit, notify on a microtask.
        queueMicrotask(() => {
          if (statusListeners.has(listener)) {
            listener(instance.status);
          }
        });
      }
    },
    off(event, listener) {
      if (event !== "status") return;
      statusListeners.delete(listener);
    },
    async signOut() {
      await authClient.signOut();
    },
    openSignIn(props) {
      options.onOpenSignIn?.(props);
    },
    closeSignIn() {
      // Handled by platform sign-in flow.
    },
    openSignUp(props) {
      options.onOpenSignIn?.(props);
    },
    closeSignUp() {
      // Handled by platform sign-in flow.
    },
    openUserProfile(props) {
      options.onOpenUserProfile?.(props);
    },
    closeUserProfile() {
      // Handled by platform modal.
    },
    mountUserButton(node, props) {
      options.onMountUserButton?.(node, props);
    },
    unmountUserButton(node) {
      options.onUnmountUserButton?.(node);
    },
    __internal_t4AuthClient: authClient,
    dispose() {
      unsubscribeAuth();
      resourceListeners.clear();
      statusListeners.clear();
    },
  };

  return instance;
}
