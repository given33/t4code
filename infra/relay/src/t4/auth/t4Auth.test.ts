// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node crypto generates ephemeral Ed25519 test keys.
import * as NodeCrypto from "node:crypto";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  RelayApi,
  RelayClientAuth,
  RelayClientPrincipal,
  RelayMobileClientId,
} from "@t3tools/contracts/relay";
import { readUnverifiedJwtTyp, RELAY_T4_SESSION_TYP } from "@t3tools/shared/relayJwt";
import {
  T4_RELAY_AUTH_AUTHORIZE_PATH,
  T4_RELAY_AUTH_DEVICE_VERIFY_PATH,
  T4_RELAY_AUTH_DISCOVERY_PATH,
  T4_RELAY_AUTH_GOOGLE_CALLBACK_PATH,
  T4_RELAY_AUTH_SESSIONS_PATH,
  T4_RELAY_AUTH_TOKEN_PATH,
  T4_RELAY_AUTH_USERINFO_PATH,
} from "@t3tools/shared/t4RelayAuth";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { vi } from "vite-plus/test";

import * as CloudMintSigner from "../../auth/CloudMintSigner.ts";
import * as DpopProofs from "../../auth/DpopProofs.ts";
import * as IdentityProvider from "../../auth/IdentityProvider.ts";
import * as RelayTokens from "../../auth/RelayTokens.ts";
import * as RelayConfiguration from "../../Config.ts";
import * as ConnectorTokens from "../../environments/ManagedEndpointConnectorTokens.ts";
import * as RelayHttpApi from "../../http/Api.ts";
import { parseAllowedOriginsSet, parseLowercaseCsvSet, parseT4IdentityMap } from "./config.ts";
import { layerMemoryT4AuthRateLimiter, layerT4AuthRoutes, redactT4AuthUrl } from "./router.ts";
import { T4RelayAuthError, T4RelayAuthService } from "./service.ts";
import * as T4RelayAuthTokens from "./tokens.ts";

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(() => {
    throw new Error("Clerk should not be called for T4 session tokens");
  }),
  verifyToken: vi.fn(() => {
    throw new Error("Clerk verifyToken should not be called for T4 session tokens");
  }),
}));

