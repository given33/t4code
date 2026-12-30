import { hostRequestAddressDigest } from "@t3tools/shared/hostRequest";
import { normalizeRelayIssuer } from "@t3tools/shared/relayJwt";
import {
  isLoopbackRedirectUri,
  isNativeSchemeRedirectUri,
  T4_RELAY_AUTH_AUTHORIZE_PATH,
  T4_RELAY_AUTH_CLIENT_IDS,
  T4_RELAY_AUTH_DEVICE_PATH,
  T4_RELAY_AUTH_DEVICE_VERIFY_PATH,
  T4_RELAY_AUTH_GOOGLE_CALLBACK_PATH,
  T4_RELAY_AUTH_REVOKE_PATH,
  T4_RELAY_AUTH_SESSIONS_PATH,
  T4_RELAY_AUTH_TOKEN_PATH,
  T4_RELAY_AUTH_USERINFO_PATH,
  type T4RelayAuthClientId,
  type T4RelayAuthDiscovery,
  type T4RelayAuthSessionRecord,
  type T4RelayAuthTokenResponse,
  type T4RelayAuthUser,
} from "@t3tools/shared/t4RelayAuth";
import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Hex from "effect/encoding/Hex";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as RelayConfiguration from "../../Config.ts";
import * as RelayDb from "../../db.ts";
import * as T4RelayAuthConfig from "./config.ts";
import {
  t4RelayAuthDeviceCodes,
  t4RelayAuthFlows,
  t4RelayAuthIdentities,
  t4RelayAuthSessions,
} from "./schema.ts";
import * as T4RelayAuthTokens from "./tokens.ts";

const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const FLOW_LIFETIME_SECONDS = 10 * 60;
const AUTH_CODE_LIFETIME_SECONDS = 60;
const DEVICE_CODE_LIFETIME_SECONDS = 10 * 60;
const DEVICE_CODE_INTERVAL_SECONDS = 5;
const DEVICE_CODE_SLOW_DOWN_INCREMENT_SECONDS = 5;
const REFRESH_ROTATION_GRACE_SECONDS = 60;
const DEVICE_USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const DEVICE_FLOW_CLIENT_ID = "t4-cli";
const DEVICE_INTERNAL_REDIRECT_URI = "t4code-internal://device-verify";

const GoogleTokenEndpointResponse = Schema.Struct({
  id_token: Schema.String,
  access_token: Schema.optionalKey(Schema.String),
  token_type: Schema.optionalKey(Schema.String),
});

const GoogleIdTokenClaims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.Union([Schema.String, Schema.Array(Schema.String)]),
  sub: Schema.String,
  exp: Schema.Number,
  nonce: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
  email_verified: Schema.optionalKey(Schema.Union([Schema.Boolean, Schema.String])),
  name: Schema.optionalKey(Schema.String),
  picture: Schema.optionalKey(Schema.String),
});

const decodeGoogleTokenResponse = Schema.decodeUnknownEffect(GoogleTokenEndpointResponse);
const decodeGoogleIdTokenClaims = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GoogleIdTokenClaims),
);

export class T4RelayAuthError extends Schema.TaggedError<T4RelayAuthError>()("T4RelayAuthError", {
  code: Schema.Literals([
    "disabled",
    "invalid_request",
    "invalid_client",
    "invalid_grant",
    "unauthorized_client",
    "unsupported_grant_type",
    "access_denied",
    "authorization_pending",
    "slow_down",
    "expired_token",
    "not_found",
    "upstream_error",
    "internal_error",
  ]),
  description: Schema.String,
  httpStatus: Schema.Int,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `${this.code}: ${this.description}`;
  }
}

function googleExchangeError(description: string) {
  return new T4RelayAuthError({ code: "upstream_error", description, httpStatus: 502 });
}

function googleRejectionHint(status: number, body: unknown) {
  const code =
    typeof body === "object" && body !== null && "error" in body ? body.error : undefined;
  if (code === "invalid_client" || status === 401) {
    return "Check T4_AUTH_GOOGLE_CLIENT_ID and T4_AUTH_GOOGLE_CLIENT_SECRET for the same Google Web application. If using a proxy, check T4_AUTH_GOOGLE_PROXY_SECRET.";
  }
  if (code === "invalid_grant" || code === "redirect_uri_mismatch" || status === 400) {
    return "Start a new sign-in. If it fails again, check that the Google Web client allows exactly RELAY_PUBLIC_ORIGIN/v1/t4/auth/google/callback.";
  }
  if (status === 429 || status >= 500) {
    return "Try signing in later. If this persists, check the token endpoint or proxy from the relay container.";
  }
  return "Check Google OAuth access and any proxy configured via T4_AUTH_GOOGLE_TOKEN_URL.";
}

export type CallbackOutcome =
  | { readonly _tag: "Redirect"; readonly location: string }
  | {
      readonly _tag: "WebConsent";
      readonly flowId: string;
      readonly consentToken: string;
      readonly targetOrigin: string;
      readonly email: string;
    }
  | {
      readonly _tag: "DeviceConsent";
      readonly flowId: string;
      readonly consentToken: string;
      readonly userCode: string;
      readonly email: string;
      readonly deviceLabel: string | null;
    };

export interface VerifiedT4SessionPrincipal {
  readonly sub: string;
  readonly sid: string;
  readonly clientId: string;
  readonly dpopJkt: string | null;
}

export class T4RelayAuthService extends Context.Service<
  T4RelayAuthService,
  {
    readonly isEnabled: boolean;
    readonly discoveryMetadata: () => Effect.Effect<T4RelayAuthDiscovery, T4RelayAuthError>;
    readonly startAuthorize: (input: {
      readonly clientId: string;
      readonly redirectUri: string;
      readonly state: string;
      readonly codeChallenge: string;
      readonly codeChallengeMethod: string;
      readonly dpopJkt?: string | null;
      readonly deviceLabel?: string | null;
    }) => Effect.Effect<
      {
        readonly googleAuthorizeUrl: string;
        readonly browserBindingToken: string;
        readonly secureCookie: boolean;
      },
      T4RelayAuthError
    >;
    readonly startDeviceVerifyGoogleFlow: (input: { readonly userCode: string }) => Effect.Effect<
      {
        readonly googleAuthorizeUrl: string;
        readonly browserBindingToken: string;
        readonly secureCookie: boolean;
      },
      T4RelayAuthError
    >;
    readonly handleGoogleCallback: (input: {
      readonly flowId: string;
      readonly googleCode: string | null;
      readonly googleError: string | null;
      readonly browserBindingCookie: string | null;
    }) => Effect.Effect<CallbackOutcome, T4RelayAuthError>;
    readonly completeWebConsent: (input: {
      readonly flowId: string;
      readonly consentToken: string;
      readonly browserBindingCookie: string | null;
      readonly approve: boolean;
    }) => Effect.Effect<{ readonly location: string }, T4RelayAuthError>;
    readonly completeDeviceConsent: (input: {
      readonly flowId: string;
      readonly consentToken: string;
      readonly browserBindingCookie: string | null;
      readonly approve: boolean;
    }) => Effect.Effect<
      { readonly approved: boolean; readonly userCode: string },
      T4RelayAuthError
    >;
    readonly exchangeAuthorizationCode: (input: {
      readonly clientId: string;
      readonly code: string;
      readonly redirectUri: string;
      readonly codeVerifier: string;
      readonly dpopJkt?: string | null;
      readonly deviceLabel?: string | null;
    }) => Effect.Effect<T4RelayAuthTokenResponse, T4RelayAuthError>;
    readonly refreshSession: (input: {
      readonly refreshToken: string;
      readonly clientId?: string | null;
      readonly dpopJkt?: string | null;
    }) => Effect.Effect<T4RelayAuthTokenResponse, T4RelayAuthError>;
    readonly startDeviceAuthorization: (input: {
      readonly clientId: string;
      readonly deviceLabel?: string | null;
    }) => Effect.Effect<
      {
        readonly device_code: string;
        readonly user_code: string;
        readonly verification_uri: string;
        readonly verification_uri_complete: string;
        readonly expires_in: number;
        readonly interval: number;
      },
      T4RelayAuthError
    >;
    readonly pollDeviceToken: (input: {
      readonly deviceCode: string;
      readonly clientId: string;
      readonly dpopJkt?: string | null;
    }) => Effect.Effect<T4RelayAuthTokenResponse, T4RelayAuthError>;
    readonly revokeRefreshToken: (input: {
      readonly token: string;
    }) => Effect.Effect<void, T4RelayAuthError>;
    readonly verifySessionAccessToken: (
      token: string,
    ) => Effect.Effect<VerifiedT4SessionPrincipal | null>;
    readonly getUserInfo: (userId: string) => Effect.Effect<T4RelayAuthUser | null>;
    readonly listSessions: (input: {
      readonly userId: string;
      readonly currentSessionId: string;
    }) => Effect.Effect<ReadonlyArray<T4RelayAuthSessionRecord>, T4RelayAuthError>;
    readonly revokeSession: (input: {
      readonly userId: string;
      readonly sessionId: string;
    }) => Effect.Effect<boolean, T4RelayAuthError>;
    readonly verifiedEmailDigests: (userId: string) => Effect.Effect<ReadonlyArray<string>>;
    readonly pruneExpired: Effect.Effect<number>;
  }
