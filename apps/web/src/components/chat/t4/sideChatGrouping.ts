import type { ThreadRelationshipWalkRow } from "@t3tools/client-runtime/state/thread-relationships";
import type { OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { resolveThreadLastVisitedAt } from "../../Sidebar.logic";

const isActiveSideChatStatus = (status: string | null | undefined) =>
  ["pending", "preparing", "queued", "starting", "running", "waiting"].includes(status ?? "");

export function isSideChatAttentionNeeded(
  row: ThreadRelationshipWalkRow,
  shell: OrchestrationV2ThreadShell | null | undefined,
  localLastVisitedAt: string | undefined,
): boolean {
  if (isActiveSideChatStatus(row.edge.status)) return true;
  if (shell?.pendingRuntimeRequest != null) return true;
  const completedAt = shell?.latestRunCompletedAt
    ? DateTime.formatIso(shell.latestRunCompletedAt)
    : null;
  if (completedAt === null) return false;
  const completedAtMs = Date.parse(completedAt);
  if (Number.isNaN(completedAtMs)) return false;
  const lastVisitedAt = resolveThreadLastVisitedAt(
    shell?.lastVisitedAt ? DateTime.formatIso(shell.lastVisitedAt) : null,
    localLastVisitedAt,
  );
  if (row.edge.status === "failed" || row.edge.status === "error") {
    if (!lastVisitedAt) return true;
    const lastVisitedAtMs = Date.parse(lastVisitedAt);
    return Number.isNaN(lastVisitedAtMs) || completedAtMs > lastVisitedAtMs;
  }
  if (row.edge.status === "cancelled" || row.edge.status === "interrupted") return false;
  if (!lastVisitedAt) return false;
  const lastVisitedAtMs = Date.parse(lastVisitedAt);
  return Number.isNaN(lastVisitedAtMs) || completedAtMs > lastVisitedAtMs;
}

export function partitionSideChats(
  sideChats: ReadonlyArray<ThreadRelationshipWalkRow>,
  getShell: (threadId: ThreadId) => OrchestrationV2ThreadShell | null | undefined,
  getLocalLastVisitedAt: (threadId: ThreadId) => string | undefined,
): {
  readonly activeSideChats: ReadonlyArray<ThreadRelationshipWalkRow>;
  readonly previousSideChats: ReadonlyArray<ThreadRelationshipWalkRow>;
} {
  const activeSideChats: ThreadRelationshipWalkRow[] = [];
  const previousSideChats: ThreadRelationshipWalkRow[] = [];
  for (const row of sideChats) {
    if (
      isSideChatAttentionNeeded(row, getShell(row.threadId), getLocalLastVisitedAt(row.threadId))
    ) {
      activeSideChats.push(row);
    } else {
      previousSideChats.push(row);
    }
  }
  return { activeSideChats, previousSideChats };
}
