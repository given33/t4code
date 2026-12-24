import { resolveRelayAuthMode } from "@t3tools/client-runtime/t4/auth";
import {
  clerkFrontendApiHostnameFromPublishableKey,
  relayClerkTokenOptions,
} from "@t3tools/shared/relayAuth";
import type { TelemetryTier } from "@t3tools/contracts/settings";
import { makeConsent } from "@t3tools/shared/relayTracing";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import type { RelayAuthMode } from "@t3tools/shared/t4RelayAuth";
import * as Schema from "effect/Schema";

import { readCachedWebRelayAuthMode } from "../t4/auth/webAuthStorage";

export class CloudPublicConfigMissingError extends Schema.TaggedError<CloudPublicConfigMissingError>()(
  "CloudPublicConfigMissingError",
  {
    key: Schema.Literal("T3CODE_CLERK_JWT_TEMPLATE"),
  },
) {
  override get message(): string {
    return `${this.key} is not configured.`;
  }
}

export interface CloudPublicConfig {
  readonly clerkPublishableKey: string | null;
  readonly clerkJwtTemplate: string | null;
  readonly relayUrl: string | null;
  readonly relayTracing: {
    readonly tracesUrl: string | null;
    readonly tracesDataset: string | null;
    readonly tracesToken: string | null;
  };
}

export function trimNonEmpty(value: string | undefined): string | null {
  return value?.trim() || null;
}

const CUSTOM_RELAY_URL_STORAGE_KEY = "t3code:custom-relay-url";
const CUSTOM_CLERK_KEY_STORAGE_KEY = "t3code:custom-clerk-publishable-key";

export function resolveDefaultRelayUrl(): string | null {
  return normalizeSecureRelayUrl(
    (import.meta.env.VITE_T3CODE_RELAY_URL as string | undefined) ?? "",
  );
}

export function hasBuiltInCloudPublicConfig(): boolean {
  return Boolean(
    resolveDefaultRelayUrl() &&
    trimNonEmpty(import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined),
  );
}

export function normalizeClerkPublishableKey(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    clerkFrontendApiHostnameFromPublishableKey(trimmed);
    return trimmed;
  } catch {
    return null;
  }
}

export function readCustomRelayUrlOverride(): string | null {
  if (typeof window === "undefined") return null;
  const desktopOverride = window.desktopBridge?.getCustomRelayUrl?.();
  if (typeof desktopOverride === "string") {
    return normalizeSecureRelayUrl(desktopOverride);
  }
  if (window.desktopBridge) {
    return null;
  }
  try {
    const stored = window.localStorage.getItem(CUSTOM_RELAY_URL_STORAGE_KEY);
    return stored ? normalizeSecureRelayUrl(stored) : null;
  } catch {
    return null;
  }
}

export function readCustomClerkPublishableKeyOverride(): string | null {
  if (typeof window === "undefined") return null;
  const desktopOverride = window.desktopBridge?.getCustomClerkPublishableKey?.();
  if (typeof desktopOverride === "string") {
    return normalizeClerkPublishableKey(desktopOverride);
  }
  if (window.desktopBridge) {
    return null;
  }
  try {
    const stored = window.localStorage.getItem(CUSTOM_CLERK_KEY_STORAGE_KEY);
    return stored ? normalizeClerkPublishableKey(stored) : null;
  } catch {
    return null;
  }
}

export function readCustomClerkCliOAuthClientIdOverride(): string | null {
  if (typeof window === "undefined") return null;
  const desktopOverride = window.desktopBridge?.getCustomClerkCliOAuthClientId?.();
  return typeof desktopOverride === "string" && desktopOverride.trim().length > 0
    ? desktopOverride.trim()
    : null;
}

export function writeWebCustomCloudConfigOverride(config: {
  readonly relayUrl: string | null;
  readonly clerkPublishableKey: string | null;
}): void {
  if (typeof window === "undefined") return;
  try {
    if (config.relayUrl === null) {
      window.localStorage.removeItem(CUSTOM_RELAY_URL_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CUSTOM_RELAY_URL_STORAGE_KEY, config.relayUrl);
    }
    if (config.clerkPublishableKey === null) {
      window.localStorage.removeItem(CUSTOM_CLERK_KEY_STORAGE_KEY);
    } else {
      window.localStorage.setItem(CUSTOM_CLERK_KEY_STORAGE_KEY, config.clerkPublishableKey);
    }
  } catch {
    // Ignore restricted storage contexts.
  }
}

