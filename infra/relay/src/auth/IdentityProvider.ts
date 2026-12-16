import { createClerkClient, verifyToken } from "@clerk/backend";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as RelayConfiguration from "../Config.ts";

export class IdentityProviderError extends Schema.TaggedError<IdentityProviderError>()(
  "IdentityProviderError",
  {
    operation: Schema.Literals(["verify_session_token", "verify_oauth_token", "get_user"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Identity provider ${this.operation} failed`;
  }
}

export interface IdentityUserEmails {
  readonly primaryEmail: string | null;
  readonly verifiedEmails: ReadonlyArray<string>;
}

export class IdentityProvider extends Context.Service<
  IdentityProvider,
  {
    readonly verifySessionToken: (
      token: string,
    ) => Effect.Effect<{ readonly sub?: string; readonly aud?: unknown }, IdentityProviderError>;
    readonly verifyOAuthToken: (
      token: string,
    ) => Effect.Effect<{ readonly sub: string }, IdentityProviderError>;
    readonly getUserEmails: (
      userId: string,
    ) => Effect.Effect<IdentityUserEmails, IdentityProviderError>;
  }
>()("t3code-relay/auth/IdentityProvider") {}

const makeClerk = Effect.gen(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  // T4 self-hosted relays may verify sessions with a Clerk JWT public key instead of a secret.
  const secretKey = Redacted.value(config.clerkSecretKey).trim();
  const useJwtKey =
    secretKey.length === 0 &&
    typeof config.clerkJwtKey === "string" &&
    config.clerkJwtKey.length > 0;
  const makeClient = () =>
    createClerkClient({
      secretKey,
      publishableKey: config.clerkPublishableKey,
    });

  return IdentityProvider.of({
    verifySessionToken: Effect.fn("IdentityProvider.verifySessionToken")(function* (token) {
      if (secretKey.length === 0 && !useJwtKey) {
        return yield* new IdentityProviderError({
          operation: "verify_session_token",
          cause: "clerk_disabled",
        });
      }
      return yield* Effect.tryPromise({
        try: () =>
          verifyToken(
            token,
            useJwtKey
              ? { jwtKey: config.clerkJwtKey, audience: config.clerkJwtAudience }
              : { secretKey, audience: config.clerkJwtAudience },
          ),
        catch: (cause) => new IdentityProviderError({ operation: "verify_session_token", cause }),
      });
    }),
    verifyOAuthToken: Effect.fn("IdentityProvider.verifyOAuthToken")(function* (token) {
      if (secretKey.length === 0) {
        return yield* new IdentityProviderError({
          operation: "verify_oauth_token",
          cause: "oauth_requires_clerk_secret_key",
        });
      }
      return yield* Effect.tryPromise({
        try: async () => {
          const state = await makeClient().authenticateRequest(
            new Request(config.relayIssuer, {
              headers: { authorization: `Bearer ${token}` },
            }),
            { acceptsToken: "oauth_token" },
          );
          const auth = state.toAuth();
          if (!state.isAuthenticated || !auth.userId) {
            throw new Error("OAuth token is not authenticated.");
          }
          return { sub: auth.userId };
        },
        catch: (cause) => new IdentityProviderError({ operation: "verify_oauth_token", cause }),
      });
    }),
    getUserEmails: Effect.fn("IdentityProvider.getUserEmails")(function* (userId) {
      return yield* Effect.tryPromise({
        try: async () => {
          const user = await makeClient().users.getUser(userId);
          return {
            primaryEmail: user.primaryEmailAddress?.emailAddress ?? null,
            verifiedEmails: user.emailAddresses
              .filter((address) => address.verification?.status === "verified")
              .map((address) => address.emailAddress),
          };
        },
        catch: (cause) => new IdentityProviderError({ operation: "get_user", cause }),
      });
    }),
  });
});

export const layerClerk = Layer.effect(IdentityProvider, makeClerk);