const testKeyPair = NodeCrypto.generateKeyPairSync("ed25519", {
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

const googleOnlyRelayConfig: RelayConfiguration.RelayConfiguration["Service"] = {
  relayIssuer: "https://relay.t4.example",
  apns: null,
  clerkSecretKey: Redacted.make(""),
  clerkPublishableKey: "",
  clerkJwtAudience: "t3-code-relay",
  apnsDeliveryJobSigningSecret: Redacted.make("test-apns-secret"),
  cloudMintPrivateKey: Redacted.make(testKeyPair.privateKey),
  cloudMintPublicKey: testKeyPair.publicKey,
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
  managedEndpointConnectorTokenKey: Redacted.make(""),
};

describe("T4 Relay Auth config parsers and URL redaction", () => {
  it("parses identity map, allowed emails, and origins", () => {
    const map = parseT4IdentityMap("google:Alice@Example.com=user_2abc, bob@example.com=user_2xyz");
    expect(map.get("google:alice@example.com")).toBe("user_2abc");
    expect(map.get("google:bob@example.com")).toBe("user_2xyz");

    const emails = parseLowercaseCsvSet("Alice@Example.com, bob@example.com");
    expect(emails.has("alice@example.com")).toBe(true);
    expect(emails.has("bob@example.com")).toBe(true);

    const origins = parseAllowedOriginsSet(
      "https://app.example.com/foo, invalid, http://100.81.0.1:5733/",
    );
    expect(origins.has("https://app.example.com")).toBe(true);
    expect(origins.has("http://100.81.0.1:5733")).toBe(true);
    expect(origins.size).toBe(2);

    expect(redactT4AuthUrl("/v1/t4/auth/google/callback?code=secret&state=xyz")).toBe(
      "/v1/t4/auth/google/callback?[redacted]",
    );
    expect(redactT4AuthUrl("/v1/t4/auth/token")).toBe("/v1/t4/auth/token");
  });
});

it.effect("treats a missing or rotated connector key as a cache miss", () =>
  Effect.gen(function* () {
    const service = (secret: string) =>
      Effect.service(ConnectorTokens.ManagedEndpointConnectorTokens).pipe(
        Effect.provide(
          ConnectorTokens.layer.pipe(
            Layer.provide([
              RelayConfiguration.layer({
                ...googleOnlyRelayConfig,
                managedEndpointConnectorTokenKey: Redacted.make(secret),
              }),
              NodeCryptoLayer.layer,
            ]),
          ),
        ),
      );
    const disabled = yield* service(" ");
    expect((yield* disabled.seal("tunnel", "test-token"))._tag).toBe("None");
    const cache = yield* service(NodeCrypto.randomBytes(32).toString("hex"));
    const sealed = yield* cache.seal("tunnel", "test-token");
    if (sealed._tag === "None") throw new Error("Expected a sealed cache entry");
    expect(yield* cache.open("tunnel", sealed.value)).toMatchObject({ value: "test-token" });
    const rotated = yield* service(NodeCrypto.randomBytes(32).toString("hex"));
    expect((yield* rotated.open("tunnel", sealed.value))._tag).toBe("None");
  }),
);

describe("T4RelayAuthTokens", () => {
  const tokenLayer = T4RelayAuthTokens.layer.pipe(
    Layer.provideMerge(CloudMintSigner.layer),
    Layer.provideMerge(RelayConfiguration.layer(googleOnlyRelayConfig)),
    Layer.provideMerge(NodeCryptoLayer.layer),
  );

  it.effect("issues and verifies t4-relay-session+jwt with Ed25519 CloudMintSigner", () =>
    Effect.gen(function* () {
      const tokens = yield* T4RelayAuthTokens.T4RelayAuthTokens;
      const now = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
      const jwt = yield* tokens.issueAccessToken({
        userId: "user_2abc",
        sessionId: "t4s_1234",
        jti: "jti-1",
        clientId: "t4-mobile",
        dpopJkt: "thumb-1",
        issuedAtEpochSeconds: now,
        expiresAtEpochSeconds: now + 900,
      });

      expect(readUnverifiedJwtTyp(jwt)).toBe(RELAY_T4_SESSION_TYP);
      const verified = yield* tokens.verifyAccessToken(jwt);
      expect(verified).not.toBeNull();
      expect(verified?.sub).toBe("user_2abc");
      expect(verified?.sid).toBe("t4s_1234");
      expect(verified?.client_id).toBe("t4-mobile");
      expect(verified?.cnf?.jkt).toBe("thumb-1");
    }).pipe(Effect.provide(tokenLayer)),
  );
});

describe("Relay Api auth routing for T4 session JWTs", () => {
  const baseLayers = Layer.mergeAll(
    RelayConfiguration.layer(googleOnlyRelayConfig),
    NodeCryptoLayer.layer,
    CloudMintSigner.layer.pipe(
      Layer.provideMerge(RelayConfiguration.layer(googleOnlyRelayConfig)),
      Layer.provideMerge(NodeCryptoLayer.layer),
    ),
  );

  it.effect("authenticates clientBearer and exchanges DPoP tokens without touching Clerk", () =>
    Effect.gen(function* () {
      const t4Tokens = yield* T4RelayAuthTokens.T4RelayAuthTokens;
      const now = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
      const t4Jwt = yield* t4Tokens.issueAccessToken({
        userId: "user_2abc",
        sessionId: "t4s_active",
        jti: "jti-dpop",
        clientId: "t4-mobile",
        issuedAtEpochSeconds: now,
        expiresAtEpochSeconds: now + 900,
      });

      const mockT4Auth = Layer.succeed(T4RelayAuthService, {
        isEnabled: true,
        discoveryMetadata: Effect.fn("mock.discovery")(() =>
          Effect.succeed({
            version: 1 as const,
            mode: "relay-google" as const,
            issuer: "https://relay.t4.example",
            providers: ["google" as const],
            authorization_endpoint: "https://relay.t4.example/v1/t4/auth/authorize",
            token_endpoint: "https://relay.t4.example/v1/t4/auth/token",
            revocation_endpoint: "https://relay.t4.example/v1/t4/auth/revoke",
            userinfo_endpoint: "https://relay.t4.example/v1/t4/auth/userinfo",
            sessions_endpoint: "https://relay.t4.example/v1/t4/auth/sessions",
            device_authorization_endpoint: "https://relay.t4.example/v1/t4/auth/device",
            clerk_fallback_enabled: false,
          }),
        ),
        startAuthorize: Effect.fn("mock.startAuthorize")(() =>
          Effect.succeed({
            googleAuthorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?state=flow-1",
            browserBindingToken: "binding-token-1",
            secureCookie: true,
          }),
        ),
        startDeviceVerifyGoogleFlow: Effect.fn("mock.startDeviceVerify")(() =>
          Effect.fail(
            new T4RelayAuthError({ code: "disabled", description: "unused", httpStatus: 404 }),
          ),
        ),
        handleGoogleCallback: Effect.fn("mock.callback")(() =>
          Effect.succeed({
            _tag: "WebConsent" as const,
            flowId: "flow-consent-1",
            consentToken: "consent-token-1",
            targetOrigin: "https://app.example.com",
            email: "alice@example.com",
          }),
        ),
        completeWebConsent: Effect.fn("mock.webConsent")(() =>
          Effect.fail(
            new T4RelayAuthError({ code: "disabled", description: "unused", httpStatus: 404 }),
          ),
        ),
        completeDeviceConsent: Effect.fn("mock.deviceConsent")(() =>
          Effect.fail(
            new T4RelayAuthError({ code: "disabled", description: "unused", httpStatus: 404 }),
          ),
        ),
        exchangeAuthorizationCode: Effect.fn("mock.exchangeCode")(() =>
          Effect.succeed({
            access_token: t4Jwt,
            token_type: "Bearer" as const,
            expires_in: 900,
            refresh_token: "t4rt_test",
            refresh_token_expires_in: 86_400 * 180,
            session_id: "t4s_active",
            user: {
              id: "user_2abc",
              email: "alice@example.com",
              name: "Alice",
              picture: null,
            },
          }),
        ),
        refreshSession: Effect.fn("mock.refresh")(() =>
          Effect.succeed({
            access_token: t4Jwt,
            token_type: "Bearer" as const,
            expires_in: 900,
            refresh_token: "t4rt_rotated",
            session_id: "t4s_active",
          }),
        ),
        startDeviceAuthorization: Effect.fn("mock.startDevice")(() =>
          Effect.fail(
            new T4RelayAuthError({ code: "disabled", description: "unused", httpStatus: 404 }),
          ),
        ),
        pollDeviceToken: Effect.fn("mock.pollDevice")(() =>
          Effect.fail(
            new T4RelayAuthError({
              code: "authorization_pending",
              description: "Waiting for approval.",
              httpStatus: 400,
            }),
          ),
        ),
        revokeRefreshToken: Effect.fn("mock.revoke")(() => Effect.void),
        verifySessionAccessToken: Effect.fn("mock.verify")((token) =>
          Effect.succeed(
            token === t4Jwt
              ? {
                  sub: "user_2abc",
                  sid: "t4s_active",
                  clientId: "t4-mobile",
                  dpopJkt: null,
                }
              : null,
          ),
        ),
        getUserInfo: Effect.fn("mock.userinfo")(() =>
          Effect.succeed({
            id: "user_2abc",
            email: "alice@example.com",
            name: "Alice",
            picture: null,
          }),
        ),
        listSessions: Effect.fn("mock.listSessions")(({ currentSessionId }) =>
          Effect.succeed([
            {
              id: currentSessionId,
              clientId: "t4-mobile",
              deviceLabel: "iPhone",
              createdAt: "2026-12-07T00:00:00.000Z",
              lastUsedAt: "2026-12-07T01:00:00.000Z",
              idleExpiresAt: "2027-06-05T00:00:00.000Z",
              absoluteExpiresAt: "2027-12-07T00:00:00.000Z",
              current: true,
            },
          ]),
        ),
        revokeSession: Effect.fn("mock.revokeSession")(() => Effect.succeed(true)),
        verifiedEmailDigests: Effect.fn("mock.digests")(() => Effect.succeed([])),
        pruneExpired: Effect.succeed(0),
      });

      // 1. Verify layerClientAuth + layerTokenApi + layerT4AuthRoutes end-to-end via HttpRouter.
      const relayTokensLayer = RelayTokens.layer.pipe(Layer.provideMerge(baseLayers));
      const dpopReplayMock = Layer.succeed(DpopProofs.DpopProofReplay, {
        verify: Effect.fn("mock.dpop.verify")(() =>
          Effect.succeed({
            thumbprint: "test-dpop-thumbprint",
            jti: "test-dpop-jti",
            iat: 0,
            expiresAt: DateTime.makeUnsafe("2099-01-01T00:00:00.000Z"),
          }),
        ),
        spend: Effect.fn("mock.dpop.spend")(() => Effect.void),
        verifyAndConsume: Effect.fn("mock.dpop.verifyAndConsume")(() =>
          Effect.succeed("test-dpop-thumbprint"),
        ),
        consume: Effect.fn("mock.dpop.consume")(() => Effect.succeed(true)),
        pruneExpired: Effect.void,
      });
      const identityProviderLayer = IdentityProvider.layerClerk.pipe(Layer.provide(baseLayers));
      const tokenHandlers = RelayHttpApi.layerTokenApi.pipe(
        HttpRouter.provideRequest(RelayConfiguration.layer(googleOnlyRelayConfig)),
        Layer.provide(
          Layer.mergeAll(
            baseLayers,
            relayTokensLayer,
            dpopReplayMock,
            mockT4Auth,
            identityProviderLayer,
          ),
        ),
      );
      const clientAuthProbeRoute = HttpRouter.add(
        "GET",
        "/v1/test-client-bearer",
        Effect.gen(function* () {
          const clientAuth = yield* RelayClientAuth;
          return yield* clientAuth.clientBearer(
            Effect.map(RelayClientPrincipal, (p) => HttpServerResponse.text(p.userId)),
            {
              credential: Redacted.make(t4Jwt),
              endpoint: null as never,
              group: null as never,
            },
          );
        }),
      ).pipe(
        HttpRouter.provideRequest(
          RelayHttpApi.layerClientAuth.pipe(
            Layer.provide(Layer.mergeAll(baseLayers, mockT4Auth, identityProviderLayer)),
          ),
        ),
      );
      const routesLayer = Layer.mergeAll(
        HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.token)).pipe(
          Layer.provide(tokenHandlers),
        ),
        layerT4AuthRoutes.pipe(
          HttpRouter.provideRequest(Layer.mergeAll(mockT4Auth, layerMemoryT4AuthRateLimiter)),
        ),
        clientAuthProbeRoute,
      ).pipe(
        Layer.provide(
          Layer.mergeAll(
            HttpServer.layerServices,
            FetchHttpClient.layer,
            Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
          ),
        ),
      );

      const app = yield* Effect.acquireRelease(
        Effect.sync(() => HttpRouter.toWebHandler(routesLayer, { disableLogger: true })),
        (handler) => Effect.promise(() => handler.dispose()),
      );

      // 1a. clientBearer verifies T4 session JWT without calling Clerk
      const bearerRes = yield* Effect.promise(() =>
        app.handler(new Request("https://relay.t4.example/v1/test-client-bearer")),
      );
      expect(bearerRes.status).toBe(200);
      expect(yield* Effect.promise(() => bearerRes.text())).toBe("user_2abc");

      // 2a. Discovery endpoint
      const discoveryRes = yield* Effect.promise(() =>
        app.handler(new Request(`https://relay.t4.example${T4_RELAY_AUTH_DISCOVERY_PATH}`)),
      );
      expect(discoveryRes.status).toBe(200);
      const discoveryBody = (yield* Effect.promise(() => discoveryRes.json())) as {
        mode: string;
        issuer: string;
      };
      expect(discoveryBody.mode).toBe("relay-google");
      expect(discoveryBody.issuer).toBe("https://relay.t4.example");

      // 2b. Authorize endpoint sets __Host-t4_auth_flow cookie and redirects to Google
      const authRes = yield* Effect.promise(() =>
        app.handler(
          new Request(
            `https://relay.t4.example${T4_RELAY_AUTH_AUTHORIZE_PATH}?client_id=t4-mobile&redirect_uri=${encodeURIComponent("t4code://auth/callback")}&state=state123456&code_challenge=challenge_12345678901234567890123456789012&code_challenge_method=S256`,
          ),
        ),
      );
      expect(authRes.status).toBe(302);
      expect(authRes.headers.get("location")).toContain("accounts.google.com");
      expect(authRes.headers.get("set-cookie")).toContain("__Host-t4_auth_flow=");

      // 2b2. Device verify & Web consent HTML allow their cross-origin 302 form redirect targets in CSP
      const deviceVerifyPageRes = yield* Effect.promise(() =>
        app.handler(
          new Request(
            `https://relay.t4.example${T4_RELAY_AUTH_DEVICE_VERIFY_PATH}?user_code=ABCD-EFGH`,
          ),
        ),
      );
      expect(deviceVerifyPageRes.status).toBe(200);
      expect(deviceVerifyPageRes.headers.get("content-security-policy")).toContain(
        "form-action 'self' https://accounts.google.com;",
      );

      const webConsentPageRes = yield* Effect.promise(() =>
        app.handler(
          new Request(
            `https://relay.t4.example${T4_RELAY_AUTH_GOOGLE_CALLBACK_PATH}?state=flow-consent-1&code=google-code`,
          ),
        ),
      );
      expect(webConsentPageRes.status).toBe(200);
      expect(webConsentPageRes.headers.get("content-security-policy")).toContain(
        "form-action 'self' https://app.example.com;",
      );

      // 2c. Token endpoint (authorization_code & device_code pending)
      const tokenRes = yield* Effect.promise(() =>
        app.handler(
          new Request(`https://relay.t4.example${T4_RELAY_AUTH_TOKEN_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              client_id: "t4-mobile",
              code: "t4ac_123",
              redirect_uri: "t4code://auth/callback",
              code_verifier: "verifier-123",
            }).toString(),
          }),
        ),
      );
      expect(tokenRes.status).toBe(200);
      expect(tokenRes.headers.get("cache-control")).toBe("no-store");

      const devicePollRes = yield* Effect.promise(() =>
        app.handler(
          new Request(`https://relay.t4.example${T4_RELAY_AUTH_TOKEN_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "urn:ietf:params:oauth:grant-type:device_code",
              client_id: "t4-cli",
              device_code: "t4dev_123",
            }).toString(),
          }),
        ),
      );
      expect(devicePollRes.status).toBe(400);
      expect(yield* Effect.promise(() => devicePollRes.json())).toEqual({
        error: "authorization_pending",
        error_description: "Waiting for approval.",
      });

      // 2d. Userinfo & sessions endpoints
      const userinfoRes = yield* Effect.promise(() =>
        app.handler(
          new Request(`https://relay.t4.example${T4_RELAY_AUTH_USERINFO_PATH}`, {
            headers: { authorization: `Bearer ${t4Jwt}` },
          }),
        ),
      );
      expect(userinfoRes.status).toBe(200);
      const userinfo = (yield* Effect.promise(() => userinfoRes.json())) as {
        id: string;
        email: string;
      };
      expect(userinfo.id).toBe("user_2abc");
      expect(userinfo.email).toBe("alice@example.com");

      const sessionsRes = yield* Effect.promise(() =>
        app.handler(
          new Request(`https://relay.t4.example${T4_RELAY_AUTH_SESSIONS_PATH}`, {
            headers: { authorization: `Bearer ${t4Jwt}` },
          }),
        ),
      );
      expect(sessionsRes.status).toBe(200);
      const sessionsBody = (yield* Effect.promise(() => sessionsRes.json())) as {
        sessions: ReadonlyArray<{ id: string; current: boolean }>;
      };
      expect(sessionsBody.sessions).toHaveLength(1);
      expect(sessionsBody.sessions[0]?.current).toBe(true);

      // 2e. DPoP token exchange using T4 session JWT as subject_token (RFC 8693 form-encoded)
      const dpopRes = yield* Effect.promise(() =>
        app.handler(
          new Request("https://relay.t4.example/v1/client/dpop-token", {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              dpop: "mock-dpop-proof",
            },
            body: new URLSearchParams({
              grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
              client_id: RelayMobileClientId,
              subject_token: t4Jwt,
              subject_token_type: "urn:ietf:params:oauth:token-type:jwt",
              requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
              resource: "https://relay.t4.example",
              scope: "environment:connect environment:status",
            }).toString(),
          }),
        ),
      );
      expect(dpopRes.status).toBe(200);
      const dpopBody = (yield* Effect.promise(() => dpopRes.json())) as {
        token_type: string;
        access_token: string;
      };
      expect(dpopBody.token_type).toBe("DPoP");
      expect(dpopBody.access_token.length).toBeGreaterThan(20);
    }).pipe(
      Effect.scoped,
      Effect.provide(T4RelayAuthTokens.layer.pipe(Layer.provideMerge(baseLayers))),
    ),
  );
});