const DEFAULT_CLERK_JWT_TEMPLATE = "t3-relay";

function resolveConnectConfig() {
  const customClerkKey = readCustomClerkPublishableKeyOverride();
  const customRelayUrl = readCustomRelayUrlOverride();
  const envClerkKey = trimNonEmpty(
    import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined,
  );
  const envJwtTemplate = trimNonEmpty(
    import.meta.env.VITE_CLERK_JWT_TEMPLATE as string | undefined,
  );
  const envRelayUrl = resolveDefaultRelayUrl();

  // Keep each deployment's Clerk identity and relay together, even with a partial override.
  if (
    !customClerkKey &&
    !customRelayUrl &&
    !envClerkKey &&
    !envJwtTemplate &&
    !envRelayUrl &&
    typeof window !== "undefined"
  ) {
    const bundled = window.desktopBridge?.connectConfig;
    if (bundled) {
      return { ...bundled, relayUrl: normalizeSecureRelayUrl(bundled.relayUrl) };
    }
  }
  const clerkPublishableKey = customClerkKey ?? envClerkKey;
  const relayUrl = customRelayUrl ?? envRelayUrl;
  const clerkJwtTemplate =
    envJwtTemplate ?? (clerkPublishableKey && relayUrl ? DEFAULT_CLERK_JWT_TEMPLATE : null);
  return { clerkPublishableKey, clerkJwtTemplate, relayUrl };
}

export function resolveCloudPublicConfig(): CloudPublicConfig {
  const { clerkPublishableKey, clerkJwtTemplate, relayUrl } = resolveConnectConfig();
  return {
    clerkPublishableKey,
    clerkJwtTemplate,
    relayUrl,
    relayTracing: {
      tracesUrl: null,
      tracesDataset: null,
      tracesToken: null,
    },
  };
}

export function setServerRelayTelemetry(_allowed: boolean | null): void {}

export function relayTelemetryEnabled(): boolean | null {
  return false;
}

// T4 ships zero telemetry. These tier/consent/labs accessors stay as inert forced-off shims so
// upstream call sites merged from the tiered-telemetry commit still compile; nothing is reported.
export const relayTracingConsent = makeConsent(() => false);

export function setClientTelemetryTier(_tier: TelemetryTier | null): void {}

export const getClientTelemetryTier = (): TelemetryTier => "off";

// The settings store registers its Labs reader here; T4 never sends Labs names to hosts.
export function setClientLabsReader(_read: () => ReadonlyArray<string>): void {}

export const getClientLabs = (): ReadonlyArray<string> => [];

export function resolveRelayTracingConfig(): {
  readonly tracesUrl: string;
  readonly tracesDataset: string;
  readonly tracesToken: string;
} | null {
  return null;
}

export function resolveCloudAuthMode(): RelayAuthMode | null {
  const { relayUrl, clerkPublishableKey } = resolveCloudPublicConfig();
  return resolveRelayAuthMode({
    relayUrl,
    cachedMode: readCachedWebRelayAuthMode(relayUrl),
    clerkPublishableKey,
  });
}

export function hasCloudPublicConfig(config = resolveCloudPublicConfig()): boolean {
  if (!config.relayUrl) {
    return false;
  }
  if (resolveCloudAuthMode() === "relay-google") {
    return true;
  }
  if (!config.clerkPublishableKey || !config.clerkJwtTemplate) {
    return false;
  }

  // Electron has its own auth runtime; development keys also support private browser origins.
  if (
    typeof window === "undefined" ||
    window.desktopBridge !== undefined ||
    !config.clerkPublishableKey.startsWith("pk_live_")
  ) {
    return true;
  }

  try {
    // Custom Frontend API hosts use clerk.<production domain>.
    const domain = clerkFrontendApiHostnameFromPublishableKey(config.clerkPublishableKey).replace(
      /^clerk\./u,
      "",
    );
    const { hostname, protocol, port } = window.location;
    return (
      protocol === "https:" &&
      port === "" &&
      (hostname === domain || hostname.endsWith(`.${domain}`))
    );
  } catch {
    return false;
  }
}

export function resolveRelayClerkTokenOptions() {
  if (resolveCloudAuthMode() === "relay-google") {
    return undefined;
  }
  const { clerkJwtTemplate } = resolveCloudPublicConfig();
  if (!clerkJwtTemplate) {
    throw new CloudPublicConfigMissingError({ key: "T3CODE_CLERK_JWT_TEMPLATE" });
  }
  return relayClerkTokenOptions(clerkJwtTemplate);
}
