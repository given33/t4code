import {
  normalizeRelayIssuer,
  RELAY_T4_SESSION_TYP,
  type RelayJwtError,
} from "@t3tools/shared/relayJwt";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as CloudMintSigner from "../../auth/CloudMintSigner.ts";
import * as RelayConfiguration from "../../Config.ts";

export const T4_SESSION_TOKEN_MAX_AGE = "25 minutes";

const T4SessionAccessClaimsSchema = Schema.Struct({
  iss: Schema.String,
  aud: Schema.String,
  sub: Schema.String,
  sid: Schema.String,
  jti: Schema.String,
  client_id: Schema.String,
  iat: Schema.Int,
  exp: Schema.Int,
  cnf: Schema.optionalKey(Schema.Struct({ jkt: Schema.String })),
});
export type T4SessionAccessClaims = typeof T4SessionAccessClaimsSchema.Type;

export class T4RelayAuthTokens extends Context.Service<
  T4RelayAuthTokens,
  {
    readonly issueAccessToken: (input: {
      readonly userId: string;
      readonly sessionId: string;
      readonly jti: string;
      readonly clientId: string;
      readonly dpopJkt?: string | null;
      readonly issuedAtEpochSeconds: number;
      readonly expiresAtEpochSeconds: number;
    }) => Effect.Effect<string, RelayJwtError>;
    readonly verifyAccessToken: (
      token: string,
    ) => Effect.Effect<T4SessionAccessClaims | null>;
    readonly issueDisplayIdToken: (input: {
      readonly userId: string;
      readonly clientId: string;
      readonly email: string | null;
      readonly name: string | null;
      readonly picture: string | null;
      readonly issuedAtEpochSeconds: number;
      readonly expiresAtEpochSeconds: number;
    }) => Effect.Effect<string, RelayJwtError>;
  }
>()("t3code-relay/t4/auth/tokens/T4RelayAuthTokens") {}

const make = Effect.gen(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const mint = yield* CloudMintSigner.CloudMintSigner;
  const issuer = normalizeRelayIssuer(config.relayIssuer);

  const issueAccessToken: T4RelayAuthTokens["Service"]["issueAccessToken"] = Effect.fn(
    "t4.auth.tokens.issueAccessToken",
  )(function* (input) {
    return yield* mint.sign({
      typ: RELAY_T4_SESSION_TYP,
      payload: {
        iss: issuer,
        aud: issuer,
        sub: input.userId,
        sid: input.sessionId,
        jti: input.jti,
        client_id: input.clientId,
        iat: input.issuedAtEpochSeconds,
        exp: input.expiresAtEpochSeconds,
        ...(input.dpopJkt ? { cnf: { jkt: input.dpopJkt } } : {}),
      },
    });
  });

  const verifyAccessToken: T4RelayAuthTokens["Service"]["verifyAccessToken"] = Effect.fn(
    "t4.auth.tokens.verifyAccessToken",
  )((token) =>
    mint
      .verify(T4SessionAccessClaimsSchema, {
        token,
        typ: RELAY_T4_SESSION_TYP,
        issuer,
        audience: issuer,
        maxTokenAge: T4_SESSION_TOKEN_MAX_AGE,
      })
      .pipe(Effect.orElseSucceed(() => null)),
  );

  const issueDisplayIdToken: T4RelayAuthTokens["Service"]["issueDisplayIdToken"] = Effect.fn(
    "t4.auth.tokens.issueDisplayIdToken",
  )(function* (input) {
    return yield* mint.sign({
      typ: "JWT",
      payload: {
        iss: issuer,
        aud: input.clientId,
        sub: input.userId,
        ...(input.email ? { email: input.email } : {}),
        ...(input.name ? { name: input.name } : {}),
        ...(input.picture ? { picture: input.picture } : {}),
        iat: input.issuedAtEpochSeconds,
        exp: input.expiresAtEpochSeconds,
      },
    });
  });

  return T4RelayAuthTokens.of({
    issueAccessToken,
    verifyAccessToken,
    issueDisplayIdToken,
  });
});

export const layer = Layer.effect(T4RelayAuthTokens, make);
