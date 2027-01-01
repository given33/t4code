import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { sideChatHasStarted } from "@t3tools/client-runtime/unconfirmed-side-chat-fork";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";

import { scopedThreadKey } from "../../../lib/scopedEntities";
import { appAtomRegistry } from "../../../state/atom-registry";
import { hasComposerDraftOperations } from "../../../state/composerDraftOperations";
import { readEnvironmentScope } from "../../../state/session";
import { threadOutboxManager } from "../../../state/thread-outbox";
import { environmentThreadShells, threadEnvironment } from "../../../state/threads";
import {
  composerDraftHasUserContent,
  getComposerDraftSnapshot,
} from "../../../state/use-composer-drafts";

// Only the device that just created the blank fork can discard it. An existing or
// recovered side chat can have a draft on another device.
const blankViews = new Map<string, number>();

export function trackBlankSideChat(key: string) {
  blankViews.set(key, 0);
}

export function useCleanupUnusedBlankSideChat(ref: ScopedThreadRef | null) {
  const environmentId = ref?.environmentId;
  const threadId = ref?.threadId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A phone route or iPad inspector owns this new fork until its last view closes.
  useEffect(() => {
    if (!environmentId || !threadId) return;
    const key = scopedThreadKey(environmentId, threadId);
    const views = blankViews.get(key);
    if (views === undefined) return;
    blankViews.set(key, views + 1);
    return () => {
      // Let a replacement view attach first, including during a split-view transition.
      queueMicrotask(() => {
        const count = blankViews.get(key);
        if (count === undefined) return;
        if (count > 1) {
          blankViews.set(key, count - 1);
          return;
        }
        blankViews.delete(key);
        const shell = appAtomRegistry.get(
          environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
        );
        const draft = getComposerDraftSnapshot(key);
        if (
          !shell?.lineage.sideChat ||
          shell.archivedAt !== null ||
          sideChatHasStarted(shell) ||
          hasComposerDraftOperations(key) ||
          composerDraftHasUserContent(draft) ||
          draft.context?.records.length ||
          appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom)[key]?.length ||
          !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
        )
          return;
        void runAtomCommand(
          appAtomRegistry,
          threadEnvironment.delete,
          { environmentId, input: { threadId, onlyIfUnused: true } },
          { label: "cleanup unused side chat", reportFailure: false },
        );
      });
    };
  }, [environmentId, threadId]);
}
