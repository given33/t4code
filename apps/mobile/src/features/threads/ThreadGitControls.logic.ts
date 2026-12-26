import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import {
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { VcsStatusResult } from "@t3tools/contracts/git";
import { compactBranchLabel as compactMenuBranchLabel } from "@t3tools/client-runtime/checkout-branch";
import { mSource, msg, part, plural } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export { compactMenuBranchLabel };

/** Keeps the branch row's primary title compact on one line and places git counts in the subtitle. */
export function formatBranchMenuCopy(input: {
  readonly branchHeading: string;
  readonly branchName: string;
  readonly statusSummary?: string | null;
  readonly maxBranchLength?: number;
}): { readonly title: string; readonly subtitle?: string } {
  const shortBranch = compactMenuBranchLabel(input.branchName, input.maxBranchLength ?? 16);
  const subtitle = input.statusSummary?.trim();
  return {
    title: `${input.branchHeading} · ${shortBranch}`,
    ...(subtitle ? { subtitle } : {}),
  };
}

export function threadHandoffMenuAction(
  thread: Pick<EnvironmentThreadShell, "runtime" | "handoff"> | null | undefined,
  permitted: boolean,
  title: string,
) {
  if (!thread || !permitted || !threadCanStartHandoff(thread.handoff)) return null;
  return {
    id: "continue-elsewhere",
    title,
    image: "arrow.up.right",
    attributes: { disabled: !threadRuntimeCanArchive(thread.runtime) },
  } as const;
}

export function compactMenuStatus(
  gitStatus: VcsStatusResult | null,
  resolve: MessageResolver = mSource,
): string {
  if (!gitStatus) {
    return resolve(msg("Checking status"));
  }
  if (!gitStatus.isRepo) {
    return resolve(msg("Not a repo"));
  }

  const parts: string[] = [];
  if (gitStatus.hasWorkingTreeChanges) {
    const fileCount = gitStatus.workingTree.fileCount ?? gitStatus.workingTree.files.length;
    parts.push(
      resolve(
        msg`${plural(
          { count: fileCount },
          {
            one: part`${{ count: fileCount }} changed`,
            other: part`${{ count: fileCount }} changed`,
          },
        )}`,
      ),
    );
  } else if (gitStatus.aheadCount === 0 && gitStatus.behindCount === 0) {
    parts.push(resolve(msg({ context: "git working tree has no changes" })`Clean`));
  }
  if (gitStatus.aheadCount > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: gitStatus.aheadCount },
          {
            one: part`${{ count: gitStatus.aheadCount }} ahead`,
            other: part`${{ count: gitStatus.aheadCount }} ahead`,
          },
        )}`,
      ),
    );
  }
  if (gitStatus.behindCount > 0) {
    parts.push(
      resolve(
        msg`${plural(
          { count: gitStatus.behindCount },
          {
            one: part`${{ count: gitStatus.behindCount }} behind`,
            other: part`${{ count: gitStatus.behindCount }} behind`,
          },
        )}`,
      ),
    );
  }
  if (gitStatus.pr?.state === "open") {
    const { shortLabel } = sourceControlClients.get(
      gitStatus.sourceControlProvider?.kind,
    ).changeRequest;
    parts.push(`${shortLabel} #${gitStatus.pr.number}`);
  }

  return parts.join(" · ");
}
