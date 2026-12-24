import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ORCHESTRATION_PROTOCOL_VERSION, type ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { type RelayEnvironmentConnectResponse } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ManagedRelay from "../relay/managedRelay.ts";
import * as RpcHttp from "../rpc/http.ts";
import * as ClientCapabilities from "../platform/capabilities.ts";
import * as RemoteEnvironmentAuthorization from "./service.ts";
import * as TokenStore from "./tokenStore.ts";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCredential,
  DpopConnectionCredential,
  TailnetConnectionCredential,
} from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import { BearerConnectionTarget } from "../connection/model.ts";
import * as ConnectionProfileStore from "../connection/profileStore.ts";
import * as ConnectionResolver from "../connection/resolver.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const ENDPOINT = {
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
  providerKind: "cloudflare_tunnel" as const,
};
const DESCRIPTOR = {
  environmentId: ENVIRONMENT_ID,
  label: "Remote environment",
  platform: {
    os: "linux",
    arch: "x64",
  },
  serverVersion: "0.0.0-test",
  capabilities: {
    repositoryIdentity: true,
  },
};
const BOOTSTRAP: RelayEnvironmentConnectResponse = {
  environmentId: ENVIRONMENT_ID,
  endpoint: ENDPOINT,
  credential: "relay-bootstrap",
  expiresAt: "2026-06-06T01:00:00.000Z",
};

type RecordedResponse = Response | ((init: RequestInit) => Response | Promise<Response>);

function recordedFetch(responses: ReadonlyArray<RecordedResponse>, descriptor?: object) {
  const calls: Array<readonly [RequestInfo | URL, RequestInit]> = [];
  let responseIndex = 0;
  const fetchFn = ((input, init) => {
    calls.push([input, init ?? {}]);
    if (descriptor !== undefined && String(input).endsWith("/.well-known/t3/environment")) {
      return Promise.resolve(Response.json(descriptor));
    }
    const response = responses[responseIndex++];
    return response === undefined
      ? Promise.reject(new Error(`Unexpected fetch call to ${String(input)}`))
      : Promise.resolve(typeof response === "function" ? response(init ?? {}) : response);
  }) satisfies typeof fetch;
  return { calls, fetchFn };
}

const websocketTicket = (ticket: string) =>
  Response.json({
    ticket,
    expiresAt: "2026-06-06T01:00:00.000Z",
  });

const accessToken = (token: string, scope = AuthStandardClientScopes.join(" ")) =>
  Response.json({
    access_token: token,
    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
    token_type: "DPoP",
    expires_in: 3_600,
    scope,
  });

const authInvalid = () =>
  Response.json(
    {
      _tag: "EnvironmentAuthInvalidError",
      code: "auth_invalid",
      reason: "invalid_credential",
      traceId: "trace-auth-invalid",
    },
    { status: 401 },
  );

const persistedToken = (
  input: {
    readonly environmentId?: EnvironmentId;
    readonly accessToken?: string;
    readonly expiresAtEpochMs?: number;
    readonly dpopThumbprint?: string;
  } = {},
) =>
  new TokenStore.RemoteDpopAccessToken({
    environmentId: input.environmentId ?? ENVIRONMENT_ID,
    accountId: "account-1",
    label: DESCRIPTOR.label,
    endpoint: ENDPOINT,
    accessToken: input.accessToken ?? "cached-access-token",
    expiresAtEpochMs: input.expiresAtEpochMs ?? Number.MAX_SAFE_INTEGER,
    dpopThumbprint: input.dpopThumbprint ?? "thumbprint-1",
  });

const PINNED = "http://100.88.1.2:3773/";
const SERVE = {
  httpBaseUrl: "https://studio.tail1234.ts.net/",
  wsBaseUrl: "wss://studio.tail1234.ts.net/",
};
const tailnetSession = (accessToken: string, expiresAtEpochMs: number) =>
  new TailnetConnectionCredential({
    signInBaseUrl: PINNED,
    accessToken,
    expiresAtEpochMs,
    dpopThumbprint: "thumbprint-1",
  });
