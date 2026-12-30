// oxlint-disable-next-line effecttsgo/node-builtin-import -- Generates and persists Ed25519 signing keys and PEM JWKS conversion at standalone boot.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Standalone CLI bootstrap reads local keyfile and migration SQL files synchronously before server start.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Required factory for NodeHttpServer.layer.
import * as NodeHttp from "node:http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolves standalone state and migration paths.
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as PgClient from "@effect/sql-pg/PgClient";
import { makeWithDefaults as makeDrizzlePg } from "drizzle-orm/effect-postgres";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Aead from "effect/crypto/Aead";
import * as Digest from "effect/crypto/Digest";
import * as Mac from "effect/crypto/Mac";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Signature from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Etag from "effect/http/Etag";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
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
import * as FcmDeliveryQueueSender from "./agentActivity/FcmDeliveryQueueSender.ts";
import * as LiveActivities from "./agentActivity/LiveActivities.ts";
import * as MobileRegistrations from "./agentActivity/MobileRegistrations.ts";
import * as CloudMintSigner from "./auth/CloudMintSigner.ts";
import * as DpopProofs from "./auth/DpopProofs.ts";
import * as IdentityProvider from "./auth/IdentityProvider.ts";
import * as RelayTokens from "./auth/RelayTokens.ts";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as RelayConfiguration from "./Config.ts";
import * as RelayDb from "./db.ts";
import * as CloudflareApiPause from "./environments/CloudflareApiPause.ts";
import {
  layerCloudflareRestClients,
  resolveCloudflareZoneId,
} from "./environments/CloudflareRestClient.ts";
import * as EnvironmentConnector from "./environments/EnvironmentConnector.ts";
import * as EnvironmentCredentials from "./environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "./environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "./environments/EnvironmentLinks.ts";
import * as HostRequests from "./environments/HostRequests.ts";
import * as EnvironmentPublishSignatures from "./environments/EnvironmentPublishSignatures.ts";
import * as ManagedEndpointAllocations from "./environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointConnectorTokens from "./environments/ManagedEndpointConnectorTokens.ts";
import * as ManagedEndpointProvider from "./environments/ManagedEndpointProvider.ts";
import * as ManagedEndpointReaper from "./environments/ManagedEndpointReaper.ts";
import * as ManagedEndpointReleaseQueue from "./environments/ManagedEndpointReleaseQueue.ts";
import * as ManagedTunnelLimits from "./environments/ManagedTunnelLimits.ts";
import * as HeldHooks from "./hooks/HeldHooks.ts";
import * as HookForwarder from "./hooks/HookForwarder.ts";
import * as HookInbox from "./hooks/HookInbox.ts";
import * as RelayHttpApi from "./http/Api.ts";
import * as SharedCache from "./SharedCache.ts";
import * as MobileTelemetry from "./mobileTelemetry/MobileTelemetry.ts";
import * as T3ChatAccounts from "./t3chat/T3ChatAccounts.ts";
import { layerT4AccountAddresses } from "./t4/auth/accountAddresses.ts";
import * as T4RelayAuthConfig from "./t4/auth/config.ts";
import { layerMemoryT4AuthRateLimiter, layerT4AuthRoutes } from "./t4/auth/router.ts";
import { ensureT4AuthSchema } from "./t4/auth/schema.ts";
import * as T4RelayAuthService from "./t4/auth/service.ts";
import * as T4RelayAuthTokens from "./t4/auth/tokens.ts";
import * as WebCrypto from "./WebCrypto.ts";

class StandaloneRelayBootError extends Schema.TaggedError<StandaloneRelayBootError>()(
  "StandaloneRelayBootError",
  { message: Schema.String },
) {}

interface PersistedKeys {
  readonly cloudMintPrivateKey: string;
  readonly cloudMintPublicKey: string;
  readonly apnsDeliveryJobSigningSecret: string;
}

function loadOrCreateKeys(stateDir: string): PersistedKeys {
  NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const keyFile = NodePath.join(stateDir, "relay-keys.json");
  if (NodeFS.existsSync(keyFile)) {
    const parsed = JSON.parse(NodeFS.readFileSync(keyFile, "utf8")) as PersistedKeys;
    if (
      parsed.cloudMintPrivateKey &&
      parsed.cloudMintPublicKey &&
      parsed.apnsDeliveryJobSigningSecret
    ) {
      return parsed;
    }
  }
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const created: PersistedKeys = {
    cloudMintPrivateKey: privateKey,
    cloudMintPublicKey: publicKey,
    apnsDeliveryJobSigningSecret: NodeCrypto.randomBytes(32).toString("base64url"),
  };
  NodeFS.writeFileSync(keyFile, JSON.stringify(created, null, 2), { mode: 0o600 });
  return created;
}

