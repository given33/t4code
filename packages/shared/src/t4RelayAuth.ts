import * as Schema from "effect/Schema";

export const T4_RELAY_AUTH_DISCOVERY_PATH = "/.well-known/t4-relay-auth";
export const T4_RELAY_AUTH_AUTHORIZE_PATH = "/v1/t4/auth/authorize";
export const T4_RELAY_AUTH_GOOGLE_CALLBACK_PATH = "/v1/t4/auth/google/callback";
export const T4_RELAY_AUTH_CONSENT_PATH = "/v1/t4/auth/consent";
export const T4_RELAY_AUTH_TOKEN_PATH = "/v1/t4/auth/token";
export const T4_RELAY_AUTH_REVOKE_PATH = "/v1/t4/auth/revoke";
export const T4_RELAY_AUTH_USERINFO_PATH = "/v1/t4/auth/userinfo";
export const T4_RELAY_AUTH_SESSIONS_PATH = "/v1/t4/auth/sessions";
export const T4_RELAY_AUTH_DEVICE_PATH = "/v1/t4/auth/device";
export const T4_RELAY_AUTH_DEVICE_VERIFY_PATH = "/v1/t4/auth/device/verify";

export const T4_RELAY_AUTH_CLIENT_IDS = [
  "t4-web",
  "t4-desktop",
  "t4-mobile",
  "t4-cli",
] as const;

export const T4RelayAuthClientId = Schema.Literals(T4_RELAY_AUTH_CLIENT_IDS);
export type T4RelayAuthClientId = typeof T4RelayAuthClientId.Type;

export const T4RelayAuthProvider = Schema.Literals(["google"]);
export type T4RelayAuthProvider = typeof T4RelayAuthProvider.Type;

export const T4RelayAuthDiscovery = Schema.Struct({
  version: Schema.Literal(1),
  mode: Schema.Literal("relay-google"),
  issuer: Schema.String,
  providers: Schema.Array(T4RelayAuthProvider),
  authorization_endpoint: Schema.String,
  token_endpoint: Schema.String,
  revocation_endpoint: Schema.String,
  userinfo_endpoint: Schema.String,
  sessions_endpoint: Schema.String,
  device_authorization_endpoint: Schema.optionalKey(Schema.String),
  clerk_fallback_enabled: Schema.optionalKey(Schema.Boolean),
});
export type T4RelayAuthDiscovery = typeof T4RelayAuthDiscovery.Type;

export const T4RelayAuthUser = Schema.Struct({
  id: Schema.String,
  email: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  picture: Schema.NullOr(Schema.String),
});
export type T4RelayAuthUser = typeof T4RelayAuthUser.Type;

export const T4RelayAuthTokenResponse = Schema.Struct({
  access_token: Schema.String,
  token_type: Schema.Literals(["Bearer", "DPoP"]),
  expires_in: Schema.Number,
  refresh_token: Schema.optionalKey(Schema.String),
  refresh_token_expires_in: Schema.optionalKey(Schema.Number),
  id_token: Schema.optionalKey(Schema.String),
  session_id: Schema.optionalKey(Schema.String),
  user: Schema.optionalKey(T4RelayAuthUser),
});
export type T4RelayAuthTokenResponse = typeof T4RelayAuthTokenResponse.Type;

export const T4RelayAuthSessionRecord = Schema.Struct({
  id: Schema.String,
  clientId: Schema.String,
  deviceLabel: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  lastUsedAt: Schema.String,
  idleExpiresAt: Schema.String,
  absoluteExpiresAt: Schema.String,
  current: Schema.Boolean,
});
export type T4RelayAuthSessionRecord = typeof T4RelayAuthSessionRecord.Type;

export const T4RelayAuthSessionsResponse = Schema.Struct({
  sessions: Schema.Array(T4RelayAuthSessionRecord),
});
export type T4RelayAuthSessionsResponse = typeof T4RelayAuthSessionsResponse.Type;

export type RelayAuthMode = "clerk" | "relay-google";

export const OFFICIAL_T3_RELAY_ORIGIN = "https://relay.t3.codes";

export function normalizeRelayOrigin(url: string): string | null {
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isOfficialRelayOrigin(url: string | null | undefined): boolean {
  if (!url) return false;
  return normalizeRelayOrigin(url) === OFFICIAL_T3_RELAY_ORIGIN;
}

export const T4_RELAY_NATIVE_CALLBACK_REDIRECT_URIS = [
  "t4code://auth/callback",
  "t4code-dev://auth/callback",
  "t4code-preview://auth/callback",
] as const;

export function isLoopbackRedirectUri(redirectUri: string): boolean {
  try {
    const parsed = new URL(redirectUri);
    if (parsed.protocol !== "http:") return false;
    if (parsed.hostname !== "127.0.0.1" && parsed.hostname !== "localhost") return false;
    return parsed.pathname === "/callback" || parsed.pathname === "/auth/t4-callback";
  } catch {
    return false;
  }
}

export function isNativeSchemeRedirectUri(redirectUri: string): boolean {
  return (T4_RELAY_NATIVE_CALLBACK_REDIRECT_URIS as ReadonlyArray<string>).includes(redirectUri);
}
