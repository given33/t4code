import type { PullRequestSummary } from "@t3tools/contracts";
import { makeThreadPullRequests } from "@t3tools/source-control-core/shared/threadPullRequests";

import { sourceControlClients } from "./sourceControlClients.ts";

export {
  threadPullRequestSearchTerms,
  visibleThreadPullRequests,
} from "@t3tools/shared/threadPullRequests";
export {
  pullRequestListLines,
  type PullRequestListLine,
  type ThreadCurrentPullRequest,
  type ThreadPullRequestBadge,
  type ThreadPullRequestChain,
} from "@t3tools/source-control-core/shared/threadPullRequests";

export const {
  normalizeThreadPullRequestKey,
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestKeyOf,
  resolveThreadCurrentPullRequest,
  resolveThreadCurrentPullRequestLink,
  resolveThreadPullRequestChains,
  resolveThreadPullRequestBadge,
  threadPullRequestsOf,
  isThreadPullRequestDismissed,
  applyThreadPullRequestLinkUpdate,
} = makeThreadPullRequests(sourceControlClients);

export function pullRequestAuthorPriority(
  entry: Pick<
    PullRequestSummary,
    "state" | "mergeability" | "reviewDecision" | "checksState" | "isDraft"
  >,
) {
  if (entry.state !== "open") return 6;
  if (entry.mergeability === "conflicting") return 0;
  if (entry.reviewDecision === "changes-requested") return 1;
  if (entry.checksState === "failing") return 2;
  if (entry.isDraft) return 3;
  if (entry.checksState === "passing" && entry.reviewDecision === "approved") return 5;
  return 4;
}