const tailnetGrant = () =>
  Response.json({ credential: "tailnet-grant", expiresAt: "2026-06-06T00:02:00.000Z" });
const requestedUrls = (calls: ReadonlyArray<readonly [RequestInfo | URL, RequestInit]>) =>
  calls.map(([url]) => String(url));

const makeHarness = Effect.fn("TestRemoteAuthorization.makeHarness")(function* (input: {
  readonly initialToken?: TokenStore.RemoteDpopAccessToken;
  readonly responses: ReadonlyArray<RecordedResponse>;
  /** Answers every descriptor read, so one that runs beside a ticket does not shift `responses`. */
  readonly descriptor?: object;
  readonly bootstrap?: RelayEnvironmentConnectResponse;
  readonly beforeBootstrap?: Effect.Effect<void, ManagedRelay.ManagedRelayClientError>;
  readonly beforePut?: Effect.Effect<void>;
  readonly beforeCredentialPut?: Effect.Effect<void>;
  readonly clerkToken?: ClientCapabilities.CloudSession["Service"]["clerkToken"];
  readonly awaitLoaded?: Effect.Effect<void>;
  readonly credentials?: ReadonlyArray<readonly [string, ConnectionCredential]>;
  readonly surface?: "desktop" | "mobile";
  readonly directWebSocketHeaders?: boolean;
}) {
  const tokens = yield* Ref.make(
    new Map(
      input.initialToken === undefined
        ? []
        : [[input.initialToken.environmentId, input.initialToken]],
    ),
  );
  const bootstrapCalls = yield* Ref.make(0);
  const relayInputs = yield* Ref.make<
    ReadonlyArray<Parameters<ManagedRelay.ManagedRelayClient["Service"]["connectEnvironment"]>[0]>
  >([]);
  const session = yield* Ref.make<Option.Option<ClientCapabilities.CloudSessionIdentity>>(
    Option.some({ accountId: "account-1" }),
  );
  const loadError = yield* Ref.make(false);
  const signedOut = yield* Ref.make(false);
  const thumbprint = yield* Ref.make("thumbprint-1");
  const tokenReads = yield* Queue.unbounded<EnvironmentId>();
  const proofInputs = yield* Ref.make<
    ReadonlyArray<{
      readonly method: string;
      readonly url: string;
      readonly accessToken?: string;
    }>
  >([]);
  const fetch = recordedFetch(input.responses, input.descriptor);
  const credentials = yield* Ref.make(
    new Map<string, ConnectionCredential>(input.credentials ?? []),
  );

  const tokenStore = TokenStore.RemoteDpopAccessTokenStore.of({
    get: (environmentId) =>
      Ref.get(tokens).pipe(
        Effect.map((current) => Option.fromUndefinedOr(current.get(environmentId))),
        Effect.tap(() => Queue.offer(tokenReads, environmentId)),
      ),
    put: (token) =>
      (input.beforePut ?? Effect.void).pipe(
        Effect.andThen(
          Ref.update(tokens, (current) => {
            const next = new Map(current);
            next.set(token.environmentId, token);
            return next;
          }),
        ),
      ),
    remove: (environmentId) =>
      Ref.update(tokens, (current) => {
        const next = new Map(current);
        next.delete(environmentId);
        return next;
      }),
  });
  const signer = ManagedRelay.ManagedRelayDpopSigner.of({
    thumbprint: Ref.get(thumbprint),
    createProof: (proofInput) =>
      Ref.update(proofInputs, (current) => [...current, proofInput]).pipe(
        Effect.as(`proof:${proofInput.url}`),
      ),
  });
  const unexpected = () => Effect.die("Unexpected relay request");
  const relay = ManagedRelay.ManagedRelayClient.of({
    relayUrl: "https://relay.example.test",
    listEnvironments: unexpected,
    listDevices: unexpected,
    createEnvironmentLinkChallenge: unexpected,
    linkEnvironment: unexpected,
    unlinkEnvironment: unexpected,
    getT3ChatLink: unexpected,
    createT3ChatLinkRequest: unexpected,
    unlinkT3Chat: unexpected,
    listHostRequests: unexpected,
    approveHostRequest: unexpected,
    rejectHostRequest: unexpected,
    getEnvironmentStatus: unexpected,
    connectEnvironment: (request) =>
      Effect.gen(function* () {
        yield* Ref.update(bootstrapCalls, (count) => count + 1);
        yield* Ref.update(relayInputs, (current) => [...current, request]);
        yield* input.beforeBootstrap ?? Effect.void;
        return input.bootstrap ?? BOOTSTRAP;
      }),
    registerDevice: unexpected,
    unregisterDevice: unexpected,
    registerLiveActivity: unexpected,
    getAgentActivitySnapshot: unexpected,
    resetTokenCache: Effect.void,
  });
  const authLayer =
    input.directWebSocketHeaders === true
      ? RemoteEnvironmentAuthorization.layerWithOptions({ directWebSocketHeaders: true })
      : RemoteEnvironmentAuthorization.layerWithOptions();
  const layer = authLayer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        RpcHttp.layerRemoteHttpClient(fetch.fetchFn),
        Layer.succeed(ManagedRelay.ManagedRelayDpopSigner, signer),
        Layer.succeed(ManagedRelay.ManagedRelayClient, relay),
        Layer.succeed(ClientCapabilities.CloudSession, {
          identity: Ref.get(session),
          clerkToken: input.clerkToken ?? Effect.succeed("clerk-session"),
          loadError: Ref.get(loadError),
          signedOut: Ref.get(signedOut),
          ...(input.awaitLoaded ? { awaitLoaded: input.awaitLoaded } : {}),
        }),
        Layer.succeed(ClientCapabilities.RelayDeviceIdentity, {
          deviceId: Effect.succeedSome("device-1"),
        }),
        Layer.succeed(TokenStore.RemoteDpopAccessTokenStore, tokenStore),
        Layer.succeed(ConnectionCredentialStore.ConnectionCredentialStore, {
          get: (connectionId) =>
            Ref.get(credentials).pipe(
              Effect.map((current) => Option.fromUndefinedOr(current.get(connectionId))),
            ),
          put: (connectionId, credential) =>
            (input.beforeCredentialPut ?? Effect.void).pipe(
              Effect.andThen(
                Ref.update(credentials, (current) =>
                  new Map(current).set(connectionId, credential),
                ),
              ),
            ),
          remove: (connectionId) =>
            Ref.update(credentials, (current) => {
              const next = new Map(current);
              next.delete(connectionId);
              return next;
            }),
        }),
        Layer.succeed(
          ClientCapabilities.ClientPresentation,
          ClientCapabilities.ClientPresentation.of({
            metadata: {
              label: "T3 Code Test",
              deviceType: "mobile",
              os: "test",
              ...(input.surface === undefined ? {} : { surface: input.surface }),
            },
          }),
        ),
      ),
    ),
  );
  return {
    layer,
    credentials,
    tokens,
    bootstrapCalls,
    proofInputs,
    fetch,
    relayInputs,
    session,
    loadError,
    signedOut,
    thumbprint,
    tokenReads,
  };
});

