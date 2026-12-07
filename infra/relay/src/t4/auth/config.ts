import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";

export interface T4RelayAuthConfigValue {
  readonly enabled: boolean;
  readonly googleClientId: string;
  readonly googleClientSecret: Redacted.Redacted<string>;
  /**
   * Optional explicit mapping from `"google:<lowercase-email>"` to an existing userId
   * (for example an existing Clerk `user_2...` id so migration preserves links/tunnels).
   */
  readonly identityMap: ReadonlyMap<string, string>;
  /** Lowercased verified Google emails permitted to sign in (in addition to identityMap). */
  readonly allowedEmails: ReadonlySet<string>;
  /** Explicit opt-in allowing any verified Google account to sign in. Default false (fail-closed). */
  readonly allowPublicSignup: boolean;
  /** Additional HTTPS/HTTP Web origins allowed as `redirect_uri` origins (loopback + native schemes always allowed). */
  readonly allowedWebOrigins: ReadonlySet<string>;
  /** Idle refresh-token TTL in days (sliding on every refresh). Default 180 days. */
  readonly sessionIdleDays: number;
  /** Absolute maximum refresh-token lifetime in days. Default 365 days. */
  readonly sessionAbsoluteDays: number;
  /** Short-lived access JWT lifetime in seconds. Default 900 (15 minutes). */
  readonly accessTokenTtlSeconds: number;
  /** True when Clerk verification is still configured alongside T4 Google auth. */
  readonly clerkFallbackEnabled: boolean;
  /** Optional override for Google OAuth endpoints (for unit/integration tests or regional forwarders). */
  readonly googleAuthorizeEndpoint?: string;
  readonly googleTokenEndpoint?: string;
  /** Optional shared secret header (`x-t4-proxy-secret`) sent when using a custom Google token forwarder. */
  readonly googleTokenProxySecret?: Redacted.Redacted<string>;
}

export class T4RelayAuthConfig extends Context.Service<
  T4RelayAuthConfig,
  T4RelayAuthConfigValue
>()("t3code-relay/t4/auth/config/T4RelayAuthConfig") {}

export const layer = (value: T4RelayAuthConfigValue) =>
  Layer.succeed(T4RelayAuthConfig, T4RelayAuthConfig.of(value));

export const layerDisabled = (clerkFallbackEnabled = true) =>
  layer({
    enabled: false,
    googleClientId: "",
    googleClientSecret: { _id: "Redacted" } as unknown as Redacted.Redacted<string>,
    identityMap: new Map(),
    allowedEmails: new Set(),
    allowPublicSignup: false,
    allowedWebOrigins: new Set(),
    sessionIdleDays: 180,
    sessionAbsoluteDays: 365,
    accessTokenTtlSeconds: 900,
    clerkFallbackEnabled,
  });

export function parseT4IdentityMap(raw: string): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0 || eqIdx === trimmed.length - 1) continue;
    const key = trimmed.slice(0, eqIdx).trim().toLowerCase();
    const userId = trimmed.slice(eqIdx + 1).trim();
    if (!key || !userId) continue;
    const normalizedKey = key.includes(":") ? key : `google:${key}`;
    map.set(normalizedKey, userId);
  }
  return map;
}

export function parseLowercaseCsvSet(raw: string): ReadonlySet<string> {
  const set = new Set<string>();
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim().toLowerCase();
    if (trimmed) set.add(trimmed);
  }
  return set;
}

export function parseAllowedOriginsSet(raw: string): ReadonlySet<string> {
  const set = new Set<string>();
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        set.add(parsed.origin);
      }
    } catch {
      // Ignore malformed origin entries.
    }
  }
  return set;
}
