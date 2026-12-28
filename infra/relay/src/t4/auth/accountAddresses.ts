import { createClerkClient } from "@clerk/backend";
import { hostRequestAddressDigest } from "@t3tools/shared/hostRequest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import * as RelayConfiguration from "../../Config.ts";
import * as HostRequests from "../../environments/HostRequests.ts";
import * as T4RelayAuthService from "./service.ts";

/**
 * Resolves verified email digests from T4 relay auth identities first, falling back
 * to Clerk's user API only when Clerk secret key is configured and no T4 identity exists.
 */
export const layerT4AccountAddresses = Layer.effect(
  HostRequests.AccountAddresses,
  Effect.gen(function* () {
    const config = yield* RelayConfiguration.RelayConfiguration;
    const t4Auth = yield* T4RelayAuthService.T4RelayAuthService;
    const clerkSecretKey = Redacted.value(config.clerkSecretKey).trim();

    const verifiedDigests = Effect.fn("T4AccountAddresses.verifiedDigests")(function* (
      userId: string,
    ) {
      if (t4Auth.isEnabled) {
        const t4Digests = yield* t4Auth.verifiedEmailDigests(userId);
        if (t4Digests.length > 0 || clerkSecretKey.length === 0) {
          return t4Digests;
        }
      }
      if (clerkSecretKey.length === 0) {
        return [];
      }
      return yield* Effect.tryPromise({
        try: async () => {
          const client = createClerkClient({
            secretKey: clerkSecretKey,
            publishableKey: config.clerkPublishableKey,
          });
          const user = await client.users.getUser(userId);
          return user.emailAddresses
            .filter((address) => address.verification?.status === "verified")
            .map((address) => hostRequestAddressDigest(address.emailAddress));
        },
        catch: (cause) => new HostRequests.HostRequestDirectoryError({ cause }),
      });
    });

    return HostRequests.AccountAddresses.of({
      listDigests: verifiedDigests,
      storedDigests: verifiedDigests,
      verifiedDigests,
    });
  }),
);
