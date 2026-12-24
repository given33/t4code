import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkTailnetRoute, PeerLinkTransport } from "@t3tools/contracts/peerLink";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { isLocalLoopbackHost, isTailnetHost } from "@t3tools/shared/hostClassification";
import type { TailscaleStatus } from "@t3tools/tailscale";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { RELAY_URL_SECRET } from "../../cloud/config.ts";
import { relayUrlConfig } from "../../cloud/publicConfig.ts";
import * as TailscaleHost from "../../tailscale/TailscaleHost.ts";
import {
  classifyPeerLinkTransport,
  isRfc1918LanAddress,
  isTailnetTlsOrigin,
  isTrustedTailnetSyncSource,
  isValidCertSha256,
  makeLiveTailnetHttpClientFactory,
  parseTailnetTlsOrigin,
  PeerNetworkInterfaces,
  PeerTailnetHttpClientFactory,
  verifyOutboundTailnetRoute,
} from "../tailnetRoute.ts";

const PeerRoutesHttpApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.peerLink)
  .annotateMerge(EnvironmentHttpApi.annotations);

/** Cooldown between best-effort authenticated tailnet route syncs per peer during listing. */
const TAILNET_ROUTE_SYNC_COOLDOWN_MS = 60_000;
/** Short retry cooldown after a transient route-sync failure or timeout. */
const TAILNET_ROUTE_SYNC_FAILURE_COOLDOWN_MS = 10_000;
/** Longer cooldown once a peer confirms it has no active pinned-TLS tailnet route. */
const TAILNET_ROUTE_NONE_COOLDOWN_MS = 300_000;
/** High enough for slow relay/Cloudflare Tunnel cold handshakes so rotated tailnet ports still sync. */
const TAILNET_ROUTE_SYNC_TIMEOUT = Duration.seconds(8);
/** Bounded cold-start wait when Tailscale is active so the first probe/call after restart still uses it. */
const COLD_TAILSCALE_SNAPSHOT_TIMEOUT = Duration.millis(1_500);
/** Short-lived negative backoff after a candidate route fails pre-dispatch, while alternates exist. */
const ROUTE_FAILURE_BACKOFF_MS = 30_000;
/** Cache TTL for relay URLs read from config/secret store during link transport classification. */
const RELAY_URL_CACHE_TTL_MS = 60_000;

/** Whether credentials sent to `url` cross the network unencrypted without tailnet verification. */
export const sendsInClear = (url: string | URL) => {
  const { protocol, hostname } = new URL(url);
  return protocol === "http:" && !isLocalLoopbackHost(hostname) && !isTailnetHost(hostname);
};

/** Plain http off this machine and the tailnet is accepted only for RFC 1918 LAN addresses. */
export const sendsInClearOutsideLan = (url: URL) =>
  sendsInClear(url) && !isRfc1918LanAddress(url.hostname);

/** The origins a link made over `primary` keeps: an encrypted link never drops to plain LAN http. */
export const keptOrigins = (primary: string, origins: ReadonlyArray<string>) =>
  sendsInClear(primary) ? origins : origins.filter((origin) => !sendsInClear(origin));

interface TailnetRow {
  readonly environment_id: string;
  readonly link_secret_name: string;
  readonly secret_name: string | null;
  readonly tailnet_node_id: string | null;
  readonly tailnet_url: string | null;
  readonly tailnet_cert_sha256: string | null;
}

export interface PeerRouteCandidate {
  readonly url: string;
  readonly httpClient: HttpClient.HttpClient;
  /** Set for verified pinned-TLS Tailscale routes; callers must reuse it for that origin. */
  readonly boundTailnetClient: HttpClient.HttpClient | undefined;
}

export interface PeerRouteWin<A> {
  readonly environmentId: EnvironmentId;
  readonly candidate: PeerRouteCandidate;
  readonly value: A;
  readonly latencyMs: number;
  readonly hasAlternateUrls: boolean;
}

type PendingCandidate =
  | {
      readonly kind: "tailnet";
      readonly url: string;
      readonly localIpv4: string;
      readonly certSha256: string;
    }
  | { readonly kind: "plain"; readonly url: string };

type SnapshotMode = "snapshot-only" | "warm-bounded" | "full";

/**
 * T4 pinned-TLS Tailscale direct routes for peer links: learns each linked peer's
 * `https://100.x:<port>` route over the authenticated link, keeps it in `t4_peer_link_tailnet`
 * (outside upstream migrations), and races it alongside the link's stored addresses.
 */
