import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  approvalRequestKindLabel,
  fullAccessOverrideExplanation,
  normalizeApprovalDetail,
  type ChildThreadApproval,
  PUSH_HOOKS_APPROVAL_QUESTION,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages, Var } from "gt-react";
import { ArrowUpRightIcon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentScope } from "../../state/session";
import { childThreadApprovalsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import { PushHooksApprovalDetails } from "./PushHooksApprovalDetails";

type OpenChildThreadHandler = (threadId: ThreadId, environmentId?: EnvironmentId) => void;

function ChildApproval({
  entry,
  onOpenThread,
}: {
  entry: ChildThreadApproval;
  onOpenThread?: OpenChildThreadHandler | undefined;
}) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const gt = useGT();
  const messages = useMessages();
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { approval } = entry;
  const detail = normalizeApprovalDetail(approval.detail);
  const kindLabel = approvalRequestKindLabel(approval.requestKind, messages);
  return (
    <section
      aria-label={gt`Approval from ${{ title: entry.title }}`}
      className="rounded-xl border border-warning/30 bg-card/95 px-3.5 py-3 text-xs shadow-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning" />
          <span className="min-w-0 truncate">
            <T>
              Approval needed from <Var>{entry.title}</Var>
            </T>
          </span>
        </p>
        {onOpenThread ? (
          <Button
            type="button"
            size="micro"
            variant="ghost-muted"
            className="shrink-0"
            onClick={() => onOpenThread(entry.thread.threadId, entry.thread.environmentId)}
          >
            <span>
              <T>Open thread</T>
            </span>
            <ArrowUpRightIcon aria-hidden className="size-3" />
          </Button>
        ) : null}
      </div>
      {approval.pushHooks ? (
        <>
          <p className="mb-1">{messages(PUSH_HOOKS_APPROVAL_QUESTION)}</p>
          <PushHooksApprovalDetails pushHooks={approval.pushHooks} />
        </>
      ) : detail ? (
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/45 px-2.5 py-2 font-mono text-xs leading-relaxed text-foreground select-text">
          {detail}
        </pre>
      ) : (
        <p className="mt-1.5 text-muted-foreground">{kindLabel}</p>
      )}
      {approval.appName ? (
        <p className="mt-2 text-muted-foreground select-text">{approval.appName}</p>
      ) : null}
      {approval.responseCapability !== "live" ? (
        <p className="mt-2 text-warning">
          <T>Provider process is gone. Interrupt or restart the child thread to respond.</T>
        </p>
      ) : null}
      {approval.reason ? (
        <p className="mt-2 text-muted-foreground select-text">{approval.reason}</p>
      ) : null}
      {approval.fullAccessOverride ? (
        <p className="mt-2 text-muted-foreground">
          {fullAccessOverrideExplanation(approval.fullAccessOverride, messages)}
        </p>
      ) : null}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <ComposerPendingApprovalActions
          environmentId={entry.thread.environmentId}
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={approval.responseCapability === "live"}
          disabled={!canRespond}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canRespond || responding) return;
            setResponding(true);
            setError(null);
            const result = await respond({
              environmentId: entry.thread.environmentId,
              input: { threadId: entry.thread.threadId, requestId, decision },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setError(
                failure instanceof Error
                  ? failure.message
                  : gt`Failed to submit approval decision.`,
              );
            }
            setResponding(false);
            return result;
          }}
        />
      </div>
      {error !== null ? (
        <p role="alert" className="mt-2 text-destructive select-text">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function ChildThreadApprovals({
  threadRef,
  onOpenThread,
}: {
  threadRef: ScopedThreadRef | null;
  onOpenThread?: OpenChildThreadHandler | undefined;
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  if (approvals.length === 0) return null;
  return (
    <div className="mb-2 flex max-h-80 flex-col gap-2 overflow-auto">
      {approvals.map((entry) => (
        <ChildApproval
          key={JSON.stringify([
            entry.thread.environmentId,
            entry.thread.threadId,
            entry.approval.requestId,
          ])}
          entry={entry}
          onOpenThread={onOpenThread}
        />
      ))}
    </div>
  );
}