function loadConnectorTokenKey(stateDir: string) {
  const path = NodePath.join(stateDir, "connector-token.key");
  if (!NodeFS.existsSync(path)) {
    NodeFS.writeFileSync(path, NodeCrypto.randomBytes(32).toString("hex"), {
      flag: "wx",
      mode: 0o600,
    });
  }
  const key = NodeFS.readFileSync(path, "utf8").trim();
  if (!/^[a-f0-9]{64}$/iu.test(key)) {
    throw new StandaloneRelayBootError({
      message:
        "Invalid connector-token.key in RELAY_STATE_DIR. Restore it or remove only this cache key to regenerate it.",
    });
  }
  return Redacted.make(key);
}

function decodeClerkFrontendApi(publishableKey: string): string | null {
  const parts = publishableKey.trim().split("_");
  if (parts.length < 3) return null;
  const encoded = parts.slice(2).join("_");
  try {
    const decoded = Buffer.from(encoded, "base64").toString("utf8").replace(/\$$/u, "").trim();
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

const fetchClerkJwksPublicKeyPem = Effect.fn("standalone.fetchClerkJwksPublicKeyPem")(function* (
  publishableKey: string,
) {
  const frontendApi = decodeClerkFrontendApi(publishableKey);
  if (!frontendApi) {
    return yield* new StandaloneRelayBootError({
      message: "Could not decode Clerk Frontend API hostname from publishable key.",
    });
  }
  const jwksUrl = `https://${frontendApi}/.well-known/jwks.json`;
  const httpClient = yield* HttpClient.HttpClient;
  const response = yield* httpClient.get(jwksUrl).pipe(
    Effect.timeout("15 seconds"),
    Effect.mapError(
      (cause) =>
        new StandaloneRelayBootError({
          message: `Failed to fetch Clerk JWKS from ${jwksUrl}: ${String(cause)}`,
        }),
    ),
  );
  if (response.status >= 400) {
    return yield* new StandaloneRelayBootError({
      message: `Clerk JWKS returned HTTP ${response.status} from ${jwksUrl}`,
    });
  }
  const payload = (yield* response.json.pipe(
    Effect.mapError(
      (cause) =>
        new StandaloneRelayBootError({
          message: `Invalid Clerk JWKS JSON: ${String(cause)}`,
        }),
    ),
  )) as {
    readonly keys?: ReadonlyArray<NodeCrypto.JsonWebKey & { readonly alg?: string }>;
  };
  const key = payload.keys?.find((entry) => entry.kty === "RSA") ?? payload.keys?.[0];
  if (!key) {
    return yield* new StandaloneRelayBootError({
      message: `No JWK keys returned from ${jwksUrl}`,
    });
  }
  const keyObject = NodeCrypto.createPublicKey({ key, format: "jwk" });
  return keyObject.export({ type: "spki", format: "pem" }).toString();
});

const runMigrations = Effect.fn("standalone.runMigrations")(function* (
  pgClient: PgClient.PgClient,
  migrationsDir: string,
) {
  yield* pgClient.unsafe(`
    CREATE TABLE IF NOT EXISTS relay_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const appliedRows = yield* pgClient.unsafe<{ readonly id: string }>(
    `SELECT id FROM relay_migrations`,
  );
  const applied = new Set(appliedRows.map((row) => row.id));
  const entries = NodeFS.readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();

  for (const name of entries) {
    if (applied.has(name)) continue;
    const sqlPath = NodePath.join(migrationsDir, name, "migration.sql");
    if (!NodeFS.existsSync(sqlPath)) continue;
    const sqlText = NodeFS.readFileSync(sqlPath, "utf8");
    const statements = sqlText
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    yield* Effect.logInfo(`Applying relay migration: ${name}`);
    yield* pgClient.withTransaction(
      Effect.gen(function* () {
        for (const statement of statements) {
          yield* pgClient.unsafe(statement).unprepared;
        }
        yield* pgClient`INSERT INTO relay_migrations (id) VALUES (${name})`;
      }),
    );
  }
});

const layerWebcrypto = Layer.mergeAll(
  Aead.layerWebCrypto,
  Digest.layerWebCrypto,
  Mac.layerWebCrypto,
  Signature.layerWebCrypto,
).pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

const layerHttpPlatformNotSupported = Layer.succeed(HttpPlatform.HttpPlatform, {
  platform: "node",
  compression: {
    algorithms: new Set<HttpPlatform.CompressionAlgorithm>(),
    compressResponse: (response) => Effect.succeed(response),
  },
  fileResponse: Effect.fn("HttpPlatform.fileResponse")(function () {
    return Effect.die("Relay API does not serve filesystem responses");
  }),
  fileWebResponse: Effect.fn("HttpPlatform.fileWebResponse")(function () {
    return Effect.die("Relay API does not serve file responses");
  }),
});

const layerRelayApi = Layer.mergeAll(
  RelayHttpApi.layerHealthApi,
  RelayHttpApi.layerMetadataApi,
  RelayHttpApi.layerMobileApi,
  RelayHttpApi.layerClientApi,
  RelayHttpApi.layerTokenApi,
  RelayHttpApi.layerDpopClientApi,
  RelayHttpApi.layerServerApi,
  RelayHttpApi.layerHostEnrollmentApi,
);

const OFFICIAL_CLERK_PUBLISHABLE_KEY = "pk_live_Y2xlcmsudDMuY29kZXMk";

const StandaloneConfig = Config.all({
  port: Config.Number("PORT").pipe(Config.withDefault(8787)),
  host: Config.String("HOST").pipe(Config.withDefault("127.0.0.1")),
  databaseUrl: Config.String("DATABASE_URL"),
  relayPublicOrigin: Config.NonEmptyString("RELAY_PUBLIC_ORIGIN"),
  stateDir: Config.String("RELAY_STATE_DIR").pipe(Config.withDefault("/var/lib/t4-relay")),
  migrationsDir: Config.String("RELAY_MIGRATIONS_DIR").pipe(Config.withDefault("")),
  clerkPublishableKey: Config.String("CLERK_PUBLISHABLE_KEY").pipe(
    Config.withDefault(OFFICIAL_CLERK_PUBLISHABLE_KEY),
  ),
  clerkSecretKey: Config.String("CLERK_SECRET_KEY").pipe(Config.withDefault("")),
  clerkJwtAudience: Config.String("CLERK_JWT_AUDIENCE").pipe(Config.withDefault("t3-code-relay")),
  clerkJwtKey: Config.String("CLERK_JWT_KEY").pipe(Config.withDefault("")),
  cfApiToken: Config.Redacted("CLOUDFLARE_API_TOKEN").pipe(Config.withDefault(Redacted.make(""))),
  cfAccountId: Config.String("CLOUDFLARE_ACCOUNT_ID").pipe(Config.withDefault("")),
  tunnelZoneName: Config.String("RELAY_TUNNEL_ZONE_NAME").pipe(Config.withDefault("")),
  tunnelZoneId: Config.String("RELAY_TUNNEL_ZONE_ID").pipe(Config.withDefault("")),
  tunnelNamespace: Config.String("RELAY_TUNNEL_NAMESPACE").pipe(Config.withDefault("t4")),
  maxManagedTunnels: Config.Number("RELAY_MAX_MANAGED_TUNNELS").pipe(Config.withDefault(100)),
  allowedUserIds: Config.String("RELAY_ALLOWED_USER_IDS").pipe(Config.withDefault("")),
  exposeDocs: Config.Boolean("RELAY_EXPOSE_DOCS").pipe(Config.withDefault(false)),
  allowAllUsers: Config.Boolean("RELAY_ALLOW_ALL_USERS").pipe(Config.withDefault(false)),
  t4GoogleClientId: Config.String("T4_AUTH_GOOGLE_CLIENT_ID").pipe(Config.withDefault("")),
  t4GoogleClientSecret: Config.Redacted("T4_AUTH_GOOGLE_CLIENT_SECRET").pipe(
    Config.withDefault(Redacted.make("")),
  ),
  t4IdentityMap: Config.String("T4_AUTH_IDENTITY_MAP").pipe(Config.withDefault("")),
  t4AllowedEmails: Config.String("T4_AUTH_ALLOWED_EMAILS").pipe(Config.withDefault("")),
  t4AllowPublicSignup: Config.Boolean("T4_AUTH_ALLOW_PUBLIC_SIGNUP").pipe(
    Config.withDefault(false),
  ),
  t4AllowedWebOrigins: Config.String("T4_AUTH_ALLOWED_WEB_ORIGINS").pipe(Config.withDefault("")),
  t4SessionIdleDays: Config.Number("T4_AUTH_SESSION_IDLE_DAYS").pipe(Config.withDefault(180)),
  t4SessionAbsoluteDays: Config.Number("T4_AUTH_SESSION_MAX_DAYS").pipe(Config.withDefault(365)),
  t4AccessTokenSeconds: Config.Number("T4_AUTH_ACCESS_TOKEN_SECONDS").pipe(Config.withDefault(900)),
  t4DisableClerk: Config.Boolean("T4_AUTH_DISABLE_CLERK").pipe(Config.withDefault(false)),
  t4GoogleTokenUrl: Config.String("T4_AUTH_GOOGLE_TOKEN_URL").pipe(Config.withDefault("")),
  t4GoogleProxySecret: Config.Redacted("T4_AUTH_GOOGLE_PROXY_SECRET").pipe(
    Config.withDefault(Redacted.make("")),
  ),
});

const program = Effect.scoped(
  Effect.gen(function* () {
    const env = yield* StandaloneConfig;
    const relayPublicOrigin = normalizeSecureRelayUrl(env.relayPublicOrigin);
    if (!relayPublicOrigin) {
      return yield* new StandaloneRelayBootError({
        message:
          "RELAY_PUBLIC_ORIGIN must be an HTTPS origin without credentials, a path, a query or a fragment (for example https://relay.example.com).",
      });
    }
    const migrationsDir =
      env.migrationsDir.trim() ||
      NodePath.resolve(
        NodePath.dirname(new URL(import.meta.url).pathname),
        "../migrations/postgres",
      );

    const t4GoogleClientId = env.t4GoogleClientId.trim();
    const t4GoogleClientSecret = Redacted.value(env.t4GoogleClientSecret).trim();
    const t4GoogleAuthEnabled = t4GoogleClientId.length > 0 && t4GoogleClientSecret.length > 0;
    if (!t4GoogleAuthEnabled && (t4GoogleClientId || t4GoogleClientSecret || env.t4DisableClerk)) {
      return yield* new StandaloneRelayBootError({
        message:
          "Google sign-in requires both T4_AUTH_GOOGLE_CLIENT_ID and T4_AUTH_GOOGLE_CLIENT_SECRET.",
      });
    }
    const clerkSecretKey = env.t4DisableClerk ? "" : env.clerkSecretKey.trim();
    const explicitClerkJwtKey = env.t4DisableClerk ? "" : env.clerkJwtKey.trim();
    const clerkEnabled =
      !env.t4DisableClerk &&
      (!t4GoogleAuthEnabled || clerkSecretKey.length > 0 || explicitClerkJwtKey.length > 0);
    const clerkJwtKey = !clerkEnabled
      ? undefined
      : explicitClerkJwtKey ||
        (clerkSecretKey.length === 0
          ? yield* fetchClerkJwksPublicKeyPem(env.clerkPublishableKey)
          : undefined);

    const cfApiToken = Redacted.value(env.cfApiToken).trim();
    const cfAccountId = env.cfAccountId.trim();
    const tunnelZoneName = env.tunnelZoneName.trim() || undefined;
    const tunnelNamespace = env.tunnelNamespace.trim() || "t4";

    let cfZoneId = env.tunnelZoneId.trim();
    if (cfApiToken && cfAccountId && tunnelZoneName && !cfZoneId) {
      cfZoneId = yield* resolveCloudflareZoneId(cfApiToken, tunnelZoneName).pipe(
        Effect.mapError(
          ({ status }) =>
            new StandaloneRelayBootError({
              message: `Could not resolve RELAY_TUNNEL_ZONE_NAME (${status ? `HTTP ${status}` : "network error"}). Check Cloudflare access and CLOUDFLARE_API_TOKEN permissions or set RELAY_TUNNEL_ZONE_ID explicitly.`,
            }),
        ),
      );
    }
    const managedTunnels = Boolean(cfApiToken && cfAccountId && cfZoneId && tunnelZoneName);
    if (!managedTunnels && (cfApiToken || cfAccountId || cfZoneId || tunnelZoneName)) {
      const missing = [
        !cfApiToken && "CLOUDFLARE_API_TOKEN",
        !cfAccountId && "CLOUDFLARE_ACCOUNT_ID",
        !tunnelZoneName && "RELAY_TUNNEL_ZONE_NAME",
      ].filter(Boolean);
      yield* Effect.logWarning(`Managed tunnels disabled. Missing ${missing.join(", ")}.`);
    }

    const keys = loadOrCreateKeys(env.stateDir);
    const allowedUserIds = env.allowedUserIds
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    // With the official T3 Clerk instance every T3 account can sign in, so an open allowlist
    // would let any of them provision tunnels on this operator's Cloudflare zone.
    if (
      clerkEnabled &&
      allowedUserIds.length === 0 &&
      env.clerkPublishableKey.trim() === OFFICIAL_CLERK_PUBLISHABLE_KEY &&
      !env.allowAllUsers
    ) {
      return yield* Effect.die(
        new Error(
          "RELAY_ALLOWED_USER_IDS is empty while CLERK_PUBLISHABLE_KEY is the official T3 instance. " +
            "Set RELAY_ALLOWED_USER_IDS, use your own Clerk instance, or set RELAY_ALLOW_ALL_USERS=true.",
        ),
      );
    }

    const t4AuthConfigValue: T4RelayAuthConfig.T4RelayAuthConfigValue = {
      enabled: t4GoogleAuthEnabled,
      googleClientId: t4GoogleClientId,
      googleClientSecret: Redacted.make(t4GoogleClientSecret),
      identityMap: T4RelayAuthConfig.parseT4IdentityMap(env.t4IdentityMap),
      allowedEmails: T4RelayAuthConfig.parseLowercaseCsvSet(env.t4AllowedEmails),
      allowPublicSignup: env.t4AllowPublicSignup,
      allowedWebOrigins: T4RelayAuthConfig.parseAllowedOriginsSet(env.t4AllowedWebOrigins),
      sessionIdleDays:
        Number.isFinite(env.t4SessionIdleDays) && env.t4SessionIdleDays > 0
          ? env.t4SessionIdleDays
          : 180,
      sessionAbsoluteDays:
        Number.isFinite(env.t4SessionAbsoluteDays) && env.t4SessionAbsoluteDays > 0
          ? env.t4SessionAbsoluteDays
          : 365,
      accessTokenTtlSeconds:
        Number.isFinite(env.t4AccessTokenSeconds) && env.t4AccessTokenSeconds >= 300
          ? env.t4AccessTokenSeconds
          : 900,
      clerkFallbackEnabled: clerkEnabled,
      ...(env.t4GoogleTokenUrl.trim().length > 0
        ? { googleTokenEndpoint: env.t4GoogleTokenUrl.trim() }
        : {}),
      ...(Redacted.value(env.t4GoogleProxySecret).trim().length > 0
        ? { googleTokenProxySecret: Redacted.make(Redacted.value(env.t4GoogleProxySecret).trim()) }
        : {}),
    };

    const relaySettings: RelayConfiguration.RelayConfiguration["Service"] = {
      capabilities: { offlineWebhooks: false, remotePush: false },
      relayIssuer: relayPublicOrigin,
      apns: null,
      apnsDeliveryJobSigningSecret: Redacted.make(keys.apnsDeliveryJobSigningSecret),
      clerkSecretKey: Redacted.make(clerkSecretKey),
      ...(clerkJwtKey ? { clerkJwtKey } : {}),
      clerkPublishableKey: env.clerkPublishableKey,
      clerkJwtAudience: env.clerkJwtAudience,
      cloudMintPrivateKey: Redacted.make(keys.cloudMintPrivateKey),
      cloudMintPublicKey: keys.cloudMintPublicKey,
      managedEndpointBaseDomain: managedTunnels ? tunnelZoneName : undefined,
      managedEndpointNamespace: tunnelNamespace,
      maxManagedTunnels:
        Number.isFinite(env.maxManagedTunnels) && env.maxManagedTunnels > 0
          ? env.maxManagedTunnels
          : 100,
      ...(allowedUserIds.length > 0 ? { allowedUserIds } : {}),
      managedEndpointCleanupMode: "off",
      legacyManagedEndpointCleanupMode: "off",
      managedEndpointConnectorTokenKey: loadConnectorTokenKey(env.stateDir),
    };

    const layerPg = PgClient.layer({
      url: Redacted.make(env.databaseUrl),
      maxConnections: 10,
      idleTimeout: "30 seconds",
    });

    const layerDb = Layer.effect(
      RelayDb.RelayDb,
      Effect.gen(function* () {
        const pgClient = yield* PgClient.PgClient;
        yield* runMigrations(pgClient, migrationsDir);
        yield* ensureT4AuthSchema(pgClient);
        // Only standalone needs the old cache evicted. Cloudflare refills it on demand.
        yield* pgClient`
          WITH applied AS (
            INSERT INTO __t4_migrations (id) VALUES ('0002_t4_reset_connector_cache')
            ON CONFLICT DO NOTHING RETURNING id
          )
          UPDATE relay_managed_endpoint_allocations SET connector_token = NULL
          WHERE connector_token IS NOT NULL AND EXISTS (SELECT 1 FROM applied)
        `;
        return yield* makeDrizzlePg();
      }),
    ).pipe(Layer.provideMerge(layerPg));

    const layerCloudflareManagedEndpoints = managedTunnels
      ? ManagedEndpointProvider.layer.pipe(
          Layer.provideMerge(
            layerCloudflareRestClients({
              apiToken: cfApiToken,
              accountId: cfAccountId,
              zoneId: cfZoneId,
            }),
          ),
        )
      : ManagedEndpointProvider.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              ManagedEndpointProvider.layerTunnelClient({
                get: () => Effect.die("Cloudflare tunnel API not configured"),
                list: () => Effect.succeed({ result: [], resultInfo: null }),
                create: () => Effect.die("Cloudflare tunnel API not configured"),
                putConfiguration: () => Effect.die("Cloudflare tunnel API not configured"),
                getConfiguration: () => Effect.succeed({ ingress: [] }),
                getToken: () => Effect.die("Cloudflare tunnel API not configured"),
                delete: () => Effect.void,
                disconnect: () => Effect.void,
              }),
              ManagedEndpointProvider.layerDnsClient({
                listRecords: () => Effect.succeed([]),
                createRecord: () => Effect.die("Cloudflare DNS API not configured"),
                updateRecord: () => Effect.die("Cloudflare DNS API not configured"),
                deleteRecord: () => Effect.void,
              }),
            ),
          ),
        );

    const layerHookInbox = Layer.succeed(HookInbox.HookInbox, {
      hold: Effect.fn("HookInbox.hold")(function () {
        return Effect.succeed(false);
      }),
      wake: Effect.fn("HookInbox.wake")(function () {
        return Effect.succeed(false);
      }),
      clear: Effect.fn("HookInbox.clear")(function () {
        return Effect.void;
      }),
    });

    const layerRuntimeTier1 = Layer.mergeAll(
      RelayConfiguration.layer(relaySettings),
      T4RelayAuthConfig.layer(t4AuthConfigValue),
      layerWebcrypto,
      FetchHttpClient.layer,
      RelayDb.RelayTransactions.layer.pipe(Layer.provideMerge(layerDb)),
    );

    const layerRuntimeTier2 = Layer.mergeAll(
      RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer)),
      T4RelayAuthTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer)),
      DeliveryAttempts.layer,
      LiveActivities.layer,
      T3ChatAccounts.layer,
      CloudflareApiPause.layer,
      EnvironmentLinks.layer,
      ManagedEndpointAllocations.layer,
      ManagedEndpointConnectorTokens.layer,
      EnvironmentCredentials.layer,
      AgentActivityRows.layer,
      Devices.layer,
      layerHookInbox,
      DpopProofs.layer,
      ApnsClient.layer.pipe(Layer.provideMerge(ApnsProviderTokens.layer)),
      ApnsDeliveryQueue.layer.pipe(
        Layer.provide(
          Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueueSender, {
            send: Effect.fn("ApnsDeliveryQueueSender.send")(function () {
              return Effect.void;
            }),
          }),
        ),
      ),
    ).pipe(Layer.provideMerge(layerRuntimeTier1));

    const layerRuntimeTier3 = Layer.mergeAll(
      ManagedTunnelLimits.layer,
      ApnsDeliveries.layer,
      FcmDeliveries.layer.pipe(
        Layer.provide(
          Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
            send: Effect.fn("FcmDeliveryQueueSender.send")(function () {
              return Effect.void;
            }),
          }),
        ),
        Layer.provideMerge(
          FcmClient.layer.pipe(
            Layer.provide(FcmAssertionSigner.layer),
            Layer.provide(Layer.succeed(WebCrypto.WebCrypto, { subtle: globalThis.crypto.subtle })),
          ),
        ),
      ),
    ).pipe(Layer.provideMerge(layerRuntimeTier2));

    const layerRuntimeTier4 = Layer.mergeAll(
      layerCloudflareManagedEndpoints,
      EnvironmentPublishSignatures.layer,
      HeldHooks.layer,
    ).pipe(Layer.provideMerge(layerRuntimeTier3));

    const layerT4AuthService = t4GoogleAuthEnabled
      ? T4RelayAuthService.layer
      : T4RelayAuthService.layerDisabled;

    const layerReleaseQueueSender = Layer.succeed(
      ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender,
      ManagedEndpointReleaseQueue.ManagedEndpointReleaseQueueSender.of({
        sendBatch: Effect.fn("ManagedEndpointReleaseQueue.sendBatch")(() => Effect.void),
      }),
    );

    const layerRuntimeTier5 = Layer.mergeAll(
      ManagedEndpointReaper.layer.pipe(Layer.provide(layerReleaseQueueSender)),
      AccountDeletion.layer,
      EnvironmentLinker.layer,
      EnvironmentConnector.layer,
      AgentActivityPublisher.layer,
      layerT4AuthService,
    ).pipe(Layer.provideMerge(layerRuntimeTier4));

    const layerIdentityProvider = IdentityProvider.layerClerk.pipe(
      Layer.provide(RelayConfiguration.layer(relaySettings)),
    );

    const sharedCacheEntries = new Map<string, { value: string; expiresAtMs: number }>();
    const layerSharedCache = Layer.succeed(SharedCache.SharedCache, {
      get: Effect.fn("StandaloneSharedCache.get")(function* (key: string) {
        const entry = sharedCacheEntries.get(key);
        if (!entry) return undefined;
        if (entry.expiresAtMs <= (yield* Clock.currentTimeMillis)) {
          sharedCacheEntries.delete(key);
          return undefined;
        }
        return entry.value;
      }),
      put: Effect.fn("StandaloneSharedCache.put")(function* (
        key: string,
        value: string,
        ttlSeconds: number,
      ) {
        const nowMs = yield* Clock.currentTimeMillis;
        if (sharedCacheEntries.size > 4_096) {
          for (const [entryKey, entry] of sharedCacheEntries) {
            if (entry.expiresAtMs <= nowMs) sharedCacheEntries.delete(entryKey);
          }
        }
        sharedCacheEntries.set(key, { value, expiresAtMs: nowMs + ttlSeconds * 1_000 });
      }),
    });

    const layerRuntime = Layer.mergeAll(
      MobileRegistrations.layer,
      layerMemoryT4AuthRateLimiter,
      layerSharedCache,
      HostRequests.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(HostRequests.layerStore, layerT4AccountAddresses, layerSharedCache),
        ),
      ),
    ).pipe(Layer.provideMerge(layerRuntimeTier5), Layer.provideMerge(layerIdentityProvider));

    const hostRequestBuckets = new Map<string, { count: number; resetAtMs: number }>();
    const layerHostRequestRateLimiter = Layer.succeed(HostRequests.HostRequestRateLimiter, {
      allowCreate: Effect.fn("HostRequestRateLimiter.allowCreate")(function* (key: string) {
        const nowMs = yield* Clock.currentTimeMillis;
        if (hostRequestBuckets.size > 4_096) {
          for (const [entryKey, bucket] of hostRequestBuckets) {
            if (bucket.resetAtMs <= nowMs) hostRequestBuckets.delete(entryKey);
          }
        }
        const periodMs = HostRequests.HOST_REQUEST_CREATE_RATE_LIMIT.periodSeconds * 1_000;
        const current = hostRequestBuckets.get(key);
        if (!current || current.resetAtMs <= nowMs) {
          hostRequestBuckets.set(key, { count: 1, resetAtMs: nowMs + periodMs });
          return true;
        }
        if (current.count >= HostRequests.HOST_REQUEST_CREATE_RATE_LIMIT.limit) {
          return false;
        }
        current.count += 1;
        return true;
      }),
    });

    const agentActivityPublishBuckets = new Map<string, { count: number; resetAtMs: number }>();
    const layerAgentActivityPublishRateLimiter = Layer.succeed(
      AgentActivityPublisher.AgentActivityPublishRateLimiter,
      {
        allow: Effect.fn("AgentActivityPublishRateLimiter.allow")(function* (key: string) {
          const nowMs = yield* Clock.currentTimeMillis;
          if (agentActivityPublishBuckets.size > 4_096) {
            for (const [entryKey, bucket] of agentActivityPublishBuckets) {
              if (bucket.resetAtMs <= nowMs) agentActivityPublishBuckets.delete(entryKey);
            }
          }
          const periodMs =
            AgentActivityPublisher.AGENT_ACTIVITY_PUBLISH_RATE_LIMIT.periodSeconds * 1_000;
          const current = agentActivityPublishBuckets.get(key);
          if (!current || current.resetAtMs <= nowMs) {
            agentActivityPublishBuckets.set(key, { count: 1, resetAtMs: nowMs + periodMs });
            return true;
          }
          if (current.count >= AgentActivityPublisher.AGENT_ACTIVITY_PUBLISH_RATE_LIMIT.limit) {
            return false;
          }
          current.count += 1;
          return true;
        }),
      },
    );

    const layerConnectProofRateLimiter = Layer.succeed(
      EnvironmentConnector.ConnectProofRateLimiter,
      {
        allow: Effect.fn("ConnectProofRateLimiter.allow")(function () {
          return Effect.succeed(true);
        }),
      },
    );

    const layerHookRateLimiter = Layer.succeed(HookForwarder.HookRateLimiter, {
      allowHook: Effect.fn("HookRateLimiter.allowHook")(function () {
        return Effect.succeed(true);
      }),
      allowEndpoint: Effect.fn("HookRateLimiter.allowEndpoint")(function () {
        return Effect.succeed(true);
      }),
    });

    const layerNoopMobileTelemetry = Layer.succeed(MobileTelemetry.MobileTelemetry, {
      handle: Effect.fn("MobileTelemetry.handle")(function () {
        return Effect.succeed(HttpServerResponse.empty({ status: 204 }));
      }),
    });

    const layerApp = Layer.mergeAll(
      layerRelayApi.pipe(
        Layer.provide(layerHostRequestRateLimiter),
        Layer.provide(layerAgentActivityPublishRateLimiter),
        Layer.provide(layerConnectProofRateLimiter),
      ),
      HookForwarder.layerApi.pipe(
        Layer.provide(HookForwarder.layer),
        Layer.provide(layerHookRateLimiter),
      ),
      MobileTelemetry.layerApi.pipe(Layer.provide(layerNoopMobileTelemetry)),
      AccountDeletion.layerApi,
    ).pipe(
      Layer.provideMerge(RelayHttpApi.layerClientAuth),
      Layer.provideMerge(RelayHttpApi.layerDpopClientAuth),
      Layer.provideMerge(RelayHttpApi.layerEnvironmentAuth),
      Layer.provide(layerRuntime),
    );

    const layerApiRoutes = env.exposeDocs
      ? Layer.mergeAll(
          HttpApiBuilder.layer(RelayApi, { openapiPath: "/openapi.json" }).pipe(
            Layer.provide(layerApp),
          ),
          HttpApiScalar.layer(RelayApi, { path: "/docs" }),
          RelayHttpApi.layerDocsRedirectRoute,
          layerT4AuthRoutes.pipe(HttpRouter.provideRequest(layerRuntime)),
        )
      : Layer.mergeAll(
          HttpApiBuilder.layer(RelayApi).pipe(Layer.provide(layerApp)),
          layerT4AuthRoutes.pipe(HttpRouter.provideRequest(layerRuntime)),
        );

    const layerServer = HttpRouter.serve(
      Layer.merge(
        layerApiRoutes.pipe(
          Layer.provide([Etag.layerWeak, layerHttpPlatformNotSupported, RelayHttpApi.layerCors]),
        ),
        RelayHttpApi.layerNotFoundRoute,
      ),
      { routerConfig: RelayHttpApi.RELAY_HTTP_ROUTER_CONFIG },
    ).pipe(
      Layer.provide(
        NodeHttpServer.layer(NodeHttp.createServer, { port: env.port, host: env.host }),
      ),
      Layer.provideMerge(layerRuntime),
    );

    const maintenanceSweep = Effect.gen(function* () {
      yield* DpopProofs.DpopProofReplay.pipe(Effect.flatMap((d) => d.pruneExpired));
      yield* AgentActivityRows.AgentActivityRows.pipe(Effect.flatMap((rows) => rows.prune));
      yield* DeliveryAttempts.DeliveryAttempts.pipe(Effect.flatMap((a) => a.pruneExpired));
      yield* HostRequests.HostRequests.pipe(Effect.flatMap((h) => h.pruneExpired));
      yield* T4RelayAuthService.T4RelayAuthService.pipe(Effect.flatMap((a) => a.pruneExpired));
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.logWarning("Standalone relay maintenance sweep failed", { cause }),
      ),
    );

    const runtimeContext = yield* Layer.build(layerServer);
    yield* Effect.logInfo(
      `Standalone relay listening on http://${env.host}:${env.port} (public: ${relayPublicOrigin}, auth: ${t4GoogleAuthEnabled ? (clerkEnabled ? "t4-google+clerk" : "t4-google") : "clerk"}, maxTunnels: ${relaySettings.maxManagedTunnels}, googleSignup: ${!t4GoogleAuthEnabled ? "off" : t4AuthConfigValue.allowPublicSignup ? "public" : `allowlist(${t4AuthConfigValue.allowedEmails.size})`}, userIdAllowlist: ${allowedUserIds.length > 0 ? `${allowedUserIds.length} user(s)` : "open"}, docs: ${env.exposeDocs ? "enabled" : "hidden"}, tunnelDomain: ${relaySettings.managedEndpointBaseDomain ?? "disabled"})`,
    );
    yield* Effect.forkScoped(
      maintenanceSweep.pipe(
        Effect.provide(runtimeContext),
        Effect.repeat(Schedule.spaced("5 minutes")),
      ),
    );
    return yield* Effect.never;
  }),
).pipe(
  Effect.provide(
    Layer.mergeAll(
      FetchHttpClient.layer,
      Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
    ),
  ),
);

NodeRuntime.runMain(program);
