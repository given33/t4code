import * as Alchemy from "alchemy";
import * as Axiom from "@alchemy.run/axiom";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/Postgres";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Unify from "effect/Unify";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiScalar from "effect/http-api/HttpApiScalar";

import { RelayApi } from "@t3tools/contracts/relay";

import * as AccountDeletion from "./accounts/AccountDeletion.ts";
import * as AgentActivityPublisher from "./agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "./agentActivity/AgentActivityRows.ts";
import * as ApnsClient from "./agentActivity/ApnsClient.ts";
import * as ApnsDeliveries from "./agentActivity/ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "./agentActivity/ApnsDeliveryQueue.ts";
import * as ApnsProviderTokens from "./agentActivity/ApnsProviderTokens.ts";
import * as DeliveryAttempts from "./agentActivity/DeliveryAttempts.ts";
import * as Devices from "./agentActivity/Devices.ts";
import * as FcmAssertionSigner from "./agentActivity/FcmAssertionSigner.ts";
import * as FcmClient from "./agentActivity/FcmClient.ts";
import * as FcmDeliveries from "./agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueConsumer from "./agentActivity/FcmDeliveryQueueConsumer.ts";
import * as FcmDeliveryQueueSender from "./agentActivity/FcmDeliveryQueueSender.ts";
import * as LiveActivities from "./agentActivity/LiveActivities.ts";
import * as MobileRegistrations from "./agentActivity/MobileRegistrations.ts";
import { CloudMintKeyPair } from "./auth/CloudMintKeyPair.ts";
import * as CloudMintSigner from "./auth/CloudMintSigner.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as ClerkHttpClient from "./auth/ClerkHttpClient.ts";
import * as IdentityProvider from "./auth/IdentityProvider.ts";
import * as RelayTokens from "./auth/RelayTokens.ts";
import * as RelayConfiguration from "./Config.ts";
import * as DatabaseHealth from "./databaseHealth.ts";
import * as RelayDb from "./db.ts";
import * as CloudflareApiPause from "./environments/CloudflareApiPause.ts";
import * as EnvironmentConnector from "./environments/EnvironmentConnector.ts";
import * as EnvironmentCredentials from "./environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "./environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "./environments/EnvironmentLinks.ts";
import * as EnvironmentPublishSignatures from "./environments/EnvironmentPublishSignatures.ts";
import * as HostRequests from "./environments/HostRequests.ts";
import * as ManagedEndpointAllocations from "./environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointConnectorTokens from "./environments/ManagedEndpointConnectorTokens.ts";
import * as ManagedEndpointProvider from "./environments/ManagedEndpointProvider.ts";
import * as ManagedEndpointReaper from "./environments/ManagedEndpointReaper.ts";
import * as ManagedEndpointReleaseQueue from "./environments/ManagedEndpointReleaseQueue.ts";
import * as ManagedTunnelBinding from "./environments/ManagedTunnelBinding.ts";
import * as ManagedTunnelLimits from "./environments/ManagedTunnelLimits.ts";
import * as HeldHooks from "./hooks/HeldHooks.ts";
import * as HookForwarder from "./hooks/HookForwarder.ts";
import * as HookInbox from "./hooks/HookInbox.ts";
import * as HookInboxObject from "./hooks/HookInboxObject.ts";
import {
  RELAY_HTTP_ROUTER_CONFIG,
  traceRelayHttpRequestWith,
  withoutCapturedParentSpan,
} from "./http/Api.ts";
import * as RelayHttpApi from "./http/Api.ts";
import * as MobileTelemetry from "./mobileTelemetry/MobileTelemetry.ts";
import * as Observability from "./observability.ts";
import { RelayObservability } from "./observability.ts";
import {
  RelayApnsDeliveryDeadLetterQueue,
  RelayApnsDeliveryQueue,
  RelayFcmDeliveryDeadLetterQueue,
  RelayFcmDeliveryQueue,
  RelayTunnelReleaseDeadLetterQueue,
  RelayTunnelReleaseQueue,
} from "./queues.ts";
import * as RelayRuntime from "./runtime.ts";
import * as SharedCache from "./SharedCache.ts";
import * as T3ChatAccounts from "./t3chat/T3ChatAccounts.ts";
import { layerT4AccountAddresses } from "./t4/auth/accountAddresses.ts";
import * as T4RelayAuthConfig from "./t4/auth/config.ts";
import { layerMemoryT4AuthRateLimiter, layerT4AuthRoutes } from "./t4/auth/router.ts";
import * as T4RelayAuthService from "./t4/auth/service.ts";
import * as T4RelayAuthTokens from "./t4/auth/tokens.ts";
import * as WebCrypto from "./WebCrypto.ts";
import { ManagedEndpointZone, RelayApiZone, RelayDeploymentConfig } from "./zone.ts";

