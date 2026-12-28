import { Clerk } from "@clerk/clerk-js";
import type { PasskeySupport } from "@clerk/electron/passkeys";
import { buildClerkUIScriptAttributes, clerkUIScriptUrl } from "@clerk/react/internal";
import type { RecoverableClerkInstance } from "@t3tools/client-runtime/relay";

export const ELECTRON_CLERK_SDK_METADATA = { name: "@clerk/electron", version: "0.1.20" } as const;
const CLERK_CLIENT_JWT_KEY = "__clerk_client_jwt";
const VIRTUAL_ROUTER_BASE_PATH = "CLERK-ROUTER/VIRTUAL";
const ALLOWED_PROTOCOLS = ["http:", "https:"];
const INITIAL_BOOTSTRAP_REQUEST_TIMEOUT_MS = 15_000;
const UI_SCRIPT_TIMEOUT_MS = 15_000;
const UI_RETRY_INITIAL_DELAY_MS = 2_000;
const UI_RETRY_MAX_DELAY_MS = 30_000;

interface ClerkElectronBridge {
  readonly tokenCache: {
    readonly getToken: (key: string) => Promise<string | null>;
    readonly saveToken: (key: string, value: string) => Promise<void>;
  };
  readonly oauthTransport?: {
    readonly getRedirectUrl: () => string;
    readonly open: (url: string) => Promise<{ callbackUrl: string }>;
  };
}

type ElectronClerkWindow = Window & {
  readonly __clerk_internal_electron?: ClerkElectronBridge;
  readonly __internal_ClerkUICtor?: unknown;
};

export type ElectronClerkInstance = Clerk &
  RecoverableClerkInstance & {
    __internal_createPublicCredentials?: PasskeySupport["create"];
    __internal_getPublicCredentials?: PasskeySupport["get"];
    __internal_isWebAuthnSupported?: PasskeySupport["isSupported"];
    __internal_isWebAuthnAutofillSupported?: PasskeySupport["isAutoFillSupported"];
    __internal_isWebAuthnPlatformAuthenticatorSupported?: PasskeySupport["isPlatformAuthenticatorSupported"];
  };

let cachedClerk: {
  readonly instance: ElectronClerkInstance;
  readonly publishableKey: string;
} | null = null;

function getElectronBridge(): ClerkElectronBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as ElectronClerkWindow).__clerk_internal_electron;
}

function attachPasskeys(clerk: ElectronClerkInstance, support: PasskeySupport): void {
  clerk.__internal_createPublicCredentials = support.create;
  clerk.__internal_getPublicCredentials = support.get;
  clerk.__internal_isWebAuthnSupported = support.isSupported;
  clerk.__internal_isWebAuthnAutofillSupported = support.isAutoFillSupported;
  clerk.__internal_isWebAuthnPlatformAuthenticatorSupported =
    support.isPlatformAuthenticatorSupported;
}

export function getOrCreateElectronClerkInstance(
  publishableKey: string,
  support: PasskeySupport,
): ElectronClerkInstance {
  if (cachedClerk?.publishableKey === publishableKey) {
    attachPasskeys(cachedClerk.instance, support);
    return cachedClerk.instance;
  }
  const clerk = new Clerk(publishableKey) as ElectronClerkInstance;
  attachPasskeys(clerk, support);
  const bootstrapRequestTimers = new WeakMap<object, ReturnType<typeof setTimeout>>();
  clerk.__internal_onBeforeRequest(async (request) => {
    request.credentials = "omit";
    request.url?.searchParams.append("_is_native", "1");
    request.url?.searchParams.append("_electron_sdk_version", ELECTRON_CLERK_SDK_METADATA.version);
    if (!clerk.loaded && !request.signal && typeof AbortController !== "undefined") {
      const controller = new AbortController();
      const timer = setTimeout(() => {
        bootstrapRequestTimers.delete(request);
        controller.abort();
      }, INITIAL_BOOTSTRAP_REQUEST_TIMEOUT_MS);
      bootstrapRequestTimers.set(request, timer);
      request.signal = controller.signal;
    }
    const token = await getElectronBridge()?.tokenCache.getToken(CLERK_CLIENT_JWT_KEY);
    if (token) {
      const headers = new Headers(request.headers);
      headers.set("Authorization", `Bearer ${token}`);
      request.headers = headers;
    }
  });
  clerk.__internal_onAfterResponse(async (request, response) => {
    if (request) {
      const timer = bootstrapRequestTimers.get(request);
      if (timer !== undefined) {
        clearTimeout(timer);
        bootstrapRequestTimers.delete(request);
      }
    }
    const authorization = response?.headers.get("Authorization");
    if (!authorization) return;
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : authorization;
    await getElectronBridge()?.tokenCache.saveToken(CLERK_CLIENT_JWT_KEY, token);
  });
  cachedClerk = { instance: clerk, publishableKey };
  return clerk;
}

