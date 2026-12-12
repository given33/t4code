import * as Layer from "effect/Layer";
import { HttpServer } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";

/** The local server address Serve maps to, without binding a port. */
export const layerServerAddress = (port: number) =>
  Layer.mock(HttpServer.HttpServer)({
    address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", port),
  });