const ApnsDeliveryJobSigningSecret = Alchemy.makeRandom("ApnsDeliveryJobSigningSecret", {
  bytes: 32,
});
// Replacing it only turns every cached connector token into a cache miss.
const ManagedEndpointConnectorTokenKey = Alchemy.makeRandom("ManagedEndpointConnectorTokenKey", {
  bytes: 32,
});

export class Api extends Cloudflare.Worker<Api, {}>()("Api") {}

export const layer = Api.make(
  RelayDeploymentConfig.pipe(
    Effect.map(({ relayPublicDomain }) => ({
      main: import.meta.filename,
      compatibility: {
        date: "2026-05-22",
        flags: ["nodejs_compat"],
      },
      // Requests run several Postgres queries in sequence. At the user's edge
      // each one paid the round trip to the database (~300 ms from JNB); next
      // to PlanetScale `us-west` the request pays that distance once.
      placement: { region: "aws:us-west-2" },
      domain: relayPublicDomain,
      // Workers Logs bills per GB, and every request, queue batch, and DO call is
      // an invocation log. Axiom traces carry the full detail; keep a sample for
      // crashes and limit errors that never export a span.
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: 0.01 },
      },
    })),
    Effect.orDie,
  ),
  Effect.gen(function* () {
    const { relayPublicOrigin, stage } = yield* RelayDeploymentConfig;
    const apnsDeliveryQueue = yield* RelayApnsDeliveryQueue;
    const apnsDeliveryDeadLetterQueue = yield* RelayApnsDeliveryDeadLetterQueue;
    const fcmDeliveryQueue = yield* RelayFcmDeliveryQueue;
    const fcmDeliveryDeadLetterQueue = yield* RelayFcmDeliveryDeadLetterQueue;
    const tunnelReleaseQueue = yield* RelayTunnelReleaseQueue;
    const tunnelReleaseDeadLetterQueue = yield* RelayTunnelReleaseDeadLetterQueue;
    const cloudMintKeyPair = yield* CloudMintKeyPair;
    const relayApiZone = yield* RelayApiZone;
    const managedEndpointZone = yield* ManagedEndpointZone;
    const randomApnsDeliveryJobSigningSecret = yield* ApnsDeliveryJobSigningSecret;
    const randomConnectorTokenKey = yield* ManagedEndpointConnectorTokenKey;
    const observability = yield* RelayObservability;

    const apnsEnabled = yield* Config.Boolean("APNS_ENABLED").pipe(Config.withDefault(true));
    const apnsCredentials = apnsEnabled
      ? {
          environment: yield* Config.schema(RelayConfiguration.ApnsEnvironment, "APNS_ENVIRONMENT"),
          teamId: yield* Config.String("APNS_TEAM_ID"),
          keyId: yield* Config.String("APNS_KEY_ID"),
          bundleId: yield* Config.String("APNS_BUNDLE_ID"),
          privateKey: yield* Config.Redacted("APNS_PRIVATE_KEY"),
        }
      : null;
    const fcmServiceAccount = Option.getOrUndefined(
      Option.filter(
        yield* Config.option(Config.Redacted("FCM_SERVICE_ACCOUNT")),
        (value) => Redacted.value(value).trim().length > 0,
      ),
    );
    const apnsDeliveryJobSigningSecret = yield* randomApnsDeliveryJobSigningSecret;
    const connectorTokenKey = yield* randomConnectorTokenKey;
    const apnsDeliveryQueueSender = yield* Cloudflare.Queues.WriteQueue(apnsDeliveryQueue);
    const fcmDeliveryQueueSender = yield* Cloudflare.Queues.WriteQueue(fcmDeliveryQueue);
    const tunnelReleaseQueueSender = yield* Cloudflare.Queues.WriteQueue(tunnelReleaseQueue);

    const clerkSecretKey = yield* Config.Redacted("CLERK_SECRET_KEY").pipe(
      Config.withDefault(Redacted.make("")),
    );
    const clerkPublishableKey = yield* Config.String("CLERK_PUBLISHABLE_KEY").pipe(
      Config.withDefault(""),
    );
    const clerkJwtAudience = yield* Config.String("CLERK_JWT_AUDIENCE").pipe(
      Config.withDefault("t3-code-relay"),
    );
    // Self-hosted T4 relays may verify Clerk session JWTs with a public key instead of a secret.
    const clerkJwtKey = yield* Config.String("CLERK_JWT_KEY").pipe(Config.withDefault(""));
    const t4GoogleClientId = (yield* Config.String("T4_AUTH_GOOGLE_CLIENT_ID").pipe(
      Config.withDefault(""),
    )).trim();
    const t4GoogleClientSecret = yield* Config.Redacted("T4_AUTH_GOOGLE_CLIENT_SECRET").pipe(
      Config.withDefault(Redacted.make("")),
    );
    const t4GoogleAuthEnabled =
      t4GoogleClientId.length > 0 && Redacted.value(t4GoogleClientSecret).trim().length > 0;
    const t4IdentityMap = yield* Config.String("T4_AUTH_IDENTITY_MAP").pipe(Config.withDefault(""));
    const t4AllowedEmails = yield* Config.String("T4_AUTH_ALLOWED_EMAILS").pipe(
      Config.withDefault(""),
    );
    const t4AllowPublicSignup = yield* Config.Boolean("T4_AUTH_ALLOW_PUBLIC_SIGNUP").pipe(
      Config.withDefault(false),
    );
    const t4AllowedWebOrigins = yield* Config.String("T4_AUTH_ALLOWED_WEB_ORIGINS").pipe(
      Config.withDefault(""),
    );
    const t4SessionIdleDays = yield* Config.Number("T4_AUTH_SESSION_IDLE_DAYS").pipe(
      Config.withDefault(180),
    );
    const t4SessionAbsoluteDays = yield* Config.Number("T4_AUTH_SESSION_MAX_DAYS").pipe(
      Config.withDefault(365),
    );
    const t4AccessTokenSeconds = yield* Config.Number("T4_AUTH_ACCESS_TOKEN_SECONDS").pipe(
      Config.withDefault(900),
    );
    const t4AuthConfigValue: T4RelayAuthConfig.T4RelayAuthConfigValue = {
      enabled: t4GoogleAuthEnabled,
      googleClientId: t4GoogleClientId,
      googleClientSecret: t4GoogleClientSecret,
      identityMap: T4RelayAuthConfig.parseT4IdentityMap(t4IdentityMap),
      allowedEmails: T4RelayAuthConfig.parseLowercaseCsvSet(t4AllowedEmails),
      allowPublicSignup: t4AllowPublicSignup,
      allowedWebOrigins: T4RelayAuthConfig.parseAllowedOriginsSet(t4AllowedWebOrigins),
      sessionIdleDays: t4SessionIdleDays,
      sessionAbsoluteDays: t4SessionAbsoluteDays,
      accessTokenTtlSeconds: t4AccessTokenSeconds,
      clerkFallbackEnabled: Redacted.value(clerkSecretKey).trim().length > 0,
    };
    const clerkWebhookSigningSecret = Option.getOrUndefined(
      Option.filter(
        yield* Config.option(Config.Redacted("CLERK_WEBHOOK_SIGNING_SECRET")),
        (value) => Redacted.value(value).trim().length > 0,
      ),
    );
    const t3ChatLinkSecret = Option.getOrUndefined(
      Option.filter(
        yield* Config.option(Config.Redacted("T3CHAT_LINK_SECRET")),
        (value) => Redacted.value(value).trim().length > 0,
      ),
    );
    const t3ChatBaseUrl = yield* Config.String("T3CHAT_URL").pipe(
      Config.withDefault("https://t3.chat"),
    );

    const cloudMintPrivateKey = yield* cloudMintKeyPair.privateKey;
    const cloudMintPublicKey = yield* cloudMintKeyPair.publicKey;
    const relayHyperdrive = yield* RelayDb.RelayHyperdrive;
    const hyperdrive = yield* Cloudflare.Hyperdrive.Connect(relayHyperdrive);
    // Named statements collide behind Hyperdrive transaction pooling (Effect-TS/effect#8320); use unnamed statements.
    const db = yield* Drizzle.Postgres(hyperdrive.connectionString, {
      client: { prepare: false },
    });

    const managedEndpointTunnelBinding = yield* ManagedTunnelBinding.ManagedTunnel();
    const analyticsAccountId = yield* observability.analyticsToken.accountId;
    const analyticsTokenValue = yield* observability.analyticsToken.value;
    const hyperdriveId = yield* relayHyperdrive.hyperdriveId;
    const { database: planetscaleDatabase, branch: planetscaleBranch } =
      yield* RelayDb.PlanetscaleDatabase;
    const planetscaleOrganization = yield* planetscaleDatabase.organization;
    const planetscaleDatabaseName = yield* planetscaleDatabase.name;
    const planetscaleBranchName = planetscaleBranch
      ? yield* planetscaleBranch.name
      : yield* planetscaleDatabase.defaultBranch;
    // A read-only service token; stages without one skip the CPU reading.
    const planetscaleMetricsTokenId = yield* Config.option(
      Config.String("PLANETSCALE_METRICS_TOKEN_ID"),
    );
    const planetscaleMetricsToken = yield* Config.option(
      Config.Redacted("PLANETSCALE_METRICS_TOKEN"),
    );
    // Keep Worker custom-domain reconciliation ordered after API zone provisioning.
    yield* yield* relayApiZone.zoneId;
    const managedEndpointDnsBinding = yield* Cloudflare.DNS.ReadWriteDns(managedEndpointZone);
    const managedEndpointZoneName = yield* managedEndpointZone.name;
    const managedEndpointCleanupMode = yield* RelayConfiguration.managedEndpointCleanupModeConfig;
    const legacyManagedEndpointCleanupMode =
      yield* RelayConfiguration.legacyManagedEndpointCleanupModeConfig;
    const legacyTunnelGraceMinutes = Option.getOrUndefined(
      yield* RelayConfiguration.legacyTunnelGraceMinutesConfig,
    );
    // Endpoint keys and their hashes differ by stage, including in shared accounts.
    const hookRateLimit = yield* Cloudflare.RateLimit("HOOK_RATE_LIMIT", {
      namespaceId: 1001,
      simple: {
        limit: HookForwarder.RELAY_HOOK_RATE_LIMIT.limit,
        period: HookForwarder.RELAY_HOOK_RATE_LIMIT.periodSeconds,
      },
    });
    const hookEndpointRateLimit = yield* Cloudflare.RateLimit("HOOK_ENDPOINT_RATE_LIMIT", {
      namespaceId: 1002,
      simple: {
        limit: HookForwarder.RELAY_HOOK_ENDPOINT_RATE_LIMIT.limit,
        period: HookForwarder.RELAY_HOOK_ENDPOINT_RATE_LIMIT.periodSeconds,
      },
    });
    const hookInboxes = yield* HookInboxObject.HookInboxObject;
    const mobileTelemetryRateLimit = yield* Cloudflare.RateLimit("MOBILE_TELEMETRY_RATE_LIMIT", {
      namespaceId: 1003,
      simple: {
        limit: MobileTelemetry.MOBILE_TELEMETRY_RATE_LIMIT.limit,
        period: MobileTelemetry.MOBILE_TELEMETRY_RATE_LIMIT.periodSeconds,
      },
    });
    const hostRequestCreateRateLimit = yield* Cloudflare.RateLimit(
      "HOST_REQUEST_CREATE_RATE_LIMIT",
      {
        namespaceId: 1004,
        simple: {
          limit: HostRequests.HOST_REQUEST_CREATE_RATE_LIMIT.limit,
          period: HostRequests.HOST_REQUEST_CREATE_RATE_LIMIT.periodSeconds,
        },
      },
    );
    const agentActivityPublishRateLimit = yield* Cloudflare.RateLimit(
      "AGENT_ACTIVITY_PUBLISH_RATE_LIMIT",
      {
        namespaceId: 1005,
        simple: {
          limit: AgentActivityPublisher.AGENT_ACTIVITY_PUBLISH_RATE_LIMIT.limit,
          period: AgentActivityPublisher.AGENT_ACTIVITY_PUBLISH_RATE_LIMIT.periodSeconds,
        },
      },
    );
    const connectProofRateLimit = yield* Cloudflare.RateLimit("CONNECT_PROOF_RATE_LIMIT", {
      namespaceId: 1006,
      simple: {
        limit: EnvironmentConnector.CONNECT_PROOF_RATE_LIMIT.limit,
        period: EnvironmentConnector.CONNECT_PROOF_RATE_LIMIT.periodSeconds,
      },
    });
    const mobileSourceMaps = yield* Cloudflare.R2.ReadBucket(observability.mobileSourceMaps);
    const mobileTelemetryToken = yield* observability.mobileTelemetryIngestToken.token;
    const mobileTracesUrl = yield* observability.traces.otelTracesEndpoint;
    const mobileTracesDataset = yield* observability.traces.name;
    const mobileLogsUrl = yield* observability.mobileLogs.otelLogsEndpoint;
    const mobileLogsDataset = yield* observability.mobileLogs.name;
    const mobileMetricsUrl = yield* observability.mobileMetrics.otelMetricsEndpoint;
    const mobileMetricsDataset = yield* observability.mobileMetrics.name;

    const alchemyRuntimeContext: Alchemy.BaseRuntimeContext = yield* Cloudflare.Worker;

    const loadSettings = Effect.gen(function* () {
      return RelayConfiguration.RelayConfiguration.of({
        relayIssuer: relayPublicOrigin,
        ...(fcmServiceAccount ? { fcmServiceAccount } : {}),
        apns: apnsCredentials,
        apnsDeliveryJobSigningSecret: yield* apnsDeliveryJobSigningSecret,
        clerkSecretKey,
        ...(clerkJwtKey.trim().length > 0 ? { clerkJwtKey: clerkJwtKey.trim() } : {}),
        clerkPublishableKey,
        clerkJwtAudience,
        ...(clerkWebhookSigningSecret ? { clerkWebhookSigningSecret } : {}),
        cloudMintPrivateKey: yield* cloudMintPrivateKey,
        cloudMintPublicKey: yield* cloudMintPublicKey,
        managedEndpointBaseDomain: yield* managedEndpointZoneName,
        managedEndpointNamespace: stage,
        managedEndpointCleanupMode,
        legacyManagedEndpointCleanupMode,
        ...(legacyTunnelGraceMinutes === undefined ? {} : { legacyTunnelGraceMinutes }),
        managedEndpointConnectorTokenKey: yield* connectorTokenKey,
        ...(t3ChatLinkSecret
          ? { t3Chat: { baseUrl: t3ChatBaseUrl, linkSecret: t3ChatLinkSecret } }
          : {}),
      });
    });

    const inboxCall =
      <A>(operation: HookInbox.HookInboxError["operation"], endpointKey: string) =>
      (effect: Effect.Effect<A, never, Alchemy.RuntimeContext>) =>
        effect.pipe(
          Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
          Effect.catchCause((cause) =>
            Effect.fail(
              new HookInbox.HookInboxError({
                operation,
                endpointKey,
                cause: Cause.squash(cause),
              }),
            ),
          ),
        );
    const layerHookInbox = Layer.succeed(HookInbox.HookInbox, {
      hold: Effect.fn("HookInbox.hold")(function ({ endpointKey, baseUrl, hook }) {
        return hookInboxes
          .getByName(endpointKey)
          .hold(hook, baseUrl)
          .pipe(inboxCall("hold", endpointKey));
      }),
      wake: Effect.fn("HookInbox.wake")(function ({ endpointKey, baseUrl }) {
        return hookInboxes
          .getByName(endpointKey)
          .wake(baseUrl)
          .pipe(inboxCall("wake", endpointKey));
      }),
      clear: Effect.fn("HookInbox.clear")(function ({ endpointKey }) {
        return hookInboxes.getByName(endpointKey).clear().pipe(inboxCall("clear", endpointKey));
      }),
    });

    const layerConfig = Layer.effect(RelayConfiguration.RelayConfiguration, loadSettings);
    const layerDb = Layer.succeed(RelayDb.RelayDb, db);
    const layerCloudflareClients = ManagedEndpointProvider.layerCloudflareClients(
      managedEndpointTunnelBinding,
      managedEndpointDnsBinding,
      alchemyRuntimeContext,
    );
    const layerApnsQueueSender = Layer.succeed(
      ApnsDeliveryQueue.ApnsDeliveryQueueSender,
      ApnsDeliveryQueue.ApnsDeliveryQueueSender.of({
        send: Effect.fn("ApnsDeliveryQueueSender.send")(
          function* (body) {
            return yield* apnsDeliveryQueueSender.send(body);
          },
          Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
        ),
      }),
    );
    const layerFcmQueueSender = Layer.succeed(
      FcmDeliveryQueueSender.FcmDeliveryQueueSender,
      FcmDeliveryQueueSender.FcmDeliveryQueueSender.of({
        send: Effect.fn("FcmDeliveryQueueSender.send")(
          function* (body) {
            return yield* fcmDeliveryQueueSender.send(body);
          },
          Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
        ),
      }),
    );
    const layerTunnelReleaseQueueSender = Layer.succeed(
      ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender,
      ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender.of({
        sendBatch: Effect.fn("ManagedEndpointReleaseQueueSender.sendBatch")(
          function* (jobs) {
            // Cloudflare accepts at most 100 messages per sendBatch call.
            yield* Effect.forEach(
              Arr.chunksOf(jobs, 100),
              (chunk) => tunnelReleaseQueueSender.sendBatch(chunk.map((body) => ({ body }))),
              { discard: true },
            );
          },
          Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
        ),
      }),
    );

    // T4-forked counterpart of RelayRuntime.layerRelayRuntime. It mirrors the
    // upstream graph but swaps the Clerk-only account-address resolver for the
    // T4 identity-first resolver and adds the Google-OAuth auth services.
    const layerRelayRuntimeTier1 = Layer.empty.pipe(
      Layer.provideMerge(MobileRegistrations.layer),
      Layer.provideMerge(AgentActivityPublisher.layer),
      Layer.provideMerge(EnvironmentConnector.layer),
      Layer.provideMerge(
        HostRequests.layer.pipe(
          Layer.provideMerge(EnvironmentLinker.layer),
          Layer.provideMerge(Layer.mergeAll(HostRequests.layerStore, layerT4AccountAddresses)),
        ),
      ),
      Layer.provideMerge(
        t4GoogleAuthEnabled ? T4RelayAuthService.layer : T4RelayAuthService.layerDisabled,
      ),
      Layer.provideMerge(
        Layer.mergeAll(
          EnvironmentPublishSignatures.layer,
          ManagedEndpointReaper.layer,
          HeldHooks.layer,
          AccountDeletion.layer,
        ),
      ),
      Layer.provideMerge(ManagedEndpointProvider.layer),
      Layer.provideMerge(DpopProofs.layer),
      Layer.provideMerge(ApnsDeliveries.layer),
      Layer.provideMerge(
        FcmDeliveries.layer.pipe(
          Layer.provideMerge(
            FcmClient.layer.pipe(
              Layer.provide(FcmAssertionSigner.layer),
              Layer.provide(
                Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle }),
              ),
            ),
          ),
        ),
      ),
      Layer.provideMerge(ApnsClient.layer.pipe(Layer.provideMerge(ApnsProviderTokens.layer))),
      Layer.provideMerge(ApnsDeliveryQueue.layer),
      Layer.provideMerge(Layer.mergeAll(AgentActivityRows.layer, Devices.layer)),
      Layer.provideMerge(EnvironmentCredentials.layer),
      Layer.provideMerge(
        Layer.mergeAll(
          CloudflareApiPause.layer,
          EnvironmentLinks.layer,
          ManagedEndpointAllocations.layer,
          ManagedEndpointConnectorTokens.layer,
          ManagedTunnelLimits.layer,
        ),
      ),
      Layer.provideMerge(Layer.mergeAll(LiveActivities.layer, T3ChatAccounts.layer)),
      Layer.provideMerge(DeliveryAttempts.layer),
      Layer.provideMerge(RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer))),
      Layer.provideMerge(T4RelayAuthTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer))),
      Layer.provideMerge(RelayDb.RelayTransactions.layer),
    );

    const layerRelayRuntimeT4 = layerRelayRuntimeTier1.pipe(
      Layer.provideMerge(layerMemoryT4AuthRateLimiter),
      Layer.provideMerge(T4RelayAuthConfig.layer(t4AuthConfigValue)),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provideMerge(RelayRuntime.layerWebcrypto),
    );

    const layerRuntime = layerRelayRuntimeT4.pipe(
      Layer.provideMerge(
        layerCloudflareClients.pipe(
          Layer.provide(CloudflareApiPause.layer),
          Layer.provide(RelayRuntime.layerWebcrypto),
        ),
      ),
      Layer.provideMerge(
        Layer.mergeAll(
          layerHookInbox,
          layerApnsQueueSender,
          layerFcmQueueSender,
          layerTunnelReleaseQueueSender,
          SharedCache.layerCloudflare(relayPublicOrigin),
        ),
      ),
      Layer.provideMerge(
        IdentityProvider.layerClerk.pipe(
          Layer.provide(ClerkHttpClient.layer),
          Layer.provide(RelayRuntime.layerWebcrypto),
        ),
      ),
      Layer.provideMerge(layerDb),
      Layer.provideMerge(layerConfig),
    );

    // Fails open: a limiter outage must not drop webhooks or app telemetry.
    const allowWith =
      (
        limiter: typeof hookRateLimit,
        failedOpenAttribute = "relay.hook.rate_limiter_failed_open",
      ) =>
      (key: string): Effect.Effect<boolean> =>
        limiter.limit({ key }).pipe(
          Effect.map((result) => result.success),
          Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
          Effect.catch((error) =>
            Effect.logWarning("Rate limiter unavailable", { error: error.message }).pipe(
              Effect.andThen(Effect.annotateCurrentSpan({ [failedOpenAttribute]: true })),
              Effect.as(true),
            ),
          ),
        );
    const layerHookRateLimiter = Layer.succeed(HookForwarder.HookRateLimiter, {
      allowHook: allowWith(hookRateLimit),
      allowEndpoint: allowWith(hookEndpointRateLimit),
    });
    const layerHostRequestRateLimiter = Layer.succeed(HostRequests.HostRequestRateLimiter, {
      allowCreate: allowWith(
        hostRequestCreateRateLimit,
        "relay.host_requests.rate_limiter_failed_open",
      ),
    });
    const layerConnectProofRateLimiter = Layer.succeed(
      EnvironmentConnector.ConnectProofRateLimiter,
      { allow: allowWith(connectProofRateLimit, "relay.connect.rate_limiter_failed_open") },
    );
    const layerAgentActivityPublishRateLimiter = Layer.succeed(
      AgentActivityPublisher.AgentActivityPublishRateLimiter,
      {
        allow: allowWith(
          agentActivityPublishRateLimit,
          "relay.agent_activity.rate_limiter_failed_open",
        ),
      },
    );

    // `fetch` rebuilds its layers per request; the source map cache must outlive one.
    const mobileSourceMapLookups = yield* MobileTelemetry.SourceMaps.pipe(
      Effect.provide(MobileTelemetry.layerSourceMaps),
      Effect.provideService(MobileTelemetry.SourceMapObjects, {
        get: (key) =>
          mobileSourceMaps.get(key).pipe(
            Effect.map((object) =>
              object === null
                ? undefined
                : {
                    size: object.size,
                    text: object.text().pipe(
                      Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
                      Effect.mapError(
                        (cause) => new MobileTelemetry.SourceMapObjectError({ key, cause }),
                      ),
                    ),
                  },
            ),
            Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
            Effect.mapError((cause) => new MobileTelemetry.SourceMapObjectError({ key, cause })),
          ),
      }),
    );
    const layerMobileTelemetry = MobileTelemetry.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.effect(
            MobileTelemetry.MobileTelemetrySettings,
            Effect.gen(function* () {
              return MobileTelemetry.MobileTelemetrySettings.of({
                axiomToken: yield* mobileTelemetryToken,
                destinations: {
                  traces: { url: yield* mobileTracesUrl, dataset: yield* mobileTracesDataset },
                  logs: { url: yield* mobileLogsUrl, dataset: yield* mobileLogsDataset },
                  metrics: { url: yield* mobileMetricsUrl, dataset: yield* mobileMetricsDataset },
                },
              });
            }),
          ),
          Layer.succeed(MobileTelemetry.MobileTelemetryRateLimiter, {
            allow: allowWith(
              mobileTelemetryRateLimit,
              "relay.mobile_telemetry.rate_limiter_failed_open",
            ),
          }),
          Layer.succeed(MobileTelemetry.SourceMaps, mobileSourceMapLookups),
        ),
      ),
    );

    const layerApp = RelayRuntime.layerRelayHttpApp.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerHostRequestRateLimiter,
          layerAgentActivityPublishRateLimiter,
          layerConnectProofRateLimiter,
          layerHookRateLimiter,
          layerMobileTelemetry,
        ),
      ),
      Layer.provide(layerRuntime),
    );

    yield* Cloudflare.Queues.consumeQueueMessages<unknown>(
      apnsDeliveryQueue,
      {
        batchSize: 10,
        maxRetries: 5,
        maxWaitTime: "5 seconds",
        retryDelay: "30 seconds",
        deadLetterQueue: apnsDeliveryDeadLetterQueue.queueName as unknown as string,
      },
      (stream) =>
        Effect.flatMap(ApnsDeliveries.ApnsDeliveries, (deliveries) =>
          deliveries.processBatch(stream),
        ).pipe(Effect.provide(layerRuntime)),
    );

    yield* Cloudflare.Queues.consumeQueueMessages<unknown>(
      fcmDeliveryQueue,
      {
        // Larger batches put a device's bursts of jobs together so stale ones can be skipped.
        batchSize: 100,
        maxRetries: 5,
        maxWaitTime: "1 second",
        retryDelay: "30 seconds",
        deadLetterQueue: fcmDeliveryDeadLetterQueue.queueName as unknown as string,
      },
      (stream) => FcmDeliveryQueueConsumer.processBatch(stream).pipe(Effect.provide(layerRuntime)),
    );

    yield* Cloudflare.Queues.consumeQueueMessages<unknown>(
      tunnelReleaseQueue,
      {
        batchSize: 20,
        // Each consumer deletes ~3 tunnels a second; three keep Cloudflare calls well under the
        // account limit while one sweep's 500 jobs drain in about a minute.
        maxConcurrency: 3,
        maxRetries: ManagedEndpointReleaseQueue.RELEASE_MAX_RETRIES,
        maxWaitTime: "5 seconds",
        retryDelay: "60 seconds",
        deadLetterQueue: tunnelReleaseDeadLetterQueue,
      },
      (stream) =>
        ManagedEndpointReleaseQueue.processBatch(stream).pipe(Effect.provide(layerRuntime)),
    );

    // Tunnel cleanup lists a little every minute: deletions follow the 5 minute grace closely and
    // each sweep stays short.
    yield* Cloudflare.Workers.cron("* * * * *", () =>
      RelayRuntime.runRelayCronTunnelReaper.pipe(
        Effect.withSpan("relay.cron.tunnel_reaper"),
        Observability.withSchemaErrorSpanAttributes,
        Effect.provide(layerRuntime),
      ),
    );

    yield* Cloudflare.Workers.cron("*/5 * * * *", () =>
      Effect.all(
        [
          Effect.partition(
            [
              DpopProofs.DpopProofReplay.use((proofs) => proofs.pruneExpired),
              AgentActivityRows.AgentActivityRows.use((rows) => rows.prune),
              DeliveryAttempts.DeliveryAttempts.use((attempts) => attempts.pruneExpired),
              HostRequests.HostRequests.use((requests) => requests.pruneExpired),
              LiveActivities.LiveActivities.use((activities) => activities.clearExpiredAggregates),
              Devices.Devices.use((devices) => devices.pruneTokenless),
              EnvironmentLinks.EnvironmentLinks.use((links) => links.pruneRevoked),
              EnvironmentCredentials.EnvironmentCredentials.use(
                (credentials) => credentials.pruneRevoked,
              ),
            ],
            (cleanup) => Unify.unify(cleanup),
            { concurrency: "unbounded" },
          ).pipe(
            Effect.flatMap(([, failures]) =>
              failures.length > 0
                ? Effect.logWarning("Failed to prune expired relay state", {
                    failures: failures.map((failure) => failure._tag),
                  })
                : Effect.void,
            ),
            Effect.andThen(
              T4RelayAuthService.T4RelayAuthService.pipe(
                Effect.flatMap((auth) => auth.pruneExpired),
              ),
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterrupts(cause)
                ? Effect.interrupt
                : Effect.logWarning("Failed to prune expired relay state", { cause }),
            ),
          ),
          RelayRuntime.runRelayCronAccountDeletions,
          Effect.gen(function* () {
            const planetscale =
              Option.isSome(planetscaleMetricsTokenId) && Option.isSome(planetscaleMetricsToken)
                ? {
                    organization: yield* planetscaleOrganization,
                    database: yield* planetscaleDatabaseName,
                    branch: yield* planetscaleBranchName,
                    tokenId: planetscaleMetricsTokenId.value,
                    token: planetscaleMetricsToken.value,
                  }
                : undefined;
            yield* DatabaseHealth.sample({
              planetscale,
              hyperdrive: Effect.all({
                accountId: analyticsAccountId,
                apiToken: analyticsTokenValue,
                configId: hyperdriveId,
              }),
            });
          }).pipe(Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext)),
          RelayRuntime.runRelayCronIdleLiveActivities,
        ],
        { concurrency: 5, discard: true },
      ).pipe(
        Effect.withSpan("relay.cron.prune_expired_state"),
        Observability.withSchemaErrorSpanAttributes,
        Effect.provide(layerRuntime),
      ),
    );

    const fetch = Layer.merge(
      Layer.mergeAll(
        HttpApiBuilder.layer(RelayApi, { openapiPath: "/openapi.json" }).pipe(
          Layer.provide(layerApp),
        ),
        HttpApiScalar.layer(RelayApi, { path: "/docs" }),
        RelayHttpApi.layerDocsRedirectRoute,
        layerT4AuthRoutes.pipe(HttpRouter.provideRequest(layerRuntime)),
      ).pipe(
        Layer.provide([
          Etag.layerWeak,
          RelayRuntime.layerHttpPlatformNotSupported,
          RelayHttpApi.layerCors,
        ]),
      ),
      RelayHttpApi.layerNotFoundRoute,
    ).pipe(
      HttpRouter.toHttpEffect,
      Effect.provideService(HttpRouter.RouterConfig, RELAY_HTTP_ROUTER_CONFIG),
      withoutCapturedParentSpan,
      Effect.map((httpEffect) =>
        traceRelayHttpRequestWith(httpEffect, Layer.empty).pipe(
          Observability.withSchemaErrorSpanAttributes,
        ),
      ),
    );

    return { fetch };
  }).pipe(
    Effect.provide(
      Layer.empty.pipe(
        Layer.provideMerge(Cloudflare.Hyperdrive.ConnectBinding),
        Layer.provideMerge(Cloudflare.Workers.CronEventSourceLive),
        Layer.provideMerge(Cloudflare.Queues.WriteQueueBinding),
        Layer.provideMerge(Cloudflare.Queues.EventSourceLive),
        Layer.provideMerge(ManagedTunnelBinding.ManagedTunnelBinding),
        Layer.provideMerge(Cloudflare.DNS.ReadWriteDnsHttp),
        Layer.provideMerge(Cloudflare.Workers.RateLimitBinding),
        Layer.provideMerge(Cloudflare.R2.ReadBucketBinding),
        Layer.provideMerge(HookInboxObject.layer),
        // Disable the duplicate runtime span; ours applies route/header/token redaction and rejects sender traceparent.
        Layer.provideMerge(
          Alchemy.Telemetry.layer(Layer.succeed(HttpMiddleware.TracerDisabledWhen)(() => true)),
        ),
        Layer.provideMerge(
          Layer.unwrap(
            Effect.map(RelayObservability, (observability) =>
              Axiom.Telemetry({
                serviceName: "t3code-relay",
                token: observability.workerIngestToken,
                traces: observability.traces,
              }),
            ),
          ),
        ),
      ),
    ),
  ),
);

export default layer;
