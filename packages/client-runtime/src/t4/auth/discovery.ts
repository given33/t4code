// @effect-diagnostics globalTimers:off -- Promise-based fetch timeout at browser/mobile boundary.
import {
  isOfficialRelayOrigin,
  normalizeRelayOrigin,
  T4_RELAY_AUTH_DISCOVERY_PATH,
  T4RelayAuthDiscovery,
  type RelayAuthMode,
} from "@t3tools/shared/t4RelayAuth";
import * as Schema from "effect/Schema";

const decodeDiscovery = Schema.decodeUnknownOption(T4RelayAuthDiscovery);

export type RelayAuthProbeResult =
  | {
      readonly ok: true;
      readonly mode: "relay-google";
      readonly discovery: T4RelayAuthDiscovery;
    }
  | {
      readonly ok: true;
      readonly mode: "clerk";
    }
  | {
      readonly ok: false;
      readonly reason: "invalid-url" | "network-error" | "invalid-response" | "issuer-mismatch";
      readonly detail?: string;
    };

/**
 * Probes `<relayOrigin>/.well-known/t4-relay-auth` without credentials.
 * - Official `https://relay.t3.codes` immediately resolves to `"clerk"`.
 * - HTTP 200 with valid schema and matching `issuer === origin` resolves to `"relay-google"`.
 * - Explicit HTTP 404 resolves to `"clerk"` (legacy/official relay).
 * - Network/timeout/malformed responses fail closed without downgrading a cached mode.
 */
export async function probeRelayAuthConfig(
  relayUrl: string,
  options?: {
    readonly fetchImpl?: typeof fetch;
    readonly timeoutMs?: number;
  },
): Promise<RelayAuthProbeResult> {
  const origin = normalizeRelayOrigin(relayUrl);
  if (!origin) {
    return { ok: false, reason: "invalid-url" };
  }
  if (isOfficialRelayOrigin(origin)) {
    return { ok: true, mode: "clerk" };
  }
  const fetchImpl = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 6_000;
  const controller = typeof AbortController !== "undefined" ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  try {
    const response = await fetchImpl(`${origin}${T4_RELAY_AUTH_DISCOVERY_PATH}`, {
      method: "GET",
      headers: { accept: "application/json" },
      credentials: "omit",
      redirect: "error",
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (response.status === 404) {
      return { ok: true, mode: "clerk" };
    }
    if (!response.ok) {
      return {
        ok: false,
        reason: "invalid-response",
        detail: `HTTP ${response.status}`,
      };
    }
    const raw: unknown = await response.json();
    const decoded = decodeDiscovery(raw);
    if (decoded._tag !== "Some") {
      return { ok: false, reason: "invalid-response", detail: "Schema validation failed" };
    }
    const discoveryOrigin = normalizeRelayOrigin(decoded.value.issuer);
    if (discoveryOrigin !== origin) {
      return {
        ok: false,
        reason: "issuer-mismatch",
        detail: `Expected issuer ${origin}, received ${decoded.value.issuer}`,
      };
    }
    return {
      ok: true,
      mode: "relay-google",
      discovery: decoded.value,
    };
  } catch (error) {
    return {
      ok: false,
      reason: "network-error",
      detail: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function resolveRelayAuthMode(input: {
  readonly relayUrl: string | null | undefined;
  readonly cachedMode?: RelayAuthMode | null | undefined;
  readonly clerkPublishableKey?: string | null | undefined;
}): RelayAuthMode | null {
  const origin = input.relayUrl ? normalizeRelayOrigin(input.relayUrl) : null;
  if (!origin) return null;
  if (isOfficialRelayOrigin(origin)) return "clerk";
  if (input.cachedMode === "relay-google") return "relay-google";
  if (input.cachedMode === "clerk") {
    return input.clerkPublishableKey?.trim() ? "clerk" : null;
  }
  // Custom relay URL with no Clerk publishable key defaults to relay-google (never leaks official Clerk PK).
  if (!input.clerkPublishableKey?.trim()) {
    return "relay-google";
  }
  return "clerk";
}
