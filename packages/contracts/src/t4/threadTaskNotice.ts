import * as Schema from "effect/Schema";
import { PositiveInt } from "../baseSchemas.ts";

export const T4ThreadTaskOutcome = Schema.Literals([
  "blocked",
  "completed",
  "failed",
  "redirected",
  "expired",
]);
export type T4ThreadTaskOutcome = typeof T4ThreadTaskOutcome.Type;

export const T4ThreadTaskNotice = Schema.Struct({
  round: PositiveInt,
  outcome: T4ThreadTaskOutcome,
});