const requestsTo = (harness: Effect.Success<ReturnType<typeof makeHarness>>, path: string) =>
  harness.fetch.calls.filter(([url]) => String(url).endsWith(path)).length;

const prepareDirectBearer = Effect.fn("TestRemoteAuthorization.prepareDirectBearer")(function* (
  harness: Effect.Success<ReturnType<typeof makeHarness>>,
  times: number,
) {
  const target = new BearerConnectionTarget({
    environmentId: ENVIRONMENT_ID,
    label: DESCRIPTOR.label,
    connectionId: "direct-1",
  });
  const entry = {
    target,
    profile: Option.some(
      new BearerConnectionProfile({
        connectionId: target.connectionId,
        environmentId: ENVIRONMENT_ID,
        label: target.label,
        httpBaseUrl: ENDPOINT.httpBaseUrl,
        wsBaseUrl: ENDPOINT.wsBaseUrl,
      }),
    ),
    enabled: true,
  };
  const unused = () => Effect.die("unused");
  const layer = ConnectionResolver.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        harness.layer,
        Layer.succeed(ConnectionProfileStore.ConnectionProfileStore, {
          get: () => Effect.succeed(entry.profile),
          put: unused,
          remove: unused,
        }),
        Layer.succeed(ConnectionCredentialStore.ConnectionCredentialStore, {
          get: () => Effect.succeedSome(new BearerConnectionCredential({ token: "bearer-token" })),
          put: unused,
          remove: unused,
        }),
        Layer.succeed(ClientCapabilities.PrimaryEnvironmentAuth, {
          bearerToken: Effect.succeedNone,
        }),
        Layer.succeed(ClientCapabilities.SshEnvironmentGateway, {
          provision: unused,
          prepare: unused,
          disconnect: unused,
        }),
      ),
    ),
  );
  const resolver = yield* ConnectionResolver.ConnectionResolver.pipe(Effect.provide(layer));
  return yield* Effect.forEach(Array.from({ length: times }), () =>
    resolver.prepare(entry).pipe(Effect.result),
  );
});

