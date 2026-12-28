import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as ThreadUndo from "@t3tools/client-runtime/state/thread-undo";
import { AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import * as Cause from "effect/Cause";
import { type M, msg } from "gt-react-native";
import { useRef } from "react";
import * as Dialog from "../../../components/ui/Dialog";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { refreshArchivedThreadsForEnvironment } from "../../archive/useArchivedThreadSnapshots";
import { clearComposerDraft } from "../../../state/use-composer-drafts";
import { readEnvironmentScope } from "../../../state/session";
import {
  environmentSupportsSafeKill,
  threadLifecycleEnvironment,
} from "../../../state/threadLifecycle";
import { useAtomCommand } from "../../../state/use-atom-command";

function worktreeBasename(worktreePath: string): string {
  const normalized = worktreePath.replace(/[\\/]+$/, "");
  const index = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function useMobileSafeDeleteThread<TAction extends string>(input: {
  readonly m: M;
  readonly executeDelete: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onCompleted?: ((action: TAction, thread: EnvironmentThreadShell) => void) | undefined;
  readonly deleteAction: TAction;
  readonly checkPermission: (thread: EnvironmentThreadShell, failureTitle: string) => boolean;
  readonly actionFailureTitle: string;
  readonly formatFailureMessage: (cause: Cause.Cause<unknown>) => string;
  readonly selectionHaptic: () => void;
  readonly withThreadDismissal: <T>(
    key: string,
    run: () => Promise<T>,
    succeeded: (result: T) => boolean,
  ) => Promise<T>;
}) {
  const { m } = input;
  const inspectKillMutation = useAtomCommand(threadLifecycleEnvironment.inspectKill, {
    reportFailure: false,
  });
  const safeKillMutation = useAtomCommand(threadLifecycleEnvironment.safeKill, {
    reportFailure: false,
  });
  const inFlightKeys = useRef(new Set<string>());

  const executeSafeDelete = async (
    thread: EnvironmentThreadShell,
    removeWorktree: boolean,
  ): Promise<boolean> => {
    if (!input.checkPermission(thread, input.actionFailureTitle)) return false;
    const key = scopedThreadKey(thread.environmentId, thread.id);
    if (inFlightKeys.current.has(key)) return false;
    inFlightKeys.current.add(key);
    input.selectionHaptic();
    const result = await input
      .withThreadDismissal(
        key,
        () =>
          safeKillMutation({
            environmentId: thread.environmentId,
            input: {
              threadId: thread.id,
              mode: "delete_and_clean",
              removeWorktree,
              forceConfirmed: true,
            },
          }),
        (res) => res._tag === "Success",
      )
      .finally(() => {
        inFlightKeys.current.delete(key);
      });
    if (result._tag === "Failure") {
      Dialog.alert(input.actionFailureTitle, input.formatFailureMessage(result.cause));
      return false;
    }
    for (const kind of ["settle", "snooze", "pin"] as const) ThreadUndo.invalidate(kind, key);
    refreshArchivedThreadsForEnvironment(thread.environmentId);
    clearComposerDraft(key);
    input.onCompleted?.(input.deleteAction, thread);
    if (removeWorktree && !result.value.worktreeRemoved && result.value.worktreeKeptReason) {
      Dialog.alert(m(msg("Thread deleted; worktree was kept")), result.value.worktreeKeptReason);
    }
    return true;
  };

  return (thread: EnvironmentThreadShell) => {
    if (!input.checkPermission(thread, input.actionFailureTitle)) return;
    const fallbackConfirm = () => {
      Dialog.confirm({
        title: m(msg("Delete thread?")),
        message: m(
          msg`“${{ title: thread.title }}” will be permanently deleted, including its terminal history.`,
        ),
        confirmText: m(msg({ context: "verb, confirms deleting a thread" })`Delete`),
        destructive: true,
        onConfirm: () => {
          void input.executeDelete(thread);
        },
      });
    };

    if (thread.worktreePath === null || !environmentSupportsSafeKill(thread.environmentId)) {
      fallbackConfirm();
      return;
    }

    void inspectKillMutation({
      environmentId: thread.environmentId,
      input: { threadId: thread.id },
    }).then((inspectResult) => {
      if (inspectResult._tag !== "Success") {
        fallbackConfirm();
        return;
      }
      const inspection = inspectResult.value;
      const canWriteSc = readEnvironmentScope(thread.environmentId, AuthSourceControlWriteScope);
      const willRemoveWorktree = inspection.canRemoveWorktree && canWriteSc;
      const lines: string[] = [
        m(
          msg`“${{ title: thread.title }}” will be permanently deleted, including its terminal history.`,
        ),
      ];
      if (willRemoveWorktree && inspection.worktreePath) {
        const label = inspection.branch ?? worktreeBasename(inspection.worktreePath);
        lines.push("", m(msg`Its linked worktree (${{ label }}) will also be removed.`));
      } else if (inspection.isSharedWorktree) {
        lines.push("", m(msg("Its shared worktree will be kept for other threads.")));
      }
      if (inspection.warnings.length > 0) {
        lines.push("", ...inspection.warnings.map((warning) => `• ${warning.summary}`));
      }
      Dialog.confirm({
        title: m(msg("Delete thread?")),
        message: lines.join("\n"),
        confirmText: willRemoveWorktree
          ? m(msg({ context: "verb, confirms deleting a thread and its worktree" })`Delete & Clean`)
          : m(msg({ context: "verb, confirms deleting a thread" })`Delete`),
        destructive: true,
        onConfirm: () => {
          void executeSafeDelete(thread, willRemoveWorktree);
        },
      });
    });
  };
}
