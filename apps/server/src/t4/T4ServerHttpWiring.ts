import type * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { keepIdleConnections } from "../httpResponseErrorGuard.ts";
import * as PeerTailnetTlsServer from "../peer/PeerTailnetTlsServer.ts";
import { makeTailnetConnectionFilter } from "../startupAccess.ts";
import type * as TailscaleHost from "../tailscale/TailscaleHost.ts";

export function makeT4TailnetSocketFilter(input: {
  readonly clock: Clock.Clock;
  readonly tailscaleHost: TailscaleHost.TailscaleHost["Service"];
  readonly runSync: <A, E>(effect: Effect.Effect<A, E, never>) => A;
}) {
  return makeTailnetConnectionFilter({
    now: () => input.clock.currentTimeMillisUnsafe(),
    readStatusLocalIpv4: input.tailscaleHost.currentLocalIpv4Addresses,
    onRead: () => {
      input.runSync(input.tailscaleHost.snapshot);
    },
  });
}

export function makeT4PeerTailnetTlsLayer(input: {
  readonly enabled: boolean;
  readonly stateDir: string;
  readonly makeFilter: () => ReturnType<typeof makeTailnetConnectionFilter>;
  readonly getPrimaryHttpServer: () => ReturnType<typeof keepIdleConnections> | undefined;
}) {
  return Layer.effect(
    PeerTailnetTlsServer.PeerTailnetTlsEndpoint,
    input.enabled
      ? PeerTailnetTlsServer.startPeerTailnetTlsServer({
          stateDir: input.stateDir,
          acceptsConnection: input.makeFilter(),
          onRequest: (req, res) => {
            const primaryHttpServer = input.getPrimaryHttpServer();
            if (primaryHttpServer !== undefined) {
              primaryHttpServer.emit("request", req, res);
            } else {
              res.writeHead(503, { "cache-control": "no-store" });
              res.end();
            }
          },
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning("Could not start peer-link Tailscale TLS listener.", {
              cause,
            }).pipe(
              Effect.as(
                PeerTailnetTlsServer.makePeerTailnetTlsEndpoint({
                  port: 0,
                  certSha256: "",
                  stateDir: input.stateDir,
                }),
              ),
            ),
          ),
        )
      : Effect.succeed(
          PeerTailnetTlsServer.makePeerTailnetTlsEndpoint({
            port: 0,
            certSha256: "",
            stateDir: input.stateDir,
          }),
        ),
  );
}
