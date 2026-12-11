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

  /** Whether the request came in on the Tailscale direct port, where only linked sessions may call. */
  const onTlsPort = (request: HttpServerRequest.HttpServerRequest) =>
    PeerTailnetTlsServer.isPeerTailnetTlsRequest(request);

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

  return { onTlsPort, refusal, withRouteHeader };
});
