import { isLocalLoopbackHost, isTailnetHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as ServerConfig from "../../config.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as TailscaleHost from "../../tailscale/TailscaleHost.ts";
import * as PeerTailnetTlsServer from "../PeerTailnetTlsServer.ts";
import {
  formatTailnetRouteHeader,
  isRfc1918LanAddress,
  PeerNetworkInterfaces,
  resolveSelfPeerTailnetRoute,
} from "../tailnetRoute.ts";

const peerLinkOnlyOnTailnetTlsPort = HttpServerResponse.jsonUnsafe(
  {
    error: "peer_link_required",
    message: "Only linked environment sessions are accepted on the Tailscale direct port.",
  },
  { status: 403, headers: { "cache-control": "no-store" } },
);

type Client = { readonly linked?: boolean | undefined } | undefined;

/**
 * T4 `/mcp` hooks for pinned-TLS Tailscale direct peer links: the dedicated TLS port serves only
 * linked-environment sessions, and linked responses advertise this host's current route.
 */
export const makePeerTailnetMcpAuth = Effect.gen(function* () {
  const tlsEndpoint = yield* Effect.serviceOption(PeerTailnetTlsServer.PeerTailnetTlsEndpoint);
  const tailscaleHost = yield* Effect.serviceOption(TailscaleHost.TailscaleHost);
  const serverConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const stateDir = Option.isSome(serverConfig) ? serverConfig.value.stateDir : undefined;
  const readInterfaces = yield* PeerNetworkInterfaces;
  const disabledEpoch = Option.isNone(tlsEndpoint)
    ? PeerTailnetTlsServer.tryNextPeerTailnetRouteEpoch(stateDir)
    : undefined;

  const stripHostPort = (raw: string | undefined): string | null => {
    if (!raw) return null;
    const first = raw.split(",")[0]?.trim().toLowerCase() ?? "";
    if (!first) return null;
    if (first.startsWith("[")) {
      const close = first.indexOf("]");
      return close > 1 ? first.slice(1, close) : null;
    }
    const colon = first.indexOf(":");
    const host = (colon === -1 ? first : first.slice(0, colon)).replace(/^::ffff:/, "");
    return host.length > 0 ? host : null;
  };

  const isDirectHost = (host: string | null): boolean =>
    host !== null &&
    (isLocalLoopbackHost(host) || isTailnetHost(host) || isRfc1918LanAddress(host));

  /** Whether the request came in on the Tailscale direct port, where only linked sessions may call. */
  const onTlsPort = (request: HttpServerRequest.HttpServerRequest) =>
    PeerTailnetTlsServer.isPeerTailnetTlsRequest(request);

  /** Whether an inbound linked MCP request arrived directly over loopback, LAN, or Tailscale. */
  const isDirectRequest = (request: HttpServerRequest.HttpServerRequest): boolean => {
    if (onTlsPort(request)) return true;
    const headers = request.headers;
    if (headers["cf-ray"] !== undefined || headers["cf-connecting-ip"] !== undefined) {
      return false;
    }
    const hostHeader = stripHostPort(headers["x-forwarded-host"] ?? headers.host);
    if (!isDirectHost(hostHeader)) return false;
    if (headers["x-forwarded-for"] !== undefined || headers.forwarded !== undefined) {
      // Allow local Tailscale Serve forwarding (*.ts.net) while failing closed on other proxies.
      return hostHeader !== null && isTailnetHost(hostHeader);
    }
    const remote = Option.getOrUndefined(request.remoteAddress);
    if (remote === undefined) return true;
    return isDirectHost(stripHostPort(remote));
  };

  /** The refusal for a non-linked session on the Tailscale direct port, if any. */
  const refusal = (request: HttpServerRequest.HttpServerRequest, client: Client) =>
    onTlsPort(request) && client?.linked !== true ? peerLinkOnlyOnTailnetTlsPort : undefined;

  /** Computed after the tool ran so slow calls emit the current epoch/route. */
  const withRouteHeader = Effect.fn("PeerTailnetMcpAuth.withRouteHeader")(function* (
    response: HttpServerResponse.HttpServerResponse,
    client: Client,
  ) {
    if (client?.linked !== true) return response;
    const route = yield* resolveSelfPeerTailnetRoute({
      tlsEndpoint,
      tailscaleHost,
      readInterfaces,
      ...(disabledEpoch === undefined ? {} : { disabledEpoch }),
    });
    return Option.isNone(route)
      ? response
      : HttpServerResponse.setHeader(
          response,
          McpInvocationContext.LINK_TAILNET_ROUTE_HEADER,
          formatTailnetRouteHeader(route.value),
        );
  });

  return { onTlsPort, isDirectRequest, refusal, withRouteHeader };
});