>()("t3code-relay/t4/auth/service/T4RelayAuthService") {}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isAllowedClientId(value: string): value is T4RelayAuthClientId {
  return (T4_RELAY_AUTH_CLIENT_IDS as ReadonlyArray<string>).includes(value);
}

function normalizeUserCode(value: string): string {
  const cleaned = value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/gu, "");
  if (cleaned.length !== 8) return value.trim().toUpperCase();
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

function appendQueryParams(baseUri: string, params: Readonly<Record<string, string>>): string {
  const url = new URL(baseUri);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

function decodeJwtPayloadString(jwt: string): string | null {
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  const decoded = Base64Url.decodeString(parts[1]);
  return decoded._tag === "Success" ? decoded.success : null;
}

function isVerifiedGoogleEmailClaim(value: boolean | string | undefined): boolean {
  return value === true || value === "true";
}

function isGoogleIssuer(iss: string): boolean {
  return iss === "https://accounts.google.com" || iss === "accounts.google.com";
}

function hasAudience(aud: string | ReadonlyArray<string>, expected: string): boolean {
  return typeof aud === "string" ? aud === expected : aud.includes(expected);
}

const make = Effect.gen(function* () {
  const relayConfig = yield* RelayConfiguration.RelayConfiguration;
  const authConfig = yield* T4RelayAuthConfig.T4RelayAuthConfig;
  const db = yield* RelayDb.RelayDb;
  const transactions = yield* RelayDb.RelayTransactions;
  const tokens = yield* T4RelayAuthTokens.T4RelayAuthTokens;
  const httpClient = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;

  const issuer = normalizeRelayIssuer(relayConfig.relayIssuer);
  const isSecureIssuer = issuer.startsWith("https://");
  const googleAuthorizeEndpoint = authConfig.googleAuthorizeEndpoint ?? GOOGLE_AUTHORIZE_URL;
  const googleTokenEndpoint = authConfig.googleTokenEndpoint ?? GOOGLE_TOKEN_URL;
  const googleRedirectUri = `${issuer}${T4_RELAY_AUTH_GOOGLE_CALLBACK_PATH}`;

  const sha256Hex = (value: string) =>
    digest.digest(Digest.sha256, new TextEncoder().encode(value)).pipe(Effect.map(Hex.encode));

  const sha256Base64Url = (value: string) =>
    digest
      .digest(Digest.sha256, new TextEncoder().encode(value))
      .pipe(Effect.map(Base64Url.encode));

  const randomHex = (uuidCount = 2) =>
    Effect.all(Array.from({ length: uuidCount }, () => random.uuidV4())).pipe(
      Effect.map((values) => values.join("").replaceAll("-", "")),
    );

  const generateUserCode = () =>
    randomHex(1).pipe(
      Effect.map((hex) => {
        const chars: Array<string> = [];
        for (let i = 0; i < 8; i += 1) {
          const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
          chars.push(DEVICE_USER_CODE_ALPHABET[byte % DEVICE_USER_CODE_ALPHABET.length]!);
        }
        return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
      }),
    );

  const requireEnabled = () =>
    authConfig.enabled
      ? Effect.void
      : Effect.fail(
          new T4RelayAuthError({
            code: "disabled",
            description: "Relay Google authentication is not enabled on this relay.",
            httpStatus: 404,
          }),
        );

  const isRedirectUriAllowed = (
    clientId: T4RelayAuthClientId,
    redirectUri: string,
  ): {
    readonly allowed: boolean;
    readonly requiresConsent: boolean;
    readonly origin: string | null;
  } => {
    if (isNativeSchemeRedirectUri(redirectUri)) {
      return {
        allowed: clientId === "t4-mobile" || clientId === "t4-desktop",
        requiresConsent: false,
        origin: null,
      };
    }
    if (isLoopbackRedirectUri(redirectUri)) {
      return {
        allowed: clientId === "t4-desktop" || clientId === "t4-cli" || clientId === "t4-web",
        requiresConsent: false,
        origin: null,
      };
    }
    if (clientId !== "t4-web") {
      return { allowed: false, requiresConsent: false, origin: null };
    }
    try {
      const parsed = new URL(redirectUri);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return { allowed: false, requiresConsent: false, origin: null };
      }
      if (parsed.pathname !== "/auth/t4-callback") {
        return { allowed: false, requiresConsent: false, origin: null };
      }
      const allowed = parsed.origin === issuer || authConfig.allowedWebOrigins.has(parsed.origin);
      return {
        allowed,
        requiresConsent: allowed && parsed.origin !== issuer,
        origin: parsed.origin,
      };
    } catch {
      return { allowed: false, requiresConsent: false, origin: null };
    }
  };

  const isUserAllowedByPolicy = (input: {
    readonly userId: string;
    readonly emailLower: string | null;
  }): boolean => {
    if (
      relayConfig.allowedUserIds &&
      relayConfig.allowedUserIds.length > 0 &&
      !relayConfig.allowedUserIds.includes(input.userId)
    ) {
      return false;
    }
    if (authConfig.allowPublicSignup) {
      return true;
    }
    if (input.emailLower) {
      if (authConfig.identityMap.get(`google:${input.emailLower}`) === input.userId) {
        return true;
      }
      if (authConfig.allowedEmails.has(input.emailLower)) {
        return true;
      }
    }
    if (relayConfig.allowedUserIds && relayConfig.allowedUserIds.includes(input.userId)) {
      return true;
    }
    return false;
  };

  const buildGoogleAuthorizeUrl = (input: {
    readonly flowId: string;
    readonly googleCodeChallenge: string;
    readonly googleNonce: string;
  }): string => {
    const url = new URL(googleAuthorizeEndpoint);
    url.searchParams.set("client_id", authConfig.googleClientId);
    url.searchParams.set("redirect_uri", googleRedirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", input.flowId);
    url.searchParams.set("nonce", input.googleNonce);
    url.searchParams.set("code_challenge", input.googleCodeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("prompt", "select_account");
    return url.toString();
  };

  const loadUserProfile = Effect.fn("t4.auth.loadUserProfile")(function* (
    userId: string,
  ): Effect.fn.Return<T4RelayAuthUser | null> {
    const rows = yield* db
      .select()
      .from(t4RelayAuthIdentities)
      .where(
        and(eq(t4RelayAuthIdentities.userId, userId), isNull(t4RelayAuthIdentities.disabledAt)),
      )
      .orderBy(desc(t4RelayAuthIdentities.lastLoginAt))
      .limit(1)
      .pipe(Effect.orElseSucceed(() => []));
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.userId,
      email: row.email ?? null,
      name: row.displayName ?? null,
      picture: row.pictureUrl ?? null,
    };
  });

  const issueSessionTokens = Effect.fn("t4.auth.issueSessionTokens")(function* (input: {
    readonly userId: string;
    readonly sessionId: string;
    readonly clientId: string;
    readonly dpopJkt: string | null;
    readonly refreshToken: string;
    readonly idleExpiresAt: DateTime.Utc;
  }): Effect.fn.Return<T4RelayAuthTokenResponse, T4RelayAuthError> {
    const now = yield* DateTime.now;
    const nowSec = Math.floor(now.epochMilliseconds / 1_000);
    const accessTtlSec = Math.max(300, Math.min(authConfig.accessTokenTtlSeconds, 1_200));
    const expSec = nowSec + accessTtlSec;
    const jti = yield* random.uuidV4();
    const user = yield* loadUserProfile(input.userId);
    const accessToken = yield* tokens
      .issueAccessToken({
        userId: input.userId,
        sessionId: input.sessionId,
        jti,
        clientId: input.clientId,
        dpopJkt: input.dpopJkt,
        issuedAtEpochSeconds: nowSec,
        expiresAtEpochSeconds: expSec,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to sign access token.",
              httpStatus: 500,
            }),
        ),
      );
    const idToken = yield* tokens
      .issueDisplayIdToken({
        userId: input.userId,
        clientId: input.clientId,
        email: user?.email ?? null,
        name: user?.name ?? null,
        picture: user?.picture ?? null,
        issuedAtEpochSeconds: nowSec,
        expiresAtEpochSeconds: expSec,
      })
      .pipe(Effect.orElseSucceed(() => undefined));

    const refreshExpiresIn = Math.max(
      0,
      Math.floor((input.idleExpiresAt.epochMilliseconds - now.epochMilliseconds) / 1_000),
    );
    return {
      access_token: accessToken,
      token_type: input.dpopJkt ? "DPoP" : "Bearer",
      expires_in: accessTtlSec,
      refresh_token: input.refreshToken,
      refresh_token_expires_in: refreshExpiresIn,
      ...(idToken ? { id_token: idToken } : {}),
      session_id: input.sessionId,
      ...(user ? { user } : {}),
    };
  });

  const createSessionForUser = Effect.fn("t4.auth.createSessionForUser")(function* (input: {
    readonly userId: string;
    readonly clientId: string;
    readonly dpopJkt: string | null;
    readonly deviceLabel: string | null;
  }): Effect.fn.Return<T4RelayAuthTokenResponse, T4RelayAuthError> {
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const idleExpiresAt = DateTime.add(now, { days: Math.max(1, authConfig.sessionIdleDays) });
    const absoluteExpiresAt = DateTime.add(now, {
      days: Math.max(authConfig.sessionIdleDays, authConfig.sessionAbsoluteDays),
    });
    const sessionId = `t4s_${yield* randomHex(1)}`;
    const refreshToken = `t4rt_${yield* randomHex(2)}`;
    const refreshHash = yield* sha256Hex(refreshToken);

    yield* db
      .insert(t4RelayAuthSessions)
      .values({
        id: sessionId,
        userId: input.userId,
        clientId: input.clientId,
        deviceLabel: input.deviceLabel,
        refreshHash,
        previousHash: null,
        rotatedAt: null,
        dpopJkt: input.dpopJkt,
        generation: 1,
        createdAt: nowIso,
        lastUsedAt: nowIso,
        idleExpiresAt: DateTime.formatIso(idleExpiresAt),
        absoluteExpiresAt: DateTime.formatIso(absoluteExpiresAt),
        revokedAt: null,
        revokedReason: null,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to persist auth session.",
              httpStatus: 500,
            }),
        ),
      );

    return yield* issueSessionTokens({
      userId: input.userId,
      sessionId,
      clientId: input.clientId,
      dpopJkt: input.dpopJkt,
      refreshToken,
      idleExpiresAt,
    });
  });

  const discoveryMetadata: T4RelayAuthService["Service"]["discoveryMetadata"] = Effect.fn(
    "t4.auth.discoveryMetadata",
  )(function* () {
    yield* requireEnabled();
    return {
      version: 1,
      mode: "relay-google",
      issuer,
      providers: ["google"],
      authorization_endpoint: `${issuer}${T4_RELAY_AUTH_AUTHORIZE_PATH}`,
      token_endpoint: `${issuer}${T4_RELAY_AUTH_TOKEN_PATH}`,
      revocation_endpoint: `${issuer}${T4_RELAY_AUTH_REVOKE_PATH}`,
      userinfo_endpoint: `${issuer}${T4_RELAY_AUTH_USERINFO_PATH}`,
      sessions_endpoint: `${issuer}${T4_RELAY_AUTH_SESSIONS_PATH}`,
      device_authorization_endpoint: `${issuer}${T4_RELAY_AUTH_DEVICE_PATH}`,
      clerk_fallback_enabled: authConfig.clerkFallbackEnabled,
    } satisfies T4RelayAuthDiscovery;
  });

  const startAuthorize: T4RelayAuthService["Service"]["startAuthorize"] = Effect.fn(
    "t4.auth.startAuthorize",
  )(function* (input) {
    yield* requireEnabled();
    if (!isAllowedClientId(input.clientId)) {
      return yield* new T4RelayAuthError({
        code: "invalid_client",
        description: "Unsupported client_id.",
        httpStatus: 400,
      });
    }
    if (input.codeChallengeMethod !== "S256" || input.codeChallenge.length < 32) {
      return yield* new T4RelayAuthError({
        code: "invalid_request",
        description: "PKCE S256 code_challenge is required.",
        httpStatus: 400,
      });
    }
    if (!input.state || input.state.length < 8) {
      return yield* new T4RelayAuthError({
        code: "invalid_request",
        description: "state parameter is required.",
        httpStatus: 400,
      });
    }
    const redirectCheck = isRedirectUriAllowed(input.clientId, input.redirectUri);
    if (!redirectCheck.allowed) {
      return yield* new T4RelayAuthError({
        code: "invalid_request",
        description: "redirect_uri is not allowed for this client.",
        httpStatus: 400,
      });
    }

    const now = yield* DateTime.now;
    const flowId = yield* randomHex(2);
    const googleVerifier = yield* randomHex(2);
    const googleCodeChallenge = yield* sha256Base64Url(googleVerifier);
    const googleNonce = yield* randomHex(1);
    const browserBindingToken = yield* randomHex(2);
    const browserBindingHash = yield* sha256Hex(browserBindingToken);

    yield* db
      .insert(t4RelayAuthFlows)
      .values({
        id: flowId,
        clientId: input.clientId,
        redirectUri: input.redirectUri,
        clientState: input.state,
        codeChallenge: input.codeChallenge,
        dpopJkt: input.dpopJkt ?? null,
        deviceLabel: input.deviceLabel ?? null,
        googleVerifier,
        googleNonce,
        browserBindingHash,
        consentTokenHash: null,
        codeHash: null,
        userId: null,
        deviceUserCode: null,
        createdAt: DateTime.formatIso(now),
        expiresAt: DateTime.formatIso(DateTime.add(now, { seconds: FLOW_LIFETIME_SECONDS })),
        consumedAt: null,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to persist authorization flow.",
              httpStatus: 500,
            }),
        ),
      );

    return {
      googleAuthorizeUrl: buildGoogleAuthorizeUrl({
        flowId,
        googleCodeChallenge,
        googleNonce,
      }),
      browserBindingToken,
      secureCookie: isSecureIssuer,
    };
  });

  const startDeviceVerifyGoogleFlow: T4RelayAuthService["Service"]["startDeviceVerifyGoogleFlow"] =
    Effect.fn("t4.auth.startDeviceVerifyGoogleFlow")(function* (input) {
      yield* requireEnabled();
      const normalizedCode = normalizeUserCode(input.userCode);
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* db
        .select()
        .from(t4RelayAuthDeviceCodes)
        .where(eq(t4RelayAuthDeviceCodes.userCode, normalizedCode))
        .limit(1)
        .pipe(
          Effect.mapError(
            (cause) =>
              new T4RelayAuthError({
                cause,
                code: "internal_error",
                description: "Failed to load device code.",
                httpStatus: 500,
              }),
          ),
        );
      const deviceRow = rows[0];
      if (!deviceRow || deviceRow.status !== "pending" || deviceRow.expiresAt <= nowIso) {
        return yield* new T4RelayAuthError({
          code: "invalid_grant",
          description: "Device code is invalid or has expired.",
          httpStatus: 400,
        });
      }

      const now = yield* DateTime.now;
      const flowId = yield* randomHex(2);
      const googleVerifier = yield* randomHex(2);
      const googleCodeChallenge = yield* sha256Base64Url(googleVerifier);
      const googleNonce = yield* randomHex(1);
      const browserBindingToken = yield* randomHex(2);
      const browserBindingHash = yield* sha256Hex(browserBindingToken);

      yield* db
        .insert(t4RelayAuthFlows)
        .values({
          id: flowId,
          clientId: DEVICE_FLOW_CLIENT_ID,
          redirectUri: DEVICE_INTERNAL_REDIRECT_URI,
          clientState: normalizedCode,
          codeChallenge: "device_verify_internal",
          dpopJkt: null,
          deviceLabel: deviceRow.deviceLabel,
          googleVerifier,
          googleNonce,
          browserBindingHash,
          consentTokenHash: null,
          codeHash: null,
          userId: null,
          deviceUserCode: normalizedCode,
          createdAt: DateTime.formatIso(now),
          expiresAt: DateTime.formatIso(DateTime.add(now, { seconds: FLOW_LIFETIME_SECONDS })),
          consumedAt: null,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new T4RelayAuthError({
                cause,
                code: "internal_error",
                description: "Failed to persist device verification flow.",
                httpStatus: 500,
              }),
          ),
        );

      return {
        googleAuthorizeUrl: buildGoogleAuthorizeUrl({
          flowId,
          googleCodeChallenge,
          googleNonce,
        }),
        browserBindingToken,
        secureCookie: isSecureIssuer,
      };
    });

  const resolveOrCreateIdentity = Effect.fn("t4.auth.resolveOrCreateIdentity")(function* (input: {
    readonly subject: string;
    readonly email: string;
    readonly displayName: string | null;
    readonly pictureUrl: string | null;
  }): Effect.fn.Return<string, T4RelayAuthError> {
    const emailLower = input.email.trim().toLowerCase();
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const emailDigest = hostRequestAddressDigest(emailLower);

    const existingRows = yield* db
      .select()
      .from(t4RelayAuthIdentities)
      .where(
        and(
          eq(t4RelayAuthIdentities.provider, "google"),
          eq(t4RelayAuthIdentities.subject, input.subject),
        ),
      )
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to query identity store.",
              httpStatus: 500,
            }),
        ),
      );
    const existing = existingRows[0];
    if (existing) {
      if (existing.disabledAt !== null) {
        return yield* new T4RelayAuthError({
          code: "access_denied",
          description: "This account has been disabled on this relay.",
          httpStatus: 403,
        });
      }
      if (!isUserAllowedByPolicy({ userId: existing.userId, emailLower })) {
        return yield* new T4RelayAuthError({
          code: "access_denied",
          description: "This Google account is not authorized on this relay.",
          httpStatus: 403,
        });
      }
      yield* db
        .update(t4RelayAuthIdentities)
        .set({
          email: emailLower,
          emailVerified: true,
          verifiedEmailDigest: emailDigest,
          displayName: input.displayName,
          pictureUrl: input.pictureUrl,
          lastLoginAt: nowIso,
        })
        .where(
          and(
            eq(t4RelayAuthIdentities.provider, "google"),
            eq(t4RelayAuthIdentities.subject, input.subject),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new T4RelayAuthError({
                cause,
                code: "internal_error",
                description: "Failed to update identity login timestamp.",
                httpStatus: 500,
              }),
          ),
        );
      return existing.userId;
    }

    const mappedUserId = authConfig.identityMap.get(`google:${emailLower}`);
    let resolvedUserId: string;
    if (mappedUserId) {
      resolvedUserId = mappedUserId;
    } else if (authConfig.allowedEmails.has(emailLower) || authConfig.allowPublicSignup) {
      resolvedUserId = `t4u_${yield* randomHex(1)}`;
    } else {
      return yield* new T4RelayAuthError({
        code: "access_denied",
        description: "This Google account is not in this relay's allowlist.",
        httpStatus: 403,
      });
    }

    if (
      relayConfig.allowedUserIds &&
      relayConfig.allowedUserIds.length > 0 &&
      !relayConfig.allowedUserIds.includes(resolvedUserId)
    ) {
      return yield* new T4RelayAuthError({
        code: "access_denied",
        description: "This account is not permitted by RELAY_ALLOWED_USER_IDS.",
        httpStatus: 403,
      });
    }

    yield* db
      .insert(t4RelayAuthIdentities)
      .values({
        provider: "google",
        subject: input.subject,
        userId: resolvedUserId,
        email: emailLower,
        emailVerified: true,
        verifiedEmailDigest: emailDigest,
        displayName: input.displayName,
        pictureUrl: input.pictureUrl,
        disabledAt: null,
        createdAt: nowIso,
        lastLoginAt: nowIso,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to persist new identity.",
              httpStatus: 500,
            }),
        ),
      );
    return resolvedUserId;
  });

  const handleGoogleCallback: T4RelayAuthService["Service"]["handleGoogleCallback"] = Effect.fn(
    "t4.auth.handleGoogleCallback",
  )(function* (input) {
    yield* requireEnabled();
    if (!input.flowId) {
      return yield* new T4RelayAuthError({
        code: "invalid_request",
        description: "Missing authorization state.",
        httpStatus: 400,
      });
    }
    const rows = yield* db
      .select()
      .from(t4RelayAuthFlows)
      .where(eq(t4RelayAuthFlows.id, input.flowId))
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to load authorization flow.",
              httpStatus: 500,
            }),
        ),
      );
    const flow = rows[0];
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    if (!flow || flow.consumedAt !== null || flow.expiresAt <= nowIso || flow.codeHash !== null) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Authorization session expired or already used. Please sign in again.",
        httpStatus: 400,
      });
    }

    if (!input.browserBindingCookie) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Missing sign-in browser cookie. Start sign-in again from the same browser.",
        httpStatus: 400,
      });
    }
    const cookieHash = yield* sha256Hex(input.browserBindingCookie);
    if (!constantTimeEqual(cookieHash, flow.browserBindingHash)) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Sign-in browser cookie did not match this authorization request.",
        httpStatus: 400,
      });
    }

    if (input.googleError || !input.googleCode) {
      yield* db
        .update(t4RelayAuthFlows)
        .set({ consumedAt: nowIso })
        .where(eq(t4RelayAuthFlows.id, flow.id))
        .pipe(Effect.ignore);
      if (flow.deviceUserCode) {
        return yield* new T4RelayAuthError({
          code: "access_denied",
          description: input.googleError ?? "Google sign-in was cancelled.",
          httpStatus: 400,
        });
      }
      return {
        _tag: "Redirect",
        location: appendQueryParams(flow.redirectUri, {
          error: "access_denied",
          error_description: input.googleError ?? "Google sign-in was cancelled.",
          state: flow.clientState,
        }),
      } satisfies CallbackOutcome;
    }

    // Exchange authorization code with Google server-to-server over TLS.
    const formBody = new URLSearchParams({
      grant_type: "authorization_code",
      code: input.googleCode,
      client_id: authConfig.googleClientId,
      client_secret: Redacted.value(authConfig.googleClientSecret),
      redirect_uri: googleRedirectUri,
      code_verifier: flow.googleVerifier,
    });
    const tokenProxySecret = authConfig.googleTokenProxySecret
      ? Redacted.value(authConfig.googleTokenProxySecret).trim()
      : "";
    const baseTokenRequest = HttpClientRequest.post(googleTokenEndpoint).pipe(
      HttpClientRequest.setHeader("content-type", "application/x-www-form-urlencoded"),
      HttpClientRequest.setHeader("accept", "application/json"),
      HttpClientRequest.bodyText(formBody.toString(), "application/x-www-form-urlencoded"),
    );
    const tokenRequest =
      tokenProxySecret.length > 0
        ? HttpClientRequest.setHeader(baseTokenRequest, "x-t4-proxy-secret", tokenProxySecret)
        : baseTokenRequest;
    const endpoint = authConfig.googleTokenEndpoint
      ? "T4_AUTH_GOOGLE_TOKEN_URL"
      : "oauth2.googleapis.com:443";
    const tokenJson = yield* httpClient.execute(tokenRequest).pipe(
      Effect.flatMap((response) =>
        Effect.gen(function* () {
          const body = yield* response.json.pipe(Effect.orElseSucceed(() => null));
          if (response.status < 200 || response.status >= 300) {
            return yield* googleExchangeError(
              `Google token exchange failed with HTTP ${response.status}. ${googleRejectionHint(response.status, body)}`,
            );
          }
          return yield* decodeGoogleTokenResponse(body).pipe(
            Effect.mapError(() =>
              googleExchangeError(
                `Google did not return a valid id_token. Check the response from ${endpoint} and any proxy on the relay.`,
              ),
            ),
          );
        }),
      ),
      Effect.timeout("15 seconds"),
      Effect.mapError((error) => {
        if (error._tag === "T4RelayAuthError") return error;
        const problem = Cause.isTimeoutError(error) ? "timed out contacting" : "could not reach";
        return googleExchangeError(
          `The relay ${problem} ${endpoint}. Check DNS and outbound HTTPS from inside the relay container, then sign in again.`,
        );
      }),
    );

    // Per OIDC Core §3.1.3.7, id_token received directly from the token endpoint over TLS
    // is authenticated by TLS; verify iss, aud, exp, nonce, and email_verified strictly.
    const payloadString = decodeJwtPayloadString(tokenJson.id_token);
    if (!payloadString) {
      return yield* new T4RelayAuthError({
        code: "upstream_error",
        description: "Malformed Google id_token payload.",
        httpStatus: 502,
      });
    }
    const claims = yield* decodeGoogleIdTokenClaims(payloadString).pipe(
      Effect.mapError(
        (cause) =>
          new T4RelayAuthError({
            cause,
            code: "upstream_error",
            description: "Google id_token claims failed validation.",
            httpStatus: 502,
          }),
      ),
    );
    const nowEpochSec = Math.floor(now.epochMilliseconds / 1_000);
    if (
      !isGoogleIssuer(claims.iss) ||
      !hasAudience(claims.aud, authConfig.googleClientId) ||
      claims.exp <= nowEpochSec - 60 ||
      !claims.nonce ||
      !constantTimeEqual(claims.nonce, flow.googleNonce) ||
      !claims.email ||
      !isVerifiedGoogleEmailClaim(claims.email_verified)
    ) {
      return yield* new T4RelayAuthError({
        code: "access_denied",
        description: "Google identity verification checks failed.",
        httpStatus: 403,
      });
    }

    const userId = yield* resolveOrCreateIdentity({
      subject: claims.sub,
      email: claims.email,
      displayName: claims.name ?? null,
      pictureUrl: claims.picture ?? null,
    });

    // Device verification flow requires explicit Approve/Deny confirmation in browser.
    if (flow.deviceUserCode) {
      const consentToken = yield* randomHex(2);
      const consentTokenHash = yield* sha256Hex(consentToken);
      const updated = yield* db
        .update(t4RelayAuthFlows)
        .set({
          userId,
          consentTokenHash,
          expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
        })
        .where(
          and(
            eq(t4RelayAuthFlows.id, flow.id),
            isNull(t4RelayAuthFlows.consumedAt),
            isNull(t4RelayAuthFlows.consentTokenHash),
          ),
        )
        .returning({ id: t4RelayAuthFlows.id })
        .pipe(
          Effect.mapError(
            (cause) =>
              new T4RelayAuthError({
                cause,
                code: "internal_error",
                description: "Failed to record device verification identity.",
                httpStatus: 500,
              }),
          ),
        );
      if (updated.length === 0) {
        return yield* new T4RelayAuthError({
          code: "invalid_grant",
          description: "Authorization session was already processed.",
          httpStatus: 400,
        });
      }
      return {
        _tag: "DeviceConsent",
        flowId: flow.id,
        consentToken,
        userCode: flow.deviceUserCode,
        email: claims.email,
        deviceLabel: flow.deviceLabel,
      } satisfies CallbackOutcome;
    }

    const redirectCheck = isRedirectUriAllowed(
      flow.clientId as T4RelayAuthClientId,
      flow.redirectUri,
    );
    if (!redirectCheck.allowed) {
      return yield* new T4RelayAuthError({
        code: "invalid_request",
        description: "Redirect URI is no longer allowed.",
        httpStatus: 400,
      });
    }

    // Non-native, non-loopback external web origins require explicit Relay consent
    // to defend against attacker-initiated silent Google sign-in.
    if (redirectCheck.requiresConsent && redirectCheck.origin) {
      const consentToken = yield* randomHex(2);
      const consentTokenHash = yield* sha256Hex(consentToken);
      const updated = yield* db
        .update(t4RelayAuthFlows)
        .set({
          userId,
          consentTokenHash,
          expiresAt: DateTime.formatIso(DateTime.add(now, { minutes: 5 })),
        })
        .where(
          and(
            eq(t4RelayAuthFlows.id, flow.id),
            isNull(t4RelayAuthFlows.consumedAt),
            isNull(t4RelayAuthFlows.codeHash),
          ),
        )
        .returning({ id: t4RelayAuthFlows.id })
        .pipe(
          Effect.mapError(
            (cause) =>
              new T4RelayAuthError({
                cause,
                code: "internal_error",
                description: "Failed to persist consent token.",
                httpStatus: 500,
              }),
          ),
        );
      if (updated.length === 0) {
        return yield* new T4RelayAuthError({
          code: "invalid_grant",
          description: "Authorization session was already processed.",
          httpStatus: 400,
        });
      }
      return {
        _tag: "WebConsent",
        flowId: flow.id,
        consentToken,
        targetOrigin: redirectCheck.origin,
        email: claims.email,
      } satisfies CallbackOutcome;
    }

    const oneTimeCode = `t4ac_${yield* randomHex(2)}`;
    const codeHash = yield* sha256Hex(oneTimeCode);
    const updated = yield* db
      .update(t4RelayAuthFlows)
      .set({
        userId,
        codeHash,
        expiresAt: DateTime.formatIso(DateTime.add(now, { seconds: AUTH_CODE_LIFETIME_SECONDS })),
      })
      .where(
        and(
          eq(t4RelayAuthFlows.id, flow.id),
          isNull(t4RelayAuthFlows.consumedAt),
          isNull(t4RelayAuthFlows.codeHash),
        ),
      )
      .returning({ id: t4RelayAuthFlows.id })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to issue authorization code.",
              httpStatus: 500,
            }),
        ),
      );
    if (updated.length === 0) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Authorization session was already processed.",
        httpStatus: 400,
      });
    }

    return {
      _tag: "Redirect",
      location: appendQueryParams(flow.redirectUri, {
        code: oneTimeCode,
        state: flow.clientState,
      }),
    } satisfies CallbackOutcome;
  });

  const completeWebConsent: T4RelayAuthService["Service"]["completeWebConsent"] = Effect.fn(
    "t4.auth.completeWebConsent",
  )(function* (input) {
    yield* requireEnabled();
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const rows = yield* db
      .select()
      .from(t4RelayAuthFlows)
      .where(eq(t4RelayAuthFlows.id, input.flowId))
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to load consent flow.",
              httpStatus: 500,
            }),
        ),
      );
    const flow = rows[0];
    if (
      !flow ||
      flow.consumedAt !== null ||
      flow.expiresAt <= nowIso ||
      !flow.userId ||
      !flow.consentTokenHash ||
      flow.codeHash !== null
    ) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Consent session has expired or was already used.",
        httpStatus: 400,
      });
    }
    if (!input.browserBindingCookie) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Missing browser verification cookie.",
        httpStatus: 400,
      });
    }
    const [cookieHash, consentHash] = yield* Effect.all([
      sha256Hex(input.browserBindingCookie),
      sha256Hex(input.consentToken),
    ]);
    if (
      !constantTimeEqual(cookieHash, flow.browserBindingHash) ||
      !constantTimeEqual(consentHash, flow.consentTokenHash)
    ) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Invalid consent verification token.",
        httpStatus: 400,
      });
    }

    if (!input.approve) {
      yield* db
        .update(t4RelayAuthFlows)
        .set({ consumedAt: nowIso })
        .where(eq(t4RelayAuthFlows.id, flow.id))
        .pipe(Effect.ignore);
      return {
        location: appendQueryParams(flow.redirectUri, {
          error: "access_denied",
          error_description: "User declined sign-in.",
          state: flow.clientState,
        }),
      };
    }

    const oneTimeCode = `t4ac_${yield* randomHex(2)}`;
    const codeHash = yield* sha256Hex(oneTimeCode);
    const updated = yield* db
      .update(t4RelayAuthFlows)
      .set({
        codeHash,
        consentTokenHash: null,
        expiresAt: DateTime.formatIso(DateTime.add(now, { seconds: AUTH_CODE_LIFETIME_SECONDS })),
      })
      .where(
        and(
          eq(t4RelayAuthFlows.id, flow.id),
          isNull(t4RelayAuthFlows.consumedAt),
          isNull(t4RelayAuthFlows.codeHash),
        ),
      )
      .returning({ id: t4RelayAuthFlows.id })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to finalize authorization code.",
              httpStatus: 500,
            }),
        ),
      );
    if (updated.length === 0) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Consent session was already processed.",
        httpStatus: 400,
      });
    }
    return {
      location: appendQueryParams(flow.redirectUri, {
        code: oneTimeCode,
        state: flow.clientState,
      }),
    };
  });

  const completeDeviceConsent: T4RelayAuthService["Service"]["completeDeviceConsent"] = Effect.fn(
    "t4.auth.completeDeviceConsent",
  )(function* (input) {
    yield* requireEnabled();
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const rows = yield* db
      .select()
      .from(t4RelayAuthFlows)
      .where(eq(t4RelayAuthFlows.id, input.flowId))
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to load device verification flow.",
              httpStatus: 500,
            }),
        ),
      );
    const flow = rows[0];
    if (
      !flow ||
      flow.consumedAt !== null ||
      flow.expiresAt <= nowIso ||
      !flow.userId ||
      !flow.deviceUserCode ||
      !flow.consentTokenHash
    ) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Device authorization session has expired or was already used.",
        httpStatus: 400,
      });
    }
    if (!input.browserBindingCookie) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Missing browser verification cookie.",
        httpStatus: 400,
      });
    }
    const [cookieHash, consentHash] = yield* Effect.all([
      sha256Hex(input.browserBindingCookie),
      sha256Hex(input.consentToken),
    ]);
    if (
      !constantTimeEqual(cookieHash, flow.browserBindingHash) ||
      !constantTimeEqual(consentHash, flow.consentTokenHash)
    ) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Invalid device verification token.",
        httpStatus: 400,
      });
    }

    const deviceUserCode = flow.deviceUserCode;
    const userId = flow.userId;

    yield* transactions
      .withTransaction(
        Effect.gen(function* () {
          const consumed = yield* db
            .update(t4RelayAuthFlows)
            .set({ consumedAt: nowIso, consentTokenHash: null })
            .where(and(eq(t4RelayAuthFlows.id, flow.id), isNull(t4RelayAuthFlows.consumedAt)))
            .returning({ id: t4RelayAuthFlows.id });
          if (consumed.length === 0) {
            return yield* Effect.fail("already_consumed");
          }
          const updatedDevice = yield* db
            .update(t4RelayAuthDeviceCodes)
            .set({
              status: input.approve ? "approved" : "denied",
              approvedUserId: input.approve ? userId : null,
            })
            .where(
              and(
                eq(t4RelayAuthDeviceCodes.userCode, deviceUserCode),
                eq(t4RelayAuthDeviceCodes.status, "pending"),
              ),
            )
            .returning({ id: t4RelayAuthDeviceCodes.id });
          if (updatedDevice.length === 0) {
            return yield* Effect.fail("device_not_pending");
          }
        }),
      )
      .pipe(
        Effect.mapError((err) =>
          err === "already_consumed" || err === "device_not_pending"
            ? new T4RelayAuthError({
                code: "invalid_grant",
                description: "Device code is no longer pending.",
                httpStatus: 400,
              })
            : new T4RelayAuthError({
                code: "internal_error",
                description: "Failed to record device authorization decision.",
                httpStatus: 500,
              }),
        ),
      );

    return { approved: input.approve, userCode: deviceUserCode };
  });

  const exchangeAuthorizationCode: T4RelayAuthService["Service"]["exchangeAuthorizationCode"] =
    Effect.fn("t4.auth.exchangeAuthorizationCode")(function* (input) {
      yield* requireEnabled();
      if (!isAllowedClientId(input.clientId)) {
        return yield* new T4RelayAuthError({
          code: "invalid_client",
          description: "Unsupported client_id.",
          httpStatus: 400,
        });
      }
      if (!input.code || !input.codeVerifier || !input.redirectUri) {
        return yield* new T4RelayAuthError({
          code: "invalid_request",
          description: "code, redirect_uri, and code_verifier are required.",
          httpStatus: 400,
        });
      }
      const now = yield* DateTime.now;
      const nowIso = DateTime.formatIso(now);
      const codeHash = yield* sha256Hex(input.code);
      const computedChallenge = yield* sha256Base64Url(input.codeVerifier);

      const claimedRows = yield* db
        .update(t4RelayAuthFlows)
        .set({ consumedAt: nowIso })
        .where(and(eq(t4RelayAuthFlows.codeHash, codeHash), isNull(t4RelayAuthFlows.consumedAt)))
        .returning()
        .pipe(
          Effect.mapError(
            (cause) =>
              new T4RelayAuthError({
                cause,
                code: "internal_error",
                description: "Failed to consume authorization code.",
                httpStatus: 500,
              }),
          ),
        );
      const flow = claimedRows[0];
      if (
        !flow ||
        !flow.userId ||
        flow.expiresAt <= nowIso ||
        flow.clientId !== input.clientId ||
        flow.redirectUri !== input.redirectUri ||
        !constantTimeEqual(computedChallenge, flow.codeChallenge)
      ) {
        return yield* new T4RelayAuthError({
          code: "invalid_grant",
          description: "Authorization code is invalid, expired, or PKCE verification failed.",
          httpStatus: 400,
        });
      }
      if (flow.dpopJkt && input.dpopJkt && flow.dpopJkt !== input.dpopJkt) {
        return yield* new T4RelayAuthError({
          code: "invalid_grant",
          description: "DPoP key thumbprint does not match authorization request.",
          httpStatus: 400,
        });
      }

      return yield* createSessionForUser({
        userId: flow.userId,
        clientId: flow.clientId,
        dpopJkt: input.dpopJkt ?? flow.dpopJkt ?? null,
        deviceLabel: input.deviceLabel ?? flow.deviceLabel ?? null,
      });
    });

  const refreshSession: T4RelayAuthService["Service"]["refreshSession"] = Effect.fn(
    "t4.auth.refreshSession",
  )(function* (input) {
    yield* requireEnabled();
    if (!input.refreshToken) {
      return yield* new T4RelayAuthError({
        code: "invalid_request",
        description: "refresh_token is required.",
        httpStatus: 400,
      });
    }
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const tokenHash = yield* sha256Hex(input.refreshToken);

    const rows = yield* db
      .select()
      .from(t4RelayAuthSessions)
      .where(
        or(
          eq(t4RelayAuthSessions.refreshHash, tokenHash),
          eq(t4RelayAuthSessions.previousHash, tokenHash),
        ),
      )
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to query session store.",
              httpStatus: 500,
            }),
        ),
      );
    const session = rows[0];
    if (!session) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Refresh token is invalid.",
        httpStatus: 400,
      });
    }
    if (session.revokedAt !== null) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Session has been revoked.",
        httpStatus: 400,
      });
    }
    if (session.idleExpiresAt <= nowIso || session.absoluteExpiresAt <= nowIso) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Session has expired.",
        httpStatus: 400,
      });
    }
    if (input.clientId && input.clientId !== session.clientId) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Refresh token does not belong to this client.",
        httpStatus: 400,
      });
    }
    if (session.dpopJkt && (!input.dpopJkt || !constantTimeEqual(session.dpopJkt, input.dpopJkt))) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "DPoP key mismatch for refresh token.",
        httpStatus: 400,
      });
    }

    const userProfile = yield* loadUserProfile(session.userId);
    if (
      !userProfile ||
      !isUserAllowedByPolicy({
        userId: session.userId,
        emailLower: userProfile.email ? userProfile.email.toLowerCase() : null,
      })
    ) {
      yield* db
        .update(t4RelayAuthSessions)
        .set({ revokedAt: nowIso, revokedReason: "policy_denied" })
        .where(eq(t4RelayAuthSessions.id, session.id))
        .pipe(Effect.ignore);
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Account is no longer authorized on this relay.",
        httpStatus: 400,
      });
    }

    const nextIdleCandidate = DateTime.add(now, {
      days: Math.max(1, authConfig.sessionIdleDays),
    });
    const absExpiry = DateTime.makeUnsafe(session.absoluteExpiresAt);
    const nextIdleExpiresAt =
      nextIdleCandidate.epochMilliseconds < absExpiry.epochMilliseconds
        ? nextIdleCandidate
        : absExpiry;
    const nextIdleIso = DateTime.formatIso(nextIdleExpiresAt);

    const matchedPrevious =
      session.previousHash !== null && constantTimeEqual(session.previousHash, tokenHash);

    if (matchedPrevious) {
      const rotatedAtMs = session.rotatedAt
        ? DateTime.makeUnsafe(session.rotatedAt).epochMilliseconds
        : 0;
      const withinGraceWindow =
        rotatedAtMs > 0 &&
        now.epochMilliseconds - rotatedAtMs <= REFRESH_ROTATION_GRACE_SECONDS * 1_000;
      if (!withinGraceWindow) {
        // Reuse outside grace window indicates possible token theft: revoke entire session family.
        yield* db
          .update(t4RelayAuthSessions)
          .set({ revokedAt: nowIso, revokedReason: "refresh_reuse_detected" })
          .where(eq(t4RelayAuthSessions.id, session.id))
          .pipe(Effect.ignore);
        return yield* new T4RelayAuthError({
          code: "invalid_grant",
          description: "Refresh token reuse detected; session revoked.",
          httpStatus: 400,
        });
      }
      // Within grace window: issue a fresh access token without breaking the winner's rotated refresh token.
      const accessOnly = yield* issueSessionTokens({
        userId: session.userId,
        sessionId: session.id,
        clientId: session.clientId,
        dpopJkt: session.dpopJkt,
        refreshToken: input.refreshToken,
        idleExpiresAt: nextIdleExpiresAt,
      });
      // Omit refresh_token so the losing racer does not overwrite storage with an already-rotated token.
      const { refresh_token: _omit, ...withoutRefresh } = accessOnly;
      return withoutRefresh;
    }

    // DPoP-bound sessions don't need forced rotation (sender-constrained), eliminating multi-tab races.
    if (session.dpopJkt) {
      yield* db
        .update(t4RelayAuthSessions)
        .set({ lastUsedAt: nowIso, idleExpiresAt: nextIdleIso })
        .where(and(eq(t4RelayAuthSessions.id, session.id), isNull(t4RelayAuthSessions.revokedAt)))
        .pipe(
          Effect.mapError(
            (cause) =>
              new T4RelayAuthError({
                cause,
                code: "internal_error",
                description: "Failed to extend session lifetime.",
                httpStatus: 500,
              }),
          ),
        );
      return yield* issueSessionTokens({
        userId: session.userId,
        sessionId: session.id,
        clientId: session.clientId,
        dpopJkt: session.dpopJkt,
        refreshToken: input.refreshToken,
        idleExpiresAt: nextIdleExpiresAt,
      });
    }

    // Non-DPoP session: rotate atomically with conditional generation update + 60s previous_hash grace window.
    const nextRefreshToken = `t4rt_${yield* randomHex(2)}`;
    const nextRefreshHash = yield* sha256Hex(nextRefreshToken);
    const updated = yield* db
      .update(t4RelayAuthSessions)
      .set({
        refreshHash: nextRefreshHash,
        previousHash: session.refreshHash,
        rotatedAt: nowIso,
        generation: session.generation + 1,
        lastUsedAt: nowIso,
        idleExpiresAt: nextIdleIso,
      })
      .where(
        and(
          eq(t4RelayAuthSessions.id, session.id),
          eq(t4RelayAuthSessions.generation, session.generation),
          isNull(t4RelayAuthSessions.revokedAt),
        ),
      )
      .returning({ id: t4RelayAuthSessions.id })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to rotate refresh token.",
              httpStatus: 500,
            }),
        ),
      );
    if (updated.length === 0) {
      // Another concurrent refresh just rotated this generation; return fresh access token without overwriting their refresh token.
      const accessOnly = yield* issueSessionTokens({
        userId: session.userId,
        sessionId: session.id,
        clientId: session.clientId,
        dpopJkt: session.dpopJkt,
        refreshToken: input.refreshToken,
        idleExpiresAt: nextIdleExpiresAt,
      });
      const { refresh_token: _omit, ...withoutRefresh } = accessOnly;
      return withoutRefresh;
    }

    return yield* issueSessionTokens({
      userId: session.userId,
      sessionId: session.id,
      clientId: session.clientId,
      dpopJkt: null,
      refreshToken: nextRefreshToken,
      idleExpiresAt: nextIdleExpiresAt,
    });
  });

  const startDeviceAuthorization: T4RelayAuthService["Service"]["startDeviceAuthorization"] =
    Effect.fn("t4.auth.startDeviceAuthorization")(function* (input) {
      yield* requireEnabled();
      if (!isAllowedClientId(input.clientId)) {
        return yield* new T4RelayAuthError({
          code: "invalid_client",
          description: "Unsupported client_id.",
          httpStatus: 400,
        });
      }
      const now = yield* DateTime.now;
      const id = `t4dc_${yield* randomHex(1)}`;
      const deviceCode = `t4dev_${yield* randomHex(2)}`;
      const deviceCodeHash = yield* sha256Hex(deviceCode);
      const userCode = yield* generateUserCode();

      yield* db
        .insert(t4RelayAuthDeviceCodes)
        .values({
          id,
          deviceCodeHash,
          userCode,
          clientId: input.clientId,
          deviceLabel: input.deviceLabel ?? null,
          status: "pending",
          approvedUserId: null,
          intervalSeconds: DEVICE_CODE_INTERVAL_SECONDS,
          nextPollAt: null,
          createdAt: DateTime.formatIso(now),
          expiresAt: DateTime.formatIso(
            DateTime.add(now, { seconds: DEVICE_CODE_LIFETIME_SECONDS }),
          ),
          consumedAt: null,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new T4RelayAuthError({
                cause,
                code: "internal_error",
                description: "Failed to persist device authorization request.",
                httpStatus: 500,
              }),
          ),
        );

      const verificationUri = `${issuer}${T4_RELAY_AUTH_DEVICE_VERIFY_PATH}`;
      return {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: verificationUri,
        verification_uri_complete: `${verificationUri}?user_code=${encodeURIComponent(userCode)}`,
        expires_in: DEVICE_CODE_LIFETIME_SECONDS,
        interval: DEVICE_CODE_INTERVAL_SECONDS,
      };
    });

  const pollDeviceToken: T4RelayAuthService["Service"]["pollDeviceToken"] = Effect.fn(
    "t4.auth.pollDeviceToken",
  )(function* (input) {
    yield* requireEnabled();
    if (!input.deviceCode || !isAllowedClientId(input.clientId)) {
      return yield* new T4RelayAuthError({
        code: "invalid_request",
        description: "device_code and valid client_id are required.",
        httpStatus: 400,
      });
    }
    const now = yield* DateTime.now;
    const nowIso = DateTime.formatIso(now);
    const deviceCodeHash = yield* sha256Hex(input.deviceCode);
    const rows = yield* db
      .select()
      .from(t4RelayAuthDeviceCodes)
      .where(eq(t4RelayAuthDeviceCodes.deviceCodeHash, deviceCodeHash))
      .limit(1)
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to load device authorization.",
              httpStatus: 500,
            }),
        ),
      );
    const row = rows[0];
    if (!row || row.clientId !== input.clientId || row.consumedAt !== null) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Device code is invalid or already consumed.",
        httpStatus: 400,
      });
    }
    if (row.expiresAt <= nowIso) {
      return yield* new T4RelayAuthError({
        code: "expired_token",
        description: "Device code has expired.",
        httpStatus: 400,
      });
    }
    if (row.status === "denied") {
      yield* db
        .update(t4RelayAuthDeviceCodes)
        .set({ consumedAt: nowIso })
        .where(eq(t4RelayAuthDeviceCodes.id, row.id))
        .pipe(Effect.ignore);
      return yield* new T4RelayAuthError({
        code: "access_denied",
        description: "Device authorization was denied.",
        httpStatus: 400,
      });
    }
    if (row.status === "pending") {
      if (row.nextPollAt && row.nextPollAt > nowIso) {
        const nextInterval = row.intervalSeconds + DEVICE_CODE_SLOW_DOWN_INCREMENT_SECONDS;
        yield* db
          .update(t4RelayAuthDeviceCodes)
          .set({
            intervalSeconds: nextInterval,
            nextPollAt: DateTime.formatIso(DateTime.add(now, { seconds: nextInterval })),
          })
          .where(eq(t4RelayAuthDeviceCodes.id, row.id))
          .pipe(Effect.ignore);
        return yield* new T4RelayAuthError({
          code: "slow_down",
          description: "Polling too frequently; increase interval.",
          httpStatus: 400,
        });
      }
      yield* db
        .update(t4RelayAuthDeviceCodes)
        .set({
          nextPollAt: DateTime.formatIso(
            DateTime.add(now, { seconds: Math.max(1, row.intervalSeconds - 1) }),
          ),
        })
        .where(eq(t4RelayAuthDeviceCodes.id, row.id))
        .pipe(Effect.ignore);
      return yield* new T4RelayAuthError({
        code: "authorization_pending",
        description: "Waiting for user approval.",
        httpStatus: 400,
      });
    }

    if (row.status !== "approved" || !row.approvedUserId) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Device code is in an invalid state.",
        httpStatus: 400,
      });
    }

    const claimed = yield* db
      .update(t4RelayAuthDeviceCodes)
      .set({ consumedAt: nowIso })
      .where(and(eq(t4RelayAuthDeviceCodes.id, row.id), isNull(t4RelayAuthDeviceCodes.consumedAt)))
      .returning({ id: t4RelayAuthDeviceCodes.id })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to claim approved device code.",
              httpStatus: 500,
            }),
        ),
      );
    if (claimed.length === 0) {
      return yield* new T4RelayAuthError({
        code: "invalid_grant",
        description: "Device code was already redeemed.",
        httpStatus: 400,
      });
    }

    return yield* createSessionForUser({
      userId: row.approvedUserId,
      clientId: row.clientId,
      dpopJkt: input.dpopJkt ?? null,
      deviceLabel: row.deviceLabel,
    });
  });

  const revokeRefreshToken: T4RelayAuthService["Service"]["revokeRefreshToken"] = Effect.fn(
    "t4.auth.revokeRefreshToken",
  )(function* (input) {
    yield* requireEnabled();
    if (!input.token) return;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const tokenHash = yield* sha256Hex(input.token);
    yield* db
      .update(t4RelayAuthSessions)
      .set({ revokedAt: nowIso, revokedReason: "user_logout" })
      .where(
        and(
          or(
            eq(t4RelayAuthSessions.refreshHash, tokenHash),
            eq(t4RelayAuthSessions.previousHash, tokenHash),
          ),
          isNull(t4RelayAuthSessions.revokedAt),
        ),
      )
      .pipe(Effect.ignore);
  });

  const verifySessionAccessToken: T4RelayAuthService["Service"]["verifySessionAccessToken"] =
    Effect.fn("t4.auth.verifySessionAccessToken")(function* (token) {
      if (!authConfig.enabled) return null;
      const claims = yield* tokens.verifyAccessToken(token);
      if (!claims) return null;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const rows = yield* db
        .select({
          id: t4RelayAuthSessions.id,
          userId: t4RelayAuthSessions.userId,
          revokedAt: t4RelayAuthSessions.revokedAt,
          idleExpiresAt: t4RelayAuthSessions.idleExpiresAt,
          absoluteExpiresAt: t4RelayAuthSessions.absoluteExpiresAt,
        })
        .from(t4RelayAuthSessions)
        .where(eq(t4RelayAuthSessions.id, claims.sid))
        .limit(1)
        .pipe(Effect.orElseSucceed(() => []));
      const session = rows[0];
      if (
        !session ||
        session.userId !== claims.sub ||
        session.revokedAt !== null ||
        session.idleExpiresAt <= nowIso ||
        session.absoluteExpiresAt <= nowIso
      ) {
        return null;
      }
      if (
        relayConfig.allowedUserIds &&
        relayConfig.allowedUserIds.length > 0 &&
        !relayConfig.allowedUserIds.includes(claims.sub)
      ) {
        return null;
      }
      return {
        sub: claims.sub,
        sid: claims.sid,
        clientId: claims.client_id,
        dpopJkt: claims.cnf?.jkt ?? null,
      } satisfies VerifiedT4SessionPrincipal;
    });

  const listSessions: T4RelayAuthService["Service"]["listSessions"] = Effect.fn(
    "t4.auth.listSessions",
  )(function* (input) {
    yield* requireEnabled();
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const rows = yield* db
      .select()
      .from(t4RelayAuthSessions)
      .where(
        and(eq(t4RelayAuthSessions.userId, input.userId), isNull(t4RelayAuthSessions.revokedAt)),
      )
      .orderBy(desc(t4RelayAuthSessions.lastUsedAt))
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to list auth sessions.",
              httpStatus: 500,
            }),
        ),
      );
    return rows
      .filter((row) => row.idleExpiresAt > nowIso && row.absoluteExpiresAt > nowIso)
      .map((row): T4RelayAuthSessionRecord => ({
        id: row.id,
        clientId: row.clientId,
        deviceLabel: row.deviceLabel ?? null,
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt,
        idleExpiresAt: row.idleExpiresAt,
        absoluteExpiresAt: row.absoluteExpiresAt,
        current: row.id === input.currentSessionId,
      }));
  });

  const revokeSession: T4RelayAuthService["Service"]["revokeSession"] = Effect.fn(
    "t4.auth.revokeSession",
  )(function* (input) {
    yield* requireEnabled();
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated = yield* db
      .update(t4RelayAuthSessions)
      .set({ revokedAt: nowIso, revokedReason: "user_revoked_device" })
      .where(
        and(
          eq(t4RelayAuthSessions.id, input.sessionId),
          eq(t4RelayAuthSessions.userId, input.userId),
          isNull(t4RelayAuthSessions.revokedAt),
        ),
      )
      .returning({ id: t4RelayAuthSessions.id })
      .pipe(
        Effect.mapError(
          (cause) =>
            new T4RelayAuthError({
              cause,
              code: "internal_error",
              description: "Failed to revoke auth session.",
              httpStatus: 500,
            }),
        ),
      );
    return updated.length > 0;
  });

  const verifiedEmailDigests: T4RelayAuthService["Service"]["verifiedEmailDigests"] = Effect.fn(
    "t4.auth.verifiedEmailDigests",
  )(function* (userId) {
    const rows = yield* db
      .select({ verifiedEmailDigest: t4RelayAuthIdentities.verifiedEmailDigest })
      .from(t4RelayAuthIdentities)
      .where(
        and(
          eq(t4RelayAuthIdentities.userId, userId),
          eq(t4RelayAuthIdentities.emailVerified, true),
          isNull(t4RelayAuthIdentities.disabledAt),
        ),
      )
      .pipe(Effect.orElseSucceed(() => []));
    const digests: Array<string> = [];
    for (const row of rows) {
      if (row.verifiedEmailDigest) digests.push(row.verifiedEmailDigest);
    }
    return digests;
  });

  const pruneExpired: T4RelayAuthService["Service"]["pruneExpired"] = Effect.gen(function* () {
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const [flows, devices] = yield* Effect.all([
      db
        .delete(t4RelayAuthFlows)
        .where(lt(t4RelayAuthFlows.expiresAt, nowIso))
        .returning({ id: t4RelayAuthFlows.id })
        .pipe(Effect.orElseSucceed(() => [])),
      db
        .delete(t4RelayAuthDeviceCodes)
        .where(lt(t4RelayAuthDeviceCodes.expiresAt, nowIso))
        .returning({ id: t4RelayAuthDeviceCodes.id })
        .pipe(Effect.orElseSucceed(() => [])),
    ]);
    return flows.length + devices.length;
  });

  return T4RelayAuthService.of({
    isEnabled: authConfig.enabled,
    discoveryMetadata,
    startAuthorize,
    startDeviceVerifyGoogleFlow,
    handleGoogleCallback,
    completeWebConsent,
    completeDeviceConsent,
    exchangeAuthorizationCode,
    refreshSession,
    startDeviceAuthorization,
    pollDeviceToken,
    revokeRefreshToken,
    verifySessionAccessToken,
    getUserInfo: loadUserProfile,
    listSessions,
    revokeSession,
    verifiedEmailDigests,
    pruneExpired,
  });
});

