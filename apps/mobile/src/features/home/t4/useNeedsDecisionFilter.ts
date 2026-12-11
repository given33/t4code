import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadNeedsDecision } from "@t3tools/client-runtime/t4/thread-lifecycle";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useState } from "react";

import { scopedProjectKey } from "../../../lib/scopedEntities";

export function useNeedsDecisionFilter(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly environmentIds: ReadonlySet<EnvironmentId> | null;
  readonly projectRefs: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }> | null;
}) {
  const [needsDecisionOnly, setNeedsDecisionOnly] = useState(false);
  const projectKeys =
    input.projectRefs === null
      ? null
      : new Set(input.projectRefs.map((ref) => scopedProjectKey(ref.environmentId, ref.projectId)));
  let needsDecisionCount = 0;
  for (const thread of input.threads) {
    if (input.environmentIds !== null && !input.environmentIds.has(thread.environmentId)) continue;
    if (
      projectKeys !== null &&
      !projectKeys.has(scopedProjectKey(thread.environmentId, thread.projectId))
    ) {
      continue;
    }
    if (isThreadNeedsDecision(thread)) needsDecisionCount += 1;
  }
  const threads = needsDecisionOnly
    ? input.threads.filter((thread) => isThreadNeedsDecision(thread))
    : input.threads;
  return { needsDecisionOnly, setNeedsDecisionOnly, needsDecisionCount, threads };
}
