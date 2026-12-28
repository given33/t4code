import type { ListRememberedSecretsResult } from "@t3tools/contracts/t4/rememberedSecret";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import {
  resolveRememberedSecretCandidate,
  type RememberedSecretCandidate,
  type SecretRequestItem,
  type SecretRequestReply,
} from "../secretRequest.ts";

export type RememberedSecretEntry = ListRememberedSecretsResult["secrets"][number];

export { resolveRememberedSecretCandidate, type RememberedSecretCandidate };

export const IDLE_REMEMBERED_SECRETS_ATOM = Atom.make(
  AsyncResult.initial<ListRememberedSecretsResult, never>(),
).pipe(Atom.withLabel("t4:secret-request:remembered:idle"));

export function findRememberedSecretMatch(
  result: AsyncResult.AsyncResult<ListRememberedSecretsResult, unknown>,
  candidate: RememberedSecretCandidate | null,
): RememberedSecretEntry | null {
  if (candidate === null) return null;
  return (
    Option.getOrNull(AsyncResult.value(result))?.secrets.find(
      (entry) => entry.key === candidate.key,
    ) ?? null
  );
}

export function isRememberedSecretNotFoundFailure(
  reply: SecretRequestReply,
  failure: unknown,
): boolean {
  return (
    reply.type === "remembered" &&
    typeof failure === "object" &&
    failure !== null &&
    "reason" in failure &&
    failure.reason === "remembered_not_found"
  );
}

export function resolveRememberedSecretSubmitReply(input: {
  readonly usingRemembered: boolean;
  readonly rememberedMatch: RememberedSecretEntry | null;
  readonly candidate: RememberedSecretCandidate | null;
  readonly remember: boolean;
  readonly values: Readonly<Record<string, string>>;
}): SecretRequestReply {
  if (input.usingRemembered && input.rememberedMatch !== null) {
    return { type: "remembered", key: input.rememberedMatch.key };
  }
  return {
    type: "save",
    values: input.values,
    remember: input.candidate !== null && input.remember,
  };
}

export function resolveSecretRequestRememberCandidate(
  item: SecretRequestItem,
): RememberedSecretCandidate | null {
  return resolveRememberedSecretCandidate(item);
}
