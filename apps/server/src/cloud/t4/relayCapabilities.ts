import { RelayHealthResponse } from "@t3tools/contracts/relay";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import { isOfficialRelayOrigin } from "@t3tools/shared/t4RelayAuth";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

const decodeHealth = Schema.decodeUnknownOption(RelayHealthResponse);

export const makeRelayCapabilities = Effect.fn("T4.makeRelayCapabilities")(function* (
  client: HttpClient.HttpClient,
) {
  // Settings refresh the link repeatedly. Probe only the linked Relay, without any session headers.
  const cache = yield* Cache.makeWith(
    (origin: string) =>
      HttpClientRequest.get(origin + "/health").pipe(
        client.execute,
        Effect.flatMap((response) =>
          response.status === 200 ? response.json : Effect.succeed(null),
        ),
        Effect.map((raw) => Option.getOrNull(decodeHealth(raw))),
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => null),
      ),
    {
      capacity: 4,
      timeToLive: (exit) => (Exit.isSuccess(exit) && exit.value?.ok ? "5 minutes" : "15 seconds"),
    },
  );
  return Effect.fn("T4.relayCapabilities")(function* (value: string | null) {
    const origin = value && normalizeSecureRelayUrl(value);
    if (!origin || isOfficialRelayOrigin(origin)) return undefined;
    const health = yield* Cache.get(cache, origin);
    return health?.ok ? health.capabilities : undefined;
  });
});