export const makePeerTailnetRoutes = Effect.fn("PeerTailnetRoutes.make")(function* (
  peerHttpClient: HttpClient.HttpClient,
) {
  const sql = yield* SqlClient.SqlClient;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const tailscaleHost = yield* Effect.serviceOption(TailscaleHost.TailscaleHost);
  const customTailnetClientFactory = yield* Effect.serviceOption(PeerTailnetHttpClientFactory);
  const tailnetClientFactory = Option.isSome(customTailnetClientFactory)
    ? customTailnetClientFactory.value
    : yield* makeLiveTailnetHttpClientFactory;
  const backgroundSyncFibers = yield* FiberSet.make();
  const readNetworkInterfaces = yield* PeerNetworkInterfaces;

  // Upgrade any pre-pinning dev table in place (purely a regenerable route cache).
  yield* Effect.gen(function* () {
    const columns = yield* sql<{ readonly name: string }>`
      PRAGMA table_info(t4_peer_link_tailnet)
    `;
    if (columns.length > 0) {
      const names = new Set(columns.map((column) => column.name));
      if (
        !names.has("secret_name") ||
        !names.has("tailnet_cert_sha256") ||
        !names.has("route_epoch")
      ) {
        yield* sql`DROP TABLE IF EXISTS t4_peer_link_tailnet`;
      }
    }
    yield* sql`
      CREATE TABLE IF NOT EXISTS t4_peer_link_tailnet (
        environment_id TEXT PRIMARY KEY,
        secret_name TEXT NOT NULL,
        tailnet_node_id TEXT NOT NULL,
        tailnet_url TEXT NOT NULL,
        tailnet_cert_sha256 TEXT NOT NULL,
        route_epoch INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      )
    `;
  }).pipe(Effect.ignoreCause({ log: true }));

  const routeSyncNextAllowedByEnv = new Map<string, number>();
  const inFlightSyncEnvs = new Set<string>();
  const failedRouteBackoffUntil = new Map<string, number>();
  const lastSavedTailnetByEnv = new Map<
    string,
    { readonly secretName: string; readonly key: string; readonly epoch: number }
  >();
  let relayUrlsCache: {
    readonly urls: ReadonlyArray<string>;
    readonly expiresAtMs: number;
  } | null = null;

  const clearRouteBackoffsForEnv = (environmentId: EnvironmentId) => {
    const prefix = `${environmentId} `;
    for (const key of failedRouteBackoffUntil.keys()) {
      if (key.startsWith(prefix)) failedRouteBackoffUntil.delete(key);
    }
  };

  const forgetCaches = (environmentId: EnvironmentId) => {
    lastSavedTailnetByEnv.delete(environmentId);
    routeSyncNextAllowedByEnv.delete(environmentId);
    clearRouteBackoffsForEnv(environmentId);
  };

  const readTailscaleSnapshot = (mode: SnapshotMode): Effect.Effect<TailscaleStatus | null> =>
    Option.isNone(tailscaleHost)
      ? Effect.succeed(null)
      : Effect.gen(function* () {
          const snapshot = yield* tailscaleHost.value.snapshot;
          if (snapshot !== null || mode === "snapshot-only") return snapshot;
          if (!(yield* tailscaleHost.value.inUse)) return null;
          const read = tailscaleHost.value.status.pipe(Effect.orElseSucceed(() => null));
          if (mode === "full") return yield* read;
          return yield* read.pipe(
            Effect.timeoutOption(COLD_TAILSCALE_SNAPSHOT_TIMEOUT),
            Effect.map(Option.getOrElse(() => null)),
          );
        });

  const readRelayUrls: Effect.Effect<ReadonlyArray<string>> = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if (relayUrlsCache !== null && nowMs < relayUrlsCache.expiresAtMs) {
      return relayUrlsCache.urls;
    }
    const urls = new Set<string>();
    const configured = yield* relayUrlConfig.pipe(Effect.option);
    if (Option.isSome(configured)) urls.add(configured.value);
    const stored = yield* secrets.get(RELAY_URL_SECRET).pipe(Effect.orElseSucceed(Option.none));
    if (Option.isSome(stored)) {
      const value = new TextDecoder().decode(stored.value).trim();
      if (value !== "") urls.add(value);
    }
    const resolved = [...urls];
    relayUrlsCache = { urls: resolved, expiresAtMs: nowMs + RELAY_URL_CACHE_TTL_MS };
    return resolved;
  });

  const readLinkRoutes = sql<TailnetRow>`
    SELECT
      l.environment_id AS environment_id,
      l.secret_name AS link_secret_name,
      t.secret_name AS secret_name,
      t.tailnet_node_id AS tailnet_node_id,
      t.tailnet_url AS tailnet_url,
      t.tailnet_cert_sha256 AS tailnet_cert_sha256
    FROM peer_environment_links l
    LEFT JOIN t4_peer_link_tailnet t ON t.environment_id = l.environment_id
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.map((rows) => new Map(rows.map((row) => [row.environment_id, row] as const))),
    Effect.orElseSucceed(() => new Map<string, TailnetRow>()),
  );

  const clientFor = (origin: string, client: HttpClient.HttpClient) =>
    HttpApiClient.make(PeerRoutesHttpApi, { baseUrl: origin }).pipe(
      Effect.provideService(HttpClient.HttpClient, client),
    );

  const saveTailnetBinding = Effect.fn("PeerTailnetRoutes.saveTailnetBinding")(
    function* (
      environmentId: EnvironmentId,
      route: PeerLinkTailnetRoute | null,
      options?: {
        readonly secretName?: string | undefined;
        readonly epoch?: number | undefined;
        readonly sourceUrl?: string | undefined;
      },
    ) {
      if (options?.sourceUrl !== undefined) {
        if (route === null) {
          // Contradictory `none` arriving over the tailnet route itself, or over untrusted plain LAN HTTP, is ignored.
          if (
            isTailnetTlsOrigin(options.sourceUrl) ||
            !isTrustedTailnetSyncSource(options.sourceUrl)
          ) {
            return;
          }
        } else if (
          !isTrustedTailnetSyncSource(options.sourceUrl) &&
          !isTailnetTlsOrigin(options.sourceUrl)
        ) {
          return;
        }
      }
      let secretName = options?.secretName;
      if (secretName === undefined) {
        const current = yield* sql<{ readonly secret_name: string }>`
          SELECT secret_name FROM peer_environment_links WHERE environment_id = ${environmentId}
        `;
        if (current[0] === undefined) return;
        secretName = current[0].secret_name;
      }
      const epoch = Math.max(0, Math.floor(options?.epoch ?? route?.epoch ?? 0));
      let nodeId = "";
      let origin = "";
      let certSha256 = "";
      if (route !== null) {
        const parsed = parseTailnetTlsOrigin(route.url);
        const trimmedNodeId = route.nodeId.trim();
        const normalizedSha = route.certSha256.trim().toLowerCase();
        if (parsed === null || trimmedNodeId === "" || !isValidCertSha256(normalizedSha)) {
          return;
        }
        nodeId = trimmedNodeId;
        origin = parsed.origin;
        certSha256 = normalizedSha;
      }
      const dedupeKey = `${nodeId}|${origin}|${certSha256}`;
      const cached = lastSavedTailnetByEnv.get(environmentId);
      if (
        cached !== undefined &&
        cached.secretName === secretName &&
        cached.key === dedupeKey &&
        cached.epoch >= epoch
      ) {
        return;
      }
      const now = yield* DateTime.now;
      const written = yield* sql<{ readonly secret_name: string }>`
        INSERT INTO t4_peer_link_tailnet (
          environment_id, secret_name, tailnet_node_id, tailnet_url, tailnet_cert_sha256, route_epoch, updated_at
        )
        SELECT
          ${environmentId}, ${secretName}, ${nodeId}, ${origin}, ${certSha256}, ${epoch}, ${DateTime.formatIso(now)}
        WHERE EXISTS (
          SELECT 1 FROM peer_environment_links
          WHERE environment_id = ${environmentId} AND secret_name = ${secretName}
        )
        ON CONFLICT (environment_id) DO UPDATE SET
          secret_name = excluded.secret_name,
          tailnet_node_id = excluded.tailnet_node_id,
          tailnet_url = excluded.tailnet_url,
          tailnet_cert_sha256 = excluded.tailnet_cert_sha256,
          route_epoch = excluded.route_epoch,
          updated_at = excluded.updated_at
        WHERE
          excluded.secret_name != t4_peer_link_tailnet.secret_name
          OR excluded.route_epoch >= t4_peer_link_tailnet.route_epoch
        RETURNING secret_name
      `;
      if (written.length === 0) return;
      lastSavedTailnetByEnv.set(environmentId, { secretName, key: dedupeKey, epoch });
      if (origin !== "" && (cached === undefined || cached.key !== dedupeKey)) {
        clearRouteBackoffsForEnv(environmentId);
      }
    },
    Effect.ignoreCause({ log: true }),
  );

  const materializeCandidates = Effect.fn("PeerTailnetRoutes.materializeCandidates")(function* (
    pendingList: ReadonlyArray<PendingCandidate>,
  ): Effect.fn.Return<ReadonlyArray<PeerRouteCandidate>> {
    const candidates: Array<PeerRouteCandidate> = [];
    for (const pending of pendingList) {
      if (pending.kind === "plain") {
        candidates.push({
          url: pending.url,
          httpClient: peerHttpClient,
          boundTailnetClient: undefined,
        });
        continue;
      }
      const boundClient = yield* tailnetClientFactory
        .clientForPinnedTailnet({ localAddress: pending.localIpv4, certSha256: pending.certSha256 })
        .pipe(Effect.option);
      if (Option.isNone(boundClient)) continue;
      candidates.push({
        url: pending.url,
        httpClient: boundClient.value,
        boundTailnetClient: boundClient.value,
      });
    }
    return candidates;
  });

  /**
   * Admits pinned-TLS `https://100.x:<port>` only after fail-closed verification of secret_name,
   * stableNodeId, certSha256, and local Tailscale IP. Backed-off origins stay in a fallback list.
   */
  const isDirectOriginUrl = (url: string): boolean => {
    if (isTailnetTlsOrigin(url)) return true;
    const parsed = URL.parse(url);
    if (parsed === null) return false;
    return (
      isLocalLoopbackHost(parsed.hostname) ||
      isTailnetHost(parsed.hostname) ||
      isRfc1918LanAddress(parsed.hostname)
    );
  };

  const eligibleCandidatesFor = (input: {
    readonly environmentId: EnvironmentId;
    readonly urls: ReadonlyArray<string>;
    readonly row: TailnetRow | undefined;
    readonly status: TailscaleStatus | null;
    readonly nowMs: number;
    readonly excludeUrls?: ReadonlySet<string> | undefined;
    readonly directOnly?: boolean | undefined;
  }) => {
    const interfaces = readNetworkInterfaces();
    const row = input.row;
    const binding =
      row !== undefined &&
      row.secret_name === row.link_secret_name &&
      row.tailnet_url !== null &&
      row.tailnet_url !== "" &&
      row.tailnet_node_id !== null &&
      row.tailnet_node_id !== "" &&
      row.tailnet_cert_sha256 !== null &&
      isValidCertSha256(row.tailnet_cert_sha256)
        ? {
            url: row.tailnet_url,
            nodeId: row.tailnet_node_id,
            certSha256: row.tailnet_cert_sha256,
          }
        : undefined;
    const rawUrls = [...(binding === undefined ? [] : [binding.url]), ...input.urls];
    const seen = new Set<string>();
    const active: Array<PendingCandidate> = [];
    const backedOff: Array<PendingCandidate> = [];
    for (const url of rawUrls) {
      if (seen.has(url) || input.excludeUrls?.has(url) === true) continue;
      seen.add(url);
      if (input.directOnly === true && !isDirectOriginUrl(url)) continue;
      let pending: PendingCandidate;
      if (isTailnetTlsOrigin(url)) {
        const verified = verifyOutboundTailnetRoute({
          url,
          expectedNodeId: binding?.nodeId ?? null,
          expectedCertSha256: binding?.certSha256 ?? null,
          status: input.status,
          interfaces,
        });
        if (verified === null) continue;
        pending = {
          kind: "tailnet",
          url: verified.origin,
          localIpv4: verified.localIpv4,
          certSha256: verified.certSha256,
        };
      } else {
        const parsed = URL.parse(url);
        if (parsed === null || sendsInClearOutsideLan(parsed)) continue;
        pending = { kind: "plain", url };
      }
      const backoffKey = `${input.environmentId} ${pending.url}`;
      const backoffUntil = failedRouteBackoffUntil.get(backoffKey);
      if (backoffUntil !== undefined && input.nowMs < backoffUntil) {
        backedOff.push(pending);
      } else {
        if (backoffUntil !== undefined) failedRouteBackoffUntil.delete(backoffKey);
        active.push(pending);
      }
    }
    return { active, backedOff };
  };

  const syncTailnetRouteOverLink = Effect.fn("PeerTailnetRoutes.syncTailnetRouteOverLink")(
    function* (
      environmentId: EnvironmentId,
      secretName: string,
      origin: string,
      token: string,
      client: HttpClient.HttpClient,
    ): Effect.fn.Return<Option.Option<PeerLinkTailnetRoute | null>> {
      if (!isTrustedTailnetSyncSource(origin)) return Option.none();
      const fetched = yield* clientFor(origin, client).pipe(
        Effect.flatMap((api) =>
          api.peerLink.routes({ headers: { authorization: `Bearer ${token}` } }),
        ),
        Effect.timeout(TAILNET_ROUTE_SYNC_TIMEOUT),
        Effect.option,
      );
      if (Option.isNone(fetched)) return Option.none();
      // A cold/transient snapshot on the peer reports `known: false`; preserve existing binding.
      if (fetched.value.known === false) return Option.none();
      const route = fetched.value.tailnet;
      yield* saveTailnetBinding(environmentId, route, {
        secretName,
        epoch: fetched.value.epoch ?? route?.epoch,
        sourceUrl: origin,
      });
      return Option.some(route);
    },
  );

  const scheduleBackgroundTailnetSync = Effect.fn("PeerTailnetRoutes.scheduleBackgroundSync")(
    function* (input: {
      readonly environmentId: EnvironmentId;
      readonly secretName: string;
      readonly origin: string;
      readonly httpClient: HttpClient.HttpClient;
    }) {
      if (inFlightSyncEnvs.has(input.environmentId)) return;
      const nowMs = yield* Clock.currentTimeMillis;
      if (nowMs < (routeSyncNextAllowedByEnv.get(input.environmentId) ?? 0)) return;
      inFlightSyncEnvs.add(input.environmentId);
      routeSyncNextAllowedByEnv.set(input.environmentId, nowMs + TAILNET_ROUTE_SYNC_COOLDOWN_MS);
      yield* FiberSet.run(
        backgroundSyncFibers,
        Effect.gen(function* () {
          const tokenBytes = yield* secrets
            .get(input.secretName)
            .pipe(Effect.orElseSucceed(Option.none));
          if (Option.isNone(tokenBytes)) return;
          const synced = yield* syncTailnetRouteOverLink(
            input.environmentId,
            input.secretName,
            input.origin,
            new TextDecoder().decode(tokenBytes.value),
            input.httpClient,
          );
          if (Option.isSome(synced) && synced.value !== null) return;
          const finishedMs = yield* Clock.currentTimeMillis;
          routeSyncNextAllowedByEnv.set(
            input.environmentId,
            finishedMs +
              (Option.isNone(synced)
                ? TAILNET_ROUTE_SYNC_FAILURE_COOLDOWN_MS
                : TAILNET_ROUTE_NONE_COOLDOWN_MS),
          );
        }).pipe(
          Effect.ensuring(Effect.sync(() => inFlightSyncEnvs.delete(input.environmentId))),
          Effect.ignoreCause({ log: true }),
        ),
      );
    },
  );

  /**
   * A point-in-time view of every link's routes: races a link's verified candidates,
   * preferring ones not backed off, and classifies the winner's transport.
   */
  const view = Effect.fn("PeerTailnetRoutes.view")(function* (mode: SnapshotMode) {
    const [nowMs, rows, tailscaleStatus, relayUrls] = yield* Effect.all([
      Clock.currentTimeMillis,
      readLinkRoutes,
      readTailscaleSnapshot(mode),
      readRelayUrls,
    ]);
    const transportOf = (url: string): PeerLinkTransport =>
      classifyPeerLinkTransport({ url, tailscaleStatus, relayUrls });

    const race = Effect.fn("PeerTailnetRoutes.race")(function* <A, E, R>(
      link: { readonly environmentId: EnvironmentId; readonly urls: ReadonlyArray<string> },
      attempt: (candidate: PeerRouteCandidate) => Effect.Effect<A, E, R>,
      options?: {
        readonly timeout?: Duration.Duration;
        readonly excludeUrls?: ReadonlySet<string> | undefined;
        readonly directOnly?: boolean | undefined;
      },
    ): Effect.fn.Return<Option.Option<PeerRouteWin<A>>, never, R> {
      const { active, backedOff } = eligibleCandidatesFor({
        environmentId: link.environmentId,
        urls: link.urls,
        row: rows.get(link.environmentId),
        status: tailscaleStatus,
        nowMs,
        excludeUrls: options?.excludeUrls,
        directOnly: options?.directOnly,
      });
      const attemptTimed = (candidate: PeerRouteCandidate) => {
        const startedAt = performance.now();
        return attempt(candidate).pipe(
          Effect.map((value) => ({
            candidate,
            value,
            latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
          })),
        );
      };
      const raceGroup = (candidates: ReadonlyArray<PeerRouteCandidate>) => {
        // A race over no addresses never settles.
        if (candidates.length === 0) return Effect.succeedNone;
        const raced = Effect.raceAll(candidates.map(attemptTimed)).pipe(Effect.option);
        return options?.timeout === undefined
          ? raced
          : raced.pipe(Effect.timeoutOption(options.timeout), Effect.map(Option.flatten));
      };
      const primary = yield* raceGroup(yield* materializeCandidates(active));
      const answered =
        Option.isSome(primary) || backedOff.length === 0
          ? primary
          : yield* raceGroup(yield* materializeCandidates(backedOff));
      if (Option.isNone(answered)) return Option.none();
      failedRouteBackoffUntil.delete(`${link.environmentId} ${answered.value.candidate.url}`);
      return Option.some({
        ...answered.value,
        environmentId: link.environmentId,
        hasAlternateUrls: active.length + backedOff.length > 1,
      });
    });

    /**
     * The summary fields for a link that answered. Links paired before Tailscale direct was
     * enabled learn or refresh the peer's pinned-TLS route in the background.
     */
    const reached = Effect.fn("PeerTailnetRoutes.reached")(function* (win: PeerRouteWin<unknown>) {
      const { url, httpClient } = win.candidate;
      const secretName = rows.get(win.environmentId)?.link_secret_name;
      if (
        secretName !== undefined &&
        !isTailnetTlsOrigin(url) &&
        isTrustedTailnetSyncSource(url) &&
        tailscaleStatus?.backendState === "Running"
      ) {
        yield* scheduleBackgroundTailnetSync({
          environmentId: win.environmentId,
          secretName,
          origin: url,
          httpClient,
        });
      }
      return { latencyMs: win.latencyMs, activeUrl: url, activeTransport: transportOf(url) };
    });

    /** The extra fields a resolved link carries for its winning route. */
    const resolved = (win: PeerRouteWin<unknown>, secretName: string) => ({
      transport: transportOf(win.candidate.url),
      ...(win.candidate.boundTailnetClient === undefined
        ? {}
        : { httpClient: win.candidate.boundTailnetClient }),
      hasAlternateUrls: win.hasAlternateUrls,
      secretName,
    });

    return { race, reached, resolved };
  });

  /** After a link is (re)made: drop stale routes and learn the peer's route over the new link. */
  const linked = Effect.fn("PeerTailnetRoutes.linked")(function* (input: {
    readonly environmentId: EnvironmentId;
    readonly secretName: string;
    readonly primary: string;
    readonly token: string;
  }) {
    yield* sql`
      DELETE FROM t4_peer_link_tailnet
      WHERE environment_id = ${input.environmentId} AND secret_name != ${input.secretName}
    `.pipe(Effect.asVoid, Effect.ignoreCause({ log: true }));
    forgetCaches(input.environmentId);
    if (!isTrustedTailnetSyncSource(input.primary)) return;
    const localTailscale = yield* readTailscaleSnapshot("full");
    if (localTailscale?.backendState !== "Running") return;
    yield* syncTailnetRouteOverLink(
      input.environmentId,
      input.secretName,
      input.primary,
      input.token,
      peerHttpClient,
    );
  });

  /** After a link is forgotten. */
  const unlinked = (environmentId: EnvironmentId) =>
    sql`DELETE FROM t4_peer_link_tailnet WHERE environment_id = ${environmentId}`.pipe(
      Effect.asVoid,
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(Effect.sync(() => forgetCaches(environmentId))),
    );

  const recordRouteFailure = (environmentId: EnvironmentId, url: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.tap((nowMs) =>
        Effect.sync(() => {
          failedRouteBackoffUntil.set(`${environmentId} ${url}`, nowMs + ROUTE_FAILURE_BACKOFF_MS);
        }),
      ),
      Effect.asVoid,
    );

  return {
    view,
    linked,
    unlinked,
    service: {
      recordTailnetRoute: saveTailnetBinding,
      recordRouteFailure,
      awaitRouteSync: FiberSet.awaitEmpty(backgroundSyncFibers),
    },
  };
});

export type PeerRouteView = Effect.Success<
  ReturnType<Effect.Success<ReturnType<typeof makePeerTailnetRoutes>>["view"]>
>;