describe("RemoteEnvironmentAuthorization", () => {
  it.effect("renews another direct host while the first host is unresponsive", () =>
    Effect.gen(function* () {
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<Response>();
      const first = { connectionId: "direct-1", httpBaseUrl: ENDPOINT.httpBaseUrl };
      const second = { connectionId: "direct-2", httpBaseUrl: "https://other.example.test" };
      const harness = yield* makeHarness({
        responses: [
          () => {
            started.resolve();
            return release.promise;
          },
          () => accessToken("renewed-second-token"),
        ],
        credentials: [first, second].map(({ connectionId }) => [
          connectionId,
          new DpopConnectionCredential({ accessToken: connectionId, expiresAtEpochMs: 0 }),
        ]),
      });

      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const pending = yield* remote.authorizeDirectDpopHttp(first).pipe(Effect.forkScoped);
        yield* Effect.promise(() => started.promise);
        const healthy = yield* remote
          .authorizeDirectDpopHttp(second)
          .pipe(Effect.timeoutOption("1 second"), Effect.forkScoped);
        yield* TestClock.adjust("1 second");
        expect(yield* Fiber.join(healthy)).toMatchObject({
          _tag: "Some",
          value: { accessToken: "renewed-second-token" },
        });
        release.resolve(accessToken("renewed-first-token"));
        expect((yield* Fiber.join(pending)).accessToken).toBe("renewed-first-token");
      }).pipe(Effect.scoped, Effect.provide(Layer.merge(harness.layer, TestClock.layer())));
    }),
  );

  it.effect("validates a fresh bearer descriptor while issuing fresh websocket tickets", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        responses: [
          Response.json(DESCRIPTOR),
          websocketTicket("first-ticket"),
          Response.json(DESCRIPTOR),
          websocketTicket("second-ticket"),
        ],
      });

      const [first, second] = yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const authorize = () =>
          remote.authorizeBearer({
            expectedEnvironmentId: ENVIRONMENT_ID,
            httpBaseUrl: ENDPOINT.httpBaseUrl,
            wsBaseUrl: ENDPOINT.wsBaseUrl,
            bearerToken: "bearer-token",
            connectionMethod: "direct",
          });
        return [yield* authorize(), yield* authorize()] as const;
      }).pipe(Effect.provide(harness.layer));

      expect(first.socketUrl).toContain("wsTicket=first-ticket");
      expect(second.socketUrl).toContain("wsTicket=second-ticket");
      expect(
        harness.fetch.calls.filter(([url]) => String(url).endsWith("/.well-known/t3/environment")),
      ).toHaveLength(2);
      expect(
        harness.fetch.calls.filter(([url]) =>
          String(url).endsWith("/api/auth/websocket-ticket/rpc"),
        ),
      ).toHaveLength(2);
    }),
  );

  it.effect("reports a failed ticket request on a learned direct address as a direct failure", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        initialToken: persistedToken({ accessToken: "cached-access-token" }),
        responses: [
          Response.json(DESCRIPTOR),
          async () => {
            throw new TypeError("fetch failed");
          },
        ],
      });

      const error = yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        return yield* remote
          .authorizeDpop({
            expectedEnvironmentId: ENVIRONMENT_ID,
            directEndpoint: {
              httpBaseUrl: "http://192.168.1.10:3773/",
              wsBaseUrl: "ws://192.168.1.10:3773/",
            },
          })
          .pipe(Effect.flip);
      }).pipe(Effect.provide(harness.layer));

      expect(error).toMatchObject({ hop: "server", via: "direct" });
      expect(error.detail).not.toContain("T4 Connect");
    }),
  );

  it.effect("removes a newly refreshed token when websocket ticket authorization fails", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        responses: [
          Response.json(DESCRIPTOR),
          accessToken("unusable-access-token"),
          new Response("endpoint unavailable", { status: 503 }),
        ],
      });

      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        return yield* remote.authorizeDpop({
          expectedEnvironmentId: ENVIRONMENT_ID,
        });
      }).pipe(Effect.provide(harness.layer), Effect.flip);

      expect((yield* Ref.get(harness.tokens)).has(ENVIRONMENT_ID)).toBe(false);
      expect(yield* Ref.get(harness.bootstrapCalls)).toBe(1);
      expect(harness.fetch.calls).toHaveLength(3);
    }),
  );

  it.effect("waits for the cloud session to load on launch instead of failing", () =>
    Effect.gen(function* () {
      const waiting = yield* Deferred.make<void>();
      const loaded = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        responses: [Response.json(DESCRIPTOR), accessToken("loaded-token")],
        awaitLoaded: Deferred.succeed(waiting, undefined).pipe(
          Effect.andThen(Deferred.await(loaded)),
        ),
      });
      yield* Ref.set(harness.session, Option.none());
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const pending = yield* remote
          .authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID })
          .pipe(Effect.forkChild);
        yield* Deferred.await(waiting);
        yield* Ref.set(harness.session, Option.some({ accountId: "account-1" }));
        yield* Deferred.succeed(loaded, undefined);
        const authorized = yield* Fiber.join(pending);
        expect(authorized.httpAuthorization.accessToken).toBe("loaded-token");
      }).pipe(Effect.provide(Layer.merge(harness.layer, TestClock.layer())));
    }),
  );

  it.effect("bounds each cloud session wait and still waits on later resumes", () =>
    Effect.gen(function* () {
      const resumed = yield* Deferred.make<void>();
      let calls = 0;
      const harness = yield* makeHarness({
        responses: [Response.json(DESCRIPTOR), accessToken("resumed-token")],
        awaitLoaded: Effect.suspend(() => {
          calls += 1;
          return calls === 1 ? Effect.never : Deferred.await(resumed);
        }),
      });
      yield* Ref.set(harness.session, Option.none());
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const first = yield* remote
          .authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID })
          .pipe(Effect.flip, Effect.forkChild);
        yield* TestClock.adjust("10 seconds");
        expect(yield* Fiber.join(first)).toMatchObject({ reason: "session-pending" });

        // After the initial window has passed (e.g. foreground resume), a new call still waits.
        const second = yield* remote
          .authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID })
          .pipe(Effect.forkChild);
        yield* TestClock.adjust("2 seconds");
        yield* Ref.set(harness.session, Option.some({ accountId: "account-1" }));
        yield* Deferred.succeed(resumed, undefined);
        const authorized = yield* Fiber.join(second);
        expect(authorized.httpAuthorization.accessToken).toBe("resumed-token");
      }).pipe(Effect.provide(Layer.merge(harness.layer, TestClock.layer())));
      expect(yield* Ref.get(harness.bootstrapCalls)).toBe(1);
    }),
  );

  it.effect("surfaces session-load-failed when cloud sign-in failed to load", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        responses: [Response.json(DESCRIPTOR), accessToken("recovered-token")],
      });
      yield* Ref.set(harness.session, Option.none());
      yield* Ref.set(harness.loadError, true);
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const failed = yield* remote
          .authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID })
          .pipe(Effect.flip);
        expect(failed).toMatchObject({
          _tag: "ConnectionTransientError",
          reason: "session-load-failed",
        });
        yield* Ref.set(harness.loadError, false);
        yield* Ref.set(harness.session, Option.some({ accountId: "account-1" }));
        const recovered = yield* remote.authorizeDpopHttp({
          expectedEnvironmentId: ENVIRONMENT_ID,
        });
        expect(recovered.httpAuthorization.accessToken).toBe("recovered-token");
      }).pipe(Effect.provide(harness.layer));
      expect(yield* Ref.get(harness.bootstrapCalls)).toBe(1);
    }),
  );

  it.effect("blocks with signed_out when cloud auth confirms the user is signed out", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        responses: [Response.json(DESCRIPTOR), accessToken("reauthenticated-token")],
      });
      yield* Ref.set(harness.session, Option.none());
      yield* Ref.set(harness.signedOut, true);
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const blocked = yield* remote
          .authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID })
          .pipe(Effect.flip);
        expect(blocked).toMatchObject({
          _tag: "ConnectionBlockedError",
          reason: "authentication",
          hop: "device",
          via: "relay",
          failureCause: "signed_out",
        });

        yield* Ref.set(harness.signedOut, false);
        yield* Ref.set(harness.session, Option.some({ accountId: "account-1" }));
        const recovered = yield* remote.authorizeDpopHttp({
          expectedEnvironmentId: ENVIRONMENT_ID,
        });
        expect(recovered.httpAuthorization.accessToken).toBe("reauthenticated-token");
      }).pipe(Effect.provide(harness.layer));
      expect(yield* Ref.get(harness.bootstrapCalls)).toBe(1);
    }),
  );

  it.effect("removes an obsolete credential if logout overlaps the persistent write", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        beforePut: Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        ),
        responses: [Response.json(DESCRIPTOR), accessToken("obsolete-token")],
      });
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const pending = yield* remote
          .authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID })
          .pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(started);
        yield* Ref.set(harness.session, Option.none());
        yield* Deferred.succeed(release, undefined);
        expect(yield* Fiber.join(pending)).toMatchObject({
          _tag: "ConnectionBlockedError",
          reason: "authentication",
        });
      }).pipe(Effect.provide(harness.layer));
      expect((yield* Ref.get(harness.tokens)).size).toBe(0);
    }),
  );

  it.effect("renews a legacy unowned token once and reuses its account-bound replacement", () =>
    Effect.gen(function* () {
      const legacy = new TokenStore.RemoteDpopAccessToken({
        environmentId: ENVIRONMENT_ID,
        label: DESCRIPTOR.label,
        endpoint: ENDPOINT,
        accessToken: "legacy-access-token",
        expiresAtEpochMs: Number.MAX_SAFE_INTEGER,
        dpopThumbprint: "thumbprint-1",
      });
      const harness = yield* makeHarness({
        initialToken: legacy,
        responses: [Response.json(DESCRIPTOR), accessToken("account-bound-token")],
      });
      const authorize = Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        return yield* remote.authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID });
      }).pipe(Effect.provide(harness.layer));

      expect((yield* authorize).httpAuthorization.accessToken).toBe("account-bound-token");
      expect((yield* Ref.get(harness.tokens)).get(ENVIRONMENT_ID)?.accountId).toBe("account-1");
      expect((yield* authorize).httpAuthorization.accessToken).toBe("account-bound-token");
      expect(yield* Ref.get(harness.bootstrapCalls)).toBe(1);
      expect(harness.fetch.calls).toHaveLength(2);
    }),
  );

  it.effect("requires fresh credentials after signing back into the same account", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        initialToken: persistedToken(),
        responses: [Response.json(DESCRIPTOR), accessToken("new-session-token")],
      });
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        yield* remote.authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID });
        yield* Ref.set(harness.session, Option.none());
        yield* Ref.set(harness.session, Option.some({ accountId: "account-1" }));
        const signedIn = yield* remote.authorizeDpopHttp({ expectedEnvironmentId: ENVIRONMENT_ID });
        expect(signedIn.httpAuthorization.accessToken).toBe("new-session-token");
      }).pipe(Effect.provide(harness.layer));
      expect(yield* Ref.get(harness.bootstrapCalls)).toBe(1);
    }),
  );

  it.effect("renews a cached credential bound to a different signing key", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        initialToken: persistedToken(),
        responses: [Response.json(DESCRIPTOR), accessToken("new-key-token")],
      });
      yield* Ref.set(harness.thumbprint, "thumbprint-2");
      yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        const authorized = yield* remote.authorizeDpopHttp({
          expectedEnvironmentId: ENVIRONMENT_ID,
        });
        expect(authorized.httpAuthorization.accessToken).toBe("new-key-token");
      }).pipe(Effect.provide(harness.layer));
      expect((yield* Ref.get(harness.tokens)).get(ENVIRONMENT_ID)?.dpopThumbprint).toBe(
        "thumbprint-2",
      );
    }),
  );

  it.effect("renews an expired Tailscale session at the pinned address, not the route in use", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        credentials: [["pinned", tailnetSession("expired-token", 0)]],
        responses: [
          Response.json({
            ...DESCRIPTOR,
            orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
          }),
          tailnetGrant(),
          accessToken("renewed-token"),
          websocketTicket("serve-ticket"),
        ],
      });

      const authorized = yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        return yield* remote.authorizeTailnet({
          expectedEnvironmentId: ENVIRONMENT_ID,
          credentialId: "pinned",
          endpoint: SERVE,
        });
      }).pipe(Effect.provide(harness.layer));

      expect(requestedUrls(harness.fetch.calls)).toEqual([
        "https://studio.tail1234.ts.net/.well-known/t3/environment",
        "http://100.88.1.2:3773/api/auth/tailnet",
        "http://100.88.1.2:3773/oauth/token",
        "https://studio.tail1234.ts.net/api/auth/websocket-ticket/rpc",
      ]);
      expect(harness.fetch.calls[1]?.[1].headers).toMatchObject({
        dpop: "proof:http://100.88.1.2:3773/api/auth/tailnet",
      });
      expect(authorized.socketUrl).toContain("connectionMethod=direct");
      expect(authorized.httpAuthorization).toEqual({
        _tag: "Dpop",
        accessToken: "renewed-token",
        expiresAtEpochMs: 3_600_000,
        tailnetCredentialId: "pinned",
      });
      expect((yield* Ref.get(harness.credentials)).get("pinned")).toMatchObject({
        signInBaseUrl: PINNED,
        accessToken: "renewed-token",
      });
      expect(yield* Ref.get(harness.bootstrapCalls)).toBe(0);
    }),
  );

  it.effect(
    "renews a live Tailscale socket by signing in again before expiry, not via T3 Connect",
    () =>
      Effect.gen(function* () {
        const puts = yield* Queue.unbounded<void>();
        const harness = yield* makeHarness({
          credentials: [["pinned", tailnetSession("current-token", 3_600_000)]],
          responses: [tailnetGrant(), accessToken("renewed-token")],
          beforeCredentialPut: Queue.offer(puts, undefined).pipe(Effect.asVoid),
        });

        yield* Effect.gen(function* () {
          const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
          yield* remote
            .renewDpopBeforeExpiry({
              expectedEnvironmentId: ENVIRONMENT_ID,
              expiresAtEpochMs: 3_600_000,
              tailnetCredentialId: "pinned",
            })
            .pipe(Effect.forkScoped);
          yield* TestClock.adjust(3_540_000 - 1);
          expect(harness.fetch.calls).toHaveLength(0);
          yield* TestClock.adjust(1);
          yield* Queue.take(puts);
        }).pipe(Effect.scoped, Effect.provide(Layer.merge(harness.layer, TestClock.layer())));

        expect(requestedUrls(harness.fetch.calls)).toEqual([
          "http://100.88.1.2:3773/api/auth/tailnet",
          "http://100.88.1.2:3773/oauth/token",
        ]);
        expect((yield* Ref.get(harness.credentials)).get("pinned")).toMatchObject({
          accessToken: "renewed-token",
        });
        expect(yield* Ref.get(harness.bootstrapCalls)).toBe(0);
      }),
  );

  it.effect("signs in again for HTTP only after the host rejects the Tailscale session", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        credentials: [["pinned", tailnetSession("current-token", Number.MAX_SAFE_INTEGER)]],
        responses: [tailnetGrant(), accessToken("renewed-token")],
      });

      const [current, renewed] = yield* Effect.gen(function* () {
        const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
        return [
          yield* remote.authorizeTailnetHttp({ credentialId: "pinned" }),
          yield* remote.authorizeTailnetHttp({
            credentialId: "pinned",
            rejectedAccessToken: "current-token",
          }),
        ] as const;
      }).pipe(Effect.provide(harness.layer));

      expect(current.accessToken).toBe("current-token");
      expect(renewed.accessToken).toBe("renewed-token");
      expect(requestedUrls(harness.fetch.calls)).toEqual([
        "http://100.88.1.2:3773/api/auth/tailnet",
        "http://100.88.1.2:3773/oauth/token",
      ]);
    }),
  );

  it.effect("keeps the Tailscale session when the host refuses or cannot be reached", () =>
    Effect.gen(function* () {
      const expired = tailnetSession("expired-token", 0);
      const renew = (responses: ReadonlyArray<RecordedResponse>) =>
        Effect.gen(function* () {
          const harness = yield* makeHarness({ credentials: [["pinned", expired]], responses });
          const failure = yield* Effect.gen(function* () {
            const remote = yield* RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization;
            return yield* Effect.flip(remote.authorizeTailnetHttp({ credentialId: "pinned" }));
          }).pipe(Effect.provide(harness.layer));
          return { failure, stored: (yield* Ref.get(harness.credentials)).get("pinned") };
        });

      const refused = yield* renew([
        Response.json(
          {
            _tag: "EnvironmentTailnetSignInRefusedError",
            code: "tailnet_sign_in_refused",
            reason: "blocked",
            traceId: "trace-blocked",
          },
          { status: 403 },
        ),
      ]);
      expect(refused.failure).toMatchObject({
        _tag: "ConnectionBlockedError",
        reason: "permission",
        tailnetRefusal: "blocked",
        traceId: "trace-blocked",
      });
      expect(refused.stored).toBe(expired);

      // Off Tailscale the fetch fails; the machine keeps its session and retries later.
      const offline = yield* renew([]);
      expect(offline.failure._tag).toBe("ConnectionTransientError");
      expect(offline.stored).toBe(expired);
    }),
  );
});