export interface RetryableClerkUILoader {
  readonly promise: Promise<unknown>;
  readonly retryNow: () => void;
  readonly acquire: () => () => void;
}

let cachedUILoader: {
  readonly publishableKey: string;
  readonly loader: RetryableClerkUILoader;
} | null = null;

function readLoadedClerkUICtor(): unknown {
  if (typeof window === "undefined") return undefined;
  const ctor = (window as ElectronClerkWindow).__internal_ClerkUICtor;
  return typeof ctor === "function" ? ctor : undefined;
}

function loadClerkUIScriptOnce(publishableKey: string): Promise<unknown> {
  const existingCtor = readLoadedClerkUICtor();
  if (existingCtor) return Promise.resolve(existingCtor);
  if (typeof document === "undefined") {
    return Promise.reject(new Error("Document is unavailable."));
  }
  const scriptUrl = clerkUIScriptUrl({ publishableKey });
  document.querySelector("script[data-clerk-ui-script]")?.remove();

  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.setAttribute("data-clerk-ui-script", "");
    const attributes = buildClerkUIScriptAttributes({ publishableKey });
    for (const [key, value] of Object.entries(attributes)) {
      script.setAttribute(key, value);
    }
    script.src = scriptUrl;

    let settled = false;
    const finish = (
      outcome:
        | { readonly ok: true; readonly ctor: unknown }
        | { readonly ok: false; readonly error: Error },
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      if (outcome.ok) {
        resolve(outcome.ctor);
      } else {
        script.remove();
        reject(outcome.error);
      }
    };

    const timeoutId = setTimeout(() => {
      finish({ ok: false, error: new Error("Timed out loading Clerk UI script.") });
    }, UI_SCRIPT_TIMEOUT_MS);

    script.addEventListener("load", () => {
      const ctor = readLoadedClerkUICtor();
      if (ctor) {
        finish({ ok: true, ctor });
      } else {
        finish({ ok: false, error: new Error("Clerk UI script loaded without constructor.") });
      }
    });
    script.addEventListener("error", () => {
      finish({ ok: false, error: new Error("Failed to load Clerk UI script.") });
    });

    document.head.appendChild(script);
  });
}

// Never caches a rejected promise: offline startups retry loading Clerk UI once connectivity returns.
export function getOrCreateRetryableClerkUILoader(publishableKey: string): RetryableClerkUILoader {
  if (cachedUILoader?.publishableKey === publishableKey) {
    return cachedUILoader.loader;
  }

  let resolved = false;
  let inFlight = false;
  let activeConsumers = 0;
  let failureCount = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let resolvePromise: (ctor: unknown) => void = () => {};

  const promise = new Promise<unknown>((resolve) => {
    resolvePromise = resolve;
  });

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const scheduleRetry = () => {
    if (resolved || inFlight || timer !== null || activeConsumers <= 0) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    const delay = Math.min(UI_RETRY_INITIAL_DELAY_MS * 2 ** failureCount, UI_RETRY_MAX_DELAY_MS);
    timer = setTimeout(() => {
      timer = null;
      if (activeConsumers <= 0) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      attempt();
    }, delay);
  };

  const attempt = () => {
    if (resolved || inFlight) return;
    clearTimer();
    inFlight = true;
    void loadClerkUIScriptOnce(publishableKey)
      .then((ctor) => {
        resolved = true;
        inFlight = false;
        resolvePromise(ctor);
      })
      .catch(() => {
        inFlight = false;
        failureCount = Math.min(failureCount + 1, 8);
        scheduleRetry();
      });
  };

  const loader: RetryableClerkUILoader = {
    promise,
    retryNow: () => {
      if (resolved) return;
      failureCount = 0;
      attempt();
    },
    acquire: () => {
      activeConsumers += 1;
      if (!resolved && !inFlight && timer === null) {
        attempt();
      }
      return () => {
        activeConsumers = Math.max(0, activeConsumers - 1);
        if (activeConsumers === 0) {
          clearTimer();
        }
      };
    },
  };

  cachedUILoader = { publishableKey, loader };
  return loader;
}

export function createElectronClerkOAuthTransport() {
  const bridge = getElectronBridge()?.oauthTransport;
  if (!bridge) return undefined;
  return {
    getRedirectUrl: () => bridge.getRedirectUrl(),
    open: (url: URL) => bridge.open(url.href),
  };
}

export function createElectronClerkRouterHandlers() {
  const navigate = (to: string, metadata?: { readonly windowNavigate: (to: string) => void }) => {
    if (to.includes(VIRTUAL_ROUTER_BASE_PATH)) return;
    metadata?.windowNavigate(to);
  };
  return { routerPush: navigate, routerReplace: navigate };
}

export function defaultElectronClerkRedirectProtocols(): string[] | undefined {
  const protocol = typeof window !== "undefined" ? window.location?.protocol : undefined;
  if (!protocol || ALLOWED_PROTOCOLS.includes(protocol) || protocol === "file:") return undefined;
  return [protocol];
}