export const layer = Layer.effect(T4RelayAuthService, make);

const disabledAuthError = new T4RelayAuthError({
  code: "disabled",
  description: "Relay Google authentication is disabled.",
  httpStatus: 404,
});

export const layerDisabled = Layer.succeed(T4RelayAuthService, {
  isEnabled: false,
  discoveryMetadata: Effect.fn("T4RelayAuthService.disabled.discoveryMetadata")(() =>
    Effect.fail(disabledAuthError),
  ),
  startAuthorize: Effect.fn("T4RelayAuthService.disabled.startAuthorize")(() =>
    Effect.fail(disabledAuthError),
  ),
  startDeviceVerifyGoogleFlow: Effect.fn("T4RelayAuthService.disabled.startDeviceVerifyGoogleFlow")(
    () => Effect.fail(disabledAuthError),
  ),
  handleGoogleCallback: Effect.fn("T4RelayAuthService.disabled.handleGoogleCallback")(() =>
    Effect.fail(disabledAuthError),
  ),
  completeWebConsent: Effect.fn("T4RelayAuthService.disabled.completeWebConsent")(() =>
    Effect.fail(disabledAuthError),
  ),
  completeDeviceConsent: Effect.fn("T4RelayAuthService.disabled.completeDeviceConsent")(() =>
    Effect.fail(disabledAuthError),
  ),
  exchangeAuthorizationCode: Effect.fn("T4RelayAuthService.disabled.exchangeAuthorizationCode")(
    () => Effect.fail(disabledAuthError),
  ),
  refreshSession: Effect.fn("T4RelayAuthService.disabled.refreshSession")(() =>
    Effect.fail(disabledAuthError),
  ),
  startDeviceAuthorization: Effect.fn("T4RelayAuthService.disabled.startDeviceAuthorization")(() =>
    Effect.fail(disabledAuthError),
  ),
  pollDeviceToken: Effect.fn("T4RelayAuthService.disabled.pollDeviceToken")(() =>
    Effect.fail(disabledAuthError),
  ),
  revokeRefreshToken: Effect.fn("T4RelayAuthService.disabled.revokeRefreshToken")(
    () => Effect.void,
  ),
  verifySessionAccessToken: Effect.fn("T4RelayAuthService.disabled.verifySessionAccessToken")(() =>
    Effect.succeed(null),
  ),
  getUserInfo: Effect.fn("T4RelayAuthService.disabled.getUserInfo")(() => Effect.succeed(null)),
  listSessions: Effect.fn("T4RelayAuthService.disabled.listSessions")(() => Effect.succeed([])),
  revokeSession: Effect.fn("T4RelayAuthService.disabled.revokeSession")(() =>
    Effect.succeed(false),
  ),
  verifiedEmailDigests: Effect.fn("T4RelayAuthService.disabled.verifiedEmailDigests")(() =>
    Effect.succeed([]),
  ),
  pruneExpired: Effect.succeed(0),
});
