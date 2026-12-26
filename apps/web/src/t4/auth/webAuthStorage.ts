import { getMessages, msg } from "gt-react";
import {
  generatePkcePair,
  generateRandomBase64Url,
  type PersistedT4RelaySession,
  type T4RelayAuthClient,
  type T4RelayAuthStorage,
} from "@t3tools/client-runtime/t4/auth";
import { normalizeRelayOrigin, type RelayAuthMode } from "@t3tools/shared/t4RelayAuth";

const AUTH_MODE_PREFIX = "t4code:relay-auth-mode:";
const SESSION_PREFIX = "t4code:relay-session:";
const PKCE_PREFIX = "t4code:relay-pkce:";
const BROADCAST_CHANNEL_NAME = "t4code:relay-auth";

export function readCachedWebRelayAuthMode(
  relayUrl: string | null | undefined,
): RelayAuthMode | null {
  if (typeof window === "undefined" || !relayUrl) return null;
  const origin = normalizeRelayOrigin(relayUrl);
  if (!origin) return null;
  try {
    const raw = window.localStorage.getItem(`${AUTH_MODE_PREFIX}${origin}`);
    return raw === "relay-google" || raw === "clerk" ? raw : null;
  } catch {
    return null;
  }
}

export function writeCachedWebRelayAuthMode(
  relayUrl: string | null | undefined,
  mode: RelayAuthMode | null,
): void {
  if (typeof window === "undefined" || !relayUrl) return;
  const origin = normalizeRelayOrigin(relayUrl);
  if (!origin) return;
  try {
    const key = `${AUTH_MODE_PREFIX}${origin}`;
    if (mode === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, mode);
    }
  } catch {
    // Ignore restricted storage contexts.
  }
}

export function createBrowserRelayAuthStorage(): T4RelayAuthStorage {
  return {
    async readSession(relayOrigin) {
      if (typeof window === "undefined") return null;
      try {
        const raw = window.localStorage.getItem(`${SESSION_PREFIX}${relayOrigin}`);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as PersistedT4RelaySession;
        return parsed && typeof parsed.refreshToken === "string" ? parsed : null;
      } catch {
        return null;
      }
    },
    async writeSession(relayOrigin, session) {
      if (typeof window === "undefined") return;
      try {
        const key = `${SESSION_PREFIX}${relayOrigin}`;
        if (session === null) {
          window.localStorage.removeItem(key);
        } else {
          window.localStorage.setItem(key, JSON.stringify(session));
        }
      } catch {
        // Ignore restricted storage contexts.
      }
    },
  };
}

/**
 * In Electron, refresh tokens live strictly in main-process `safeStorage`.
 * Renderer storage reads/writes only the short-lived session projection via IPC.
 */
export function createDesktopRendererRelayAuthStorage(): T4RelayAuthStorage {
  return {
    async readSession(relayOrigin) {
      const bridge = window.desktopBridge;
      if (!bridge?.t4AuthGetSession) return null;
      const session = await bridge.t4AuthGetSession(relayOrigin);
      if (!session) return null;
      return {
        relayOrigin: session.relayOrigin,
        refreshToken: "__desktop_main_managed__",
        accessToken: session.accessToken,
        accessTokenExpiresAtMs: session.accessTokenExpiresAtMs,
        sessionId: session.sessionId,
        user: session.user,
      };
    },
    async writeSession() {
      // Electron main process owns encrypted refresh-token persistence.
    },
  };
}

export async function withBrowserCrossTabLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks?.request) {
    return navigator.locks.request(key, () => fn());
  }
  return fn();
}

export function createBrowserAuthBroadcast(
  relayOrigin: string,
  onRemoteChange: () => void,
): {
  readonly notify: (event: "updated" | "signed-out") => void;
  readonly dispose: () => void;
} {
  if (typeof BroadcastChannel === "undefined") {
    return { notify: () => undefined, dispose: () => undefined };
  }
  const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
  const handler = (event: MessageEvent) => {
    const data = event.data as { relayOrigin?: string } | null;
    if (data?.relayOrigin === relayOrigin) {
      onRemoteChange();
    }
  };
  channel.addEventListener("message", handler);
  return {
    notify(type) {
      try {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no target origin argument.
        channel.postMessage({ relayOrigin, type });
      } catch {
        // Ignore closed channels.
      }
    },
    dispose() {
      channel.removeEventListener("message", handler);
      channel.close();
    },
  };
}

interface PendingWebPkceFlow {
  readonly relayOrigin: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly returnUrl: string;
}

export async function startBrowserGoogleSignIn(authClient: T4RelayAuthClient): Promise<void> {
  const pkce = await generatePkcePair();
  const state = generateRandomBase64Url(16);
  const redirectUri = `${window.location.origin}/auth/t4-callback`;
  const pending: PendingWebPkceFlow = {
    relayOrigin: authClient.relayOrigin,
    verifier: pkce.verifier,
    redirectUri,
    returnUrl: `${window.location.pathname}${window.location.search}${window.location.hash}`,
  };
  try {
    window.sessionStorage.setItem(`${PKCE_PREFIX}${state}`, JSON.stringify(pending));
  } catch {
    // Ignore storage failures.
  }
  const authorizeUrl = authClient.buildAuthorizeUrl({
    redirectUri,
    state,
    codeChallenge: pkce.challenge,
    deviceLabel: (await getMessages())(msg("Web Browser")),
  });
  window.location.assign(authorizeUrl);
}

export async function consumePendingBrowserCallback(
  authClient: T4RelayAuthClient,
): Promise<{ readonly handled: boolean; readonly error?: string }> {
  if (typeof window === "undefined") return { handled: false };
  if (window.location.pathname !== "/auth/t4-callback") return { handled: false };

  const params = new URLSearchParams(window.location.search);
  const state = params.get("state");
  const code = params.get("code");
  const errorParam = params.get("error");
  const errorDesc = params.get("error_description");

  let pending: PendingWebPkceFlow | null = null;
  if (state) {
    try {
      const raw = window.sessionStorage.getItem(`${PKCE_PREFIX}${state}`);
      window.sessionStorage.removeItem(`${PKCE_PREFIX}${state}`);
      if (raw) {
        pending = JSON.parse(raw) as PendingWebPkceFlow;
      }
    } catch {
      pending = null;
    }
  }

  const returnUrl =
    pending?.returnUrl && pending.returnUrl.startsWith("/") ? pending.returnUrl : "/";
  window.history.replaceState({}, document.title, returnUrl);

  if (errorParam) {
    return { handled: true, error: errorDesc ?? errorParam };
  }
  if (!code || !pending || pending.relayOrigin !== authClient.relayOrigin) {
    return {
      handled: true,
      error: (await getMessages())(msg("Sign-in callback state expired. Please try again.")),
    };
  }

  await authClient.exchangeAuthorizationCode({
    code,
    redirectUri: pending.redirectUri,
    codeVerifier: pending.verifier,
    deviceLabel: (await getMessages())(msg("Web Browser")),
  });
  return { handled: true };
}
