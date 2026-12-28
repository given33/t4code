import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { AuthSourceControlWriteScope, sessionGrantsScope } from "@t3tools/contracts/auth";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerConfig } from "@t3tools/contracts/server";
import type { SidebarThreadSortOrder } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type M, msg } from "gt-react";
import { getFallbackThreadIdAfterDelete } from "../../components/Sidebar.logic";
import { stackedThreadToast, toastManager } from "../../components/ui/toast";
import { useComposerDraftStore } from "../../composerDraftStore";
import { refreshArchivedThreadsForEnvironment } from "../../lib/archivedThreadsState";
import { releaseComposerDraftUploads } from "../../lib/composerDraftUploads";
import type { readLocalApi } from "../../localApi";
import { readThreadShell } from "../../state/entities";
import { threadLifecycleEnvironment } from "../../state/threadLifecycle";
import { useAtomCommand } from "../../state/use-atom-command";
import { useTerminalUiStateStore } from "../../terminalUiStateStore";
import { removeThreadDetailsExpanded } from "../../threadDetailsExpandedStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatWorktreePathForDisplay } from "../../worktreeCleanup";

export function useT4SafeDeleteThread() {
  const inspectKillMutation = useAtomCommand(threadLifecycleEnvironment.inspectKill, {
    reportFailure: false,
  });
  const safeKillMutation = useAtomCommand(threadLifecycleEnvironment.safeKill, {
    reportFailure: false,
  });
  const clearComposerDraftForThread = useComposerDraftStore((store) => store.clearDraftThread);
  const clearProjectDraftThreadById = useComposerDraftStore(
    (store) => store.clearProjectDraftThreadById,
  );
  const clearTerminalUiState = useTerminalUiStateStore((store) => store.clearTerminalUiState);

  return async (input: {
    readonly threadRef: ScopedThreadRef;
    readonly thread: EnvironmentThreadShell;
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly threadProject: { readonly workspaceRoot: string } | null;
    readonly environmentConfig: ServerConfig | undefined;
    readonly localApi: ReturnType<typeof readLocalApi>;
    readonly automaticWorktreeCleanup: boolean;
    readonly deletedIds: ReadonlySet<ThreadId> | undefined;
    readonly sidebarThreadSortOrder: SidebarThreadSortOrder;
    readonly m: M;
    readonly readDelegatedUnderParent: () => ReadonlySet<string>;
    readonly getCurrentRouteThreadRef: () => ScopedThreadRef | null;
    readonly loadSessionState: (
      environmentId: ScopedThreadRef["environmentId"],
    ) => Promise<AtomCommandResult<Parameters<typeof sessionGrantsScope>[0], unknown>>;
    readonly threadOperationFailure: (
      threadRef: ScopedThreadRef,
      m: M,
    ) => AsyncResult.Failure<unknown, unknown> | null;
    readonly settlePromise: <A>(
      run: () => Promise<A>,
    ) => Promise<AtomCommandResult<A, unknown>>;
    readonly navigateAfterThreadDeletion: (run: () => Promise<void>) => Promise<void>;
    readonly expireDeletedThreadUndos: (target: ScopedThreadRef) => void;
    readonly clearDeletedThreadPanelState: (target: ScopedThreadRef) => void;
    readonly refreshVcsStatus: (args: {
      readonly environmentId: ScopedThreadRef["environmentId"];
      readonly input: { readonly cwd: string };
    }) => Promise<AtomCommandResult<unknown, unknown>>;
    readonly router: {
      readonly history: {
        readonly subscribe: (
          listener: (event: { readonly action: { readonly type: string } }) => void,
        ) => () => void;
      };
      readonly navigate: (opts: {
        readonly to: string;
        readonly params?: Record<string, string>;
        readonly replace?: boolean;
      }) => Promise<void>;
    };
  }): Promise<AtomCommandResult<unknown, unknown> | null> => {
    const { threadRef, thread, threads, threadProject, environmentConfig, localApi, m } = input;
    const useServerSafeKill =
      environmentConfig?.environment?.capabilities?.threadSafeKill === true &&
      thread.worktreePath !== null &&
      threadProject !== null &&
      !isScratchProject(threadProject, environmentConfig?.scratchWorkspaceRoot);

    if (!useServerSafeKill) return null;

    const inspectResult = await inspectKillMutation({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    if (inspectResult._tag !== "Success") return null;

    const inspection = inspectResult.value;
    const sessionResult = await input.loadSessionState(threadRef.environmentId);
    const permissionFailure = input.threadOperationFailure(threadRef, m);
    if (permissionFailure) return permissionFailure;
    const canWriteSc =
      sessionResult._tag === "Success" &&
      sessionGrantsScope(sessionResult.value, AuthSourceControlWriteScope);
    const canDeleteWt = inspection.canRemoveWorktree && canWriteSc;
    const safeDisplayPath = inspection.worktreePath
      ? formatWorktreePathForDisplay(inspection.worktreePath)
      : null;
    let shouldRemoveWorktree = false;
    if (canDeleteWt) {
      if (localApi && (!input.automaticWorktreeCleanup || inspection.requiresConfirmation)) {
        const lines: string[] = [
          m(msg("This thread is the only one linked to this worktree:")),
          safeDisplayPath ?? inspection.worktreePath ?? "",
        ];
        if (inspection.warnings.length > 0) {
          lines.push("", ...inspection.warnings.map((warning) => `• ${warning.summary}`));
        }
        lines.push("", m(msg("Delete the worktree too?")));
        const confirmationResult = await input.settlePromise(() =>
          localApi.dialogs.confirm(lines.join("\n"), { variant: "destructive" }),
        );
        if (confirmationResult._tag === "Failure") {
          return confirmationResult;
        }
        shouldRemoveWorktree = confirmationResult.value;
      } else if (input.automaticWorktreeCleanup && !inspection.requiresConfirmation) {
        shouldRemoveWorktree = true;
      }
    }

    const deletedThreadIds = input.deletedIds ?? new Set<ThreadId>();
    const currentRouteThreadRef = input.getCurrentRouteThreadRef();
    const shouldNavigateToFallback =
      currentRouteThreadRef?.threadId === threadRef.threadId &&
      currentRouteThreadRef.environmentId === threadRef.environmentId;
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads,
      deletedThreadId: threadRef.threadId,
      deletedThreadIds,
      sortOrder: input.sidebarThreadSortOrder,
      now: new Date().toISOString(),
      delegatedUnderParent: input.readDelegatedUnderParent(),
    });
    let navigatedDuringDelete = false;
    const stopWatchingHistory = input.router.history.subscribe(({ action }) => {
      if (action.type !== "REPLACE") navigatedDuringDelete = true;
    });
    const safeKillResult = await safeKillMutation({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        mode: "delete_and_clean",
        removeWorktree: shouldRemoveWorktree,
        forceConfirmed: true,
      },
    }).finally(stopWatchingHistory);
    if (safeKillResult._tag === "Failure") {
      return safeKillResult;
    }

    input.expireDeletedThreadUndos(threadRef);
    refreshArchivedThreadsForEnvironment(threadRef.environmentId);
    releaseComposerDraftUploads(threadRef);
    clearComposerDraftForThread(threadRef);
    for (const entry of threads) {
      if (
        entry.lineage.sideChat !== true ||
        entry.lineage.parentThreadId !== threadRef.threadId
      ) {
        continue;
      }
      const sideChatRef = scopeThreadRef(threadRef.environmentId, entry.id);
      releaseComposerDraftUploads(sideChatRef);
      clearComposerDraftForThread(sideChatRef);
      removeThreadDetailsExpanded(sideChatRef);
    }
    clearProjectDraftThreadById(
      scopeProjectRef(threadRef.environmentId, thread.projectId),
      threadRef,
    );
    clearTerminalUiState(threadRef);
    input.clearDeletedThreadPanelState(threadRef);

    if (shouldNavigateToFallback && !navigatedDuringDelete) {
      const fallbackThread = fallbackThreadId
        ? readThreadShell(scopeThreadRef(threadRef.environmentId, fallbackThreadId))
        : null;
      await input.navigateAfterThreadDeletion(() =>
        fallbackThread
          ? input.router.navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(
                scopeThreadRef(fallbackThread.environmentId, fallbackThread.id),
              ),
              replace: true,
            })
          : input.router.navigate({ to: "/", replace: true }),
      );
    }

    if (safeKillResult.value.worktreeRemoved) {
      const refreshResult = await input.refreshVcsStatus({
        environmentId: threadRef.environmentId,
        input: { cwd: threadProject.workspaceRoot },
      });
      if (refreshResult._tag === "Failure") {
        const error = squashAtomCommandFailure(refreshResult);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: m(msg("Worktree deleted, but Git status refresh failed")),
            description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
          }),
        );
      }
    } else if (shouldRemoveWorktree && safeKillResult.value.worktreeKeptReason) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: m(msg("Thread deleted; worktree was kept")),
          description: safeKillResult.value.worktreeKeptReason,
        }),
      );
    }
    return AsyncResult.success(undefined);
  };
}
