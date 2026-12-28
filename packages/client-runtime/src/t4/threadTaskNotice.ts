import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { msg, type M } from "gt-i18n";

// Older hosts persisted only this system summary, including a failure outcome for redirects.
const legacyTask = /^Thread task task_[0-9a-f]{64}, round ([1-9]\d*): (\w+)\.$/u;

type Notice = Extract<OrchestrationV2TurnItem, { type: "notification" }>;

export function presentThreadTaskNotice(item: Notice, resolve: M): Notice {
  if (item.source.kind !== "system") return item;
  const notice = item.source.threadTask;
  const legacy = notice ? null : legacyTask.exec(item.summary);
  if (!notice && !legacy) return item;
  const round = notice?.round ?? Number(legacy?.[1]);
  if (!Number.isSafeInteger(round)) return item;
  switch (notice?.outcome ?? legacy?.[2]) {
    case "redirected":
      return {
        ...item,
        outcome: "updated",
        summary: resolve(
          msg`The other thread switched requests in round ${{ round }}. Check that thread for progress.`,
        ),
      };
    case "blocked":
      return { ...item, summary: resolve(msg`Collaboration round ${{ round }} needs input`) };
    case "completed":
      return { ...item, summary: resolve(msg`Collaboration round ${{ round }} completed`) };
    case "expired":
      return {
        ...item,
        summary: resolve(msg`Timed out waiting for collaboration round ${{ round }}`),
      };
    case "failed":
      return { ...item, summary: resolve(msg`Collaboration round ${{ round }} failed`) };
    default:
      return item;
  }
}
