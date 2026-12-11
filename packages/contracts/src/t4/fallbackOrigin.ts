import * as Schema from "effect/Schema";

import { IsoDateTime, RunId } from "../baseSchemas.ts";
import { ModelSelection } from "../modelSelection.ts";

/** Where a thread came from before T4 fell back to another model or account on a usage limit. */
export const OrchestrationV2FallbackOrigin = Schema.Struct({
  originSelection: ModelSelection,
  fallbackSelection: ModelSelection,
  switchedFromRunId: Schema.NullOr(RunId),
  switchedAt: IsoDateTime,
  resetAt: Schema.NullOr(IsoDateTime),
});
export type OrchestrationV2FallbackOrigin = typeof OrchestrationV2FallbackOrigin.Type;
