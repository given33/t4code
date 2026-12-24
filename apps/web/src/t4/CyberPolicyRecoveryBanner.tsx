import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell, ThreadOutline, ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createModelSelection, normalizeSelectionOptions } from "@t3tools/shared/model";
import {
  CYBER_POLICY_CONTINUATION_PROMPT,
  findCyberPolicyRevertTarget,
  isCyberPolicyFailure,
  pickCyberPolicyFallbackModels,
  type CyberPolicyFallbackOption,
  type CyberPolicyRevertTarget,
} from "@t3tools/shared/t4/cyberPolicyRecovery";
import { mSource, msg, useGT, useMessages } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { useState } from "react";
import { useComposerDraftStore } from "~/composerDraftStore";
import type { MessageResolver } from "~/i18n/messages";
import { newMessageId } from "~/lib/utils";
import { useThreadStructureValue } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "~/types";
import type { ComposerBannerStackItem } from "../components/chat/ComposerBannerStack";
import { Button } from "../components/ui/button";
import { toastManager } from "../components/ui/toast";

const EMPTY_TURN_ITEMS: ThreadStructure["turnItems"] = [];

export interface UseCyberPolicyRecoveryInput {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId;
  readonly routeThreadKey: string;
  readonly activeThreadId: ThreadId | null;
  readonly activeThread: EnvironmentThreadShell | undefined;
  readonly activeThreadShell: EnvironmentThreadShell | null;
  readonly serverRuntime: ReturnType<typeof deriveThreadStructureRuntime> | null;
  readonly serverProjection: ThreadOutline | null;
  readonly providerStatuses: ReadonlyArray<ServerProvider>;
  readonly runtimeMode: RuntimeMode;
  readonly canOperateThread: boolean;
  readonly supportsConversationRollback: boolean;
  readonly disabled: boolean;
  readonly getModelDisabledReason: (instanceId: ProviderInstanceId, model: string) => string | null;
  readonly onProviderModelSelect: (instanceId: ProviderInstanceId, model: string) => void;
  readonly onRestorePrompt: (prompt: string) => void;
  readonly setThreadError: (threadId: ThreadId, error: string | null) => void;
  readonly onDismissErrorBanner: () => void;
}

export function useCyberPolicyRecovery(
  input: UseCyberPolicyRecoveryInput,
  providedResolve?: MessageResolver,
): ComposerBannerStackItem | null {
  const [dismissedRunKey, setDismissedRunKey] = useState<string | null>(null);
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const revertCheckpoint = useOrchestrationCommand(threadEnvironment.revertCheckpoint, {
    reportFailure: false,
  });

  const runId =
    input.enabled &&
    input.activeThreadShell !== null &&
    input.serverRuntime?.status === "failed" &&
    isCyberPolicyFailure({
      errorCode: input.serverRuntime.lastErrorCode,
      errorMessage: input.serverRuntime.lastError,
    })
      ? (input.activeThreadShell.latestRun?.runId ?? null)
      : null;
  const runKey = runId === null ? null : `${input.routeThreadKey}:${runId}`;
  const activeThreadId = input.activeThreadId;
  const recoveryDetailRef =
    runId !== null && activeThreadId !== null && input.supportsConversationRollback
      ? scopeThreadRef(input.environmentId, activeThreadId)
      : null;
  const recoveryTurnItems = useThreadStructureValue(
    recoveryDetailRef,
    (structure) => structure?.turnItems ?? EMPTY_TURN_ITEMS,
  );
  const fallbackOptions =
    runId !== null && input.activeThread !== undefined
      ? pickCyberPolicyFallbackModels({
          providers: input.providerStatuses,
          currentSelection: input.activeThread.modelSelection,
          maxChoices: 2,
          isModelAllowed: (selection) =>
            input.getModelDisabledReason(selection.instanceId, selection.model) === null,
        })
      : [];
  const revertTarget =
    runId !== null && input.serverProjection !== null && input.supportsConversationRollback
      ? findCyberPolicyRevertTarget({
          runs: input.serverProjection.runs,
          turnItems: recoveryTurnItems,
          messages: input.serverProjection.messages,
          checkpoints: input.serverProjection.checkpoints,
          checkpointScopes: input.serverProjection.checkpointScopes,
        })
      : null;

  return useCyberPolicyRecoveryBannerItem(
    runId !== null && runKey !== null && dismissedRunKey !== runKey && activeThreadId !== null
      ? {
          runId,
          fallbackOptions,
          revertTarget,
          canSwitchModel: input.canOperateThread && fallbackOptions.length > 0,
          canRevert:
            input.canOperateThread && input.supportsConversationRollback && revertTarget !== null,
          disabled: input.disabled,
          onSwitchAndContinue: async (selection) => {
            const entry = input.providerStatuses.find(
              (provider) => provider.instanceId === selection.instanceId,
            );
            const rememberedOptions =
              useComposerDraftStore.getState().stickyOptionsByModelByProvider[
                selection.instanceId
              ]?.[selection.model];
            const resolvedSelection = normalizeSelectionOptions(
              createModelSelection(
                selection.instanceId,
                selection.model,
                rememberedOptions !== undefined && rememberedOptions.length > 0
                  ? rememberedOptions
                  : undefined,
              ),
              entry?.driver,
              entry?.models.find((candidate) => candidate.slug === selection.model)?.capabilities,
            );
            input.onProviderModelSelect(resolvedSelection.instanceId, resolvedSelection.model);
            input.setThreadError(activeThreadId, null);
            const result = await startThreadTurn({
              environmentId: input.environmentId,
              input: {
                threadId: activeThreadId,
                message: {
                  messageId: newMessageId(),
                  role: "user",
                  text: CYBER_POLICY_CONTINUATION_PROMPT,
                  attachments: [],
                },
                modelSelection: resolvedSelection,
                runtimeMode: input.runtimeMode,
                interactionMode: input.activeThread?.interactionMode ?? DEFAULT_INTERACTION_MODE,
                dispatchMode: "auto",
              },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
          },
          onRevertFlaggedTurns: async (target) => {
            input.setThreadError(activeThreadId, null);
            const result = await revertCheckpoint({
              environmentId: input.environmentId,
              input: {
                threadId: activeThreadId,
                checkpointId: target.checkpointId,
                scopeId: target.scopeId,
                turnCount: target.targetTurnCount,
                restoreFiles: false,
              },
            });
            if (result._tag === "Failure") throw squashAtomCommandFailure(result);
            if (target.restorePrompt.length > 0) {
              input.onRestorePrompt(target.restorePrompt);
            }
          },
          onDismiss: () => {
            setDismissedRunKey(runKey);
            input.setThreadError(activeThreadId, null);
            input.onDismissErrorBanner();
          },
        }
      : null,
    providedResolve,
  );
}

export interface CyberPolicyRecoveryBannerProps {
  readonly runId: RunId;
  readonly fallbackOptions: ReadonlyArray<CyberPolicyFallbackOption>;
  readonly revertTarget: CyberPolicyRevertTarget | null;
  readonly canSwitchModel: boolean;
  readonly canRevert: boolean;
  readonly disabled: boolean;
  readonly onSwitchAndContinue: (selection: ModelSelection) => Promise<void>;
  readonly onRevertFlaggedTurns: (target: CyberPolicyRevertTarget) => Promise<void>;
  readonly onDismiss: () => void;
}

export function useCyberPolicyRecoveryBannerItem(
  props: CyberPolicyRecoveryBannerProps | null,
  providedResolve?: MessageResolver,
): ComposerBannerStackItem | null {
  const currentMessages = useMessages();
  const resolve = providedResolve ?? currentMessages;
  if (props === null) return null;
  return cyberPolicyRecoveryBannerItem(props, resolve);
}

export function cyberPolicyRecoveryBannerItem(
  props: CyberPolicyRecoveryBannerProps,
  resolve: MessageResolver = mSource,
): ComposerBannerStackItem {
  const description =
    props.revertTarget !== null && props.canRevert
      ? resolve(
          msg(
            "This Codex context triggered a cybersecurity flag. Follow-up replies in the same context will usually be blocked again. Switch models to continue cleanly, or revert the flagged turns (keeps local file edits).",
          ),
        )
      : resolve(
          msg(
            "This Codex context triggered a cybersecurity flag. Follow-up replies in the same context will usually be blocked again. Switch models to continue cleanly.",
          ),
        );

  return {
    id: `cyber-policy-recovery:${props.runId}`,
    variant: "warning",
    group: "attention",
    icon: <ShieldAlertIcon />,
    title: resolve(msg("Blocked by OpenAI safety policy")),
    description,
    actions: <CyberPolicyRecoveryActions key={props.runId} {...props} />,
    dismissLabel: resolve(msg("Dismiss")),
    onDismiss: props.onDismiss,
  };
}

function CyberPolicyRecoveryActions(props: CyberPolicyRecoveryBannerProps) {
  const gt = useGT();
  const m = useMessages();
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const busy = props.disabled || pendingAction !== null;

  const runAction = async (key: string, fn: () => Promise<void>, fallbackError: string) => {
    setPendingAction(key);
    try {
      await fn();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: fallbackError,
        description: thrownErrorMessage(error, m),
      });
    } finally {
      setPendingAction(null);
    }
  };

  const quickOptions = props.canSwitchModel ? props.fallbackOptions.slice(0, 2) : [];
  const revertTarget = props.canRevert ? props.revertTarget : null;

  return (
    <>
      {quickOptions.map((option, index) => {
        const key = `switch:${option.selection.instanceId}:${option.selection.model}`;
        return (
          <Button
            key={key}
            size="xs"
            variant={index === 0 ? "default" : "outline"}
            disabled={busy}
            onClick={() =>
              void runAction(
                key,
                () => props.onSwitchAndContinue(option.selection),
                gt`Could not switch models and continue.`,
              )
            }
          >
            {index === 0
              ? gt`Switch to ${{ model: option.modelLabel }} & continue`
              : gt`Use ${{ model: option.modelLabel }}`}
          </Button>
        );
      })}
      {revertTarget !== null ? (
        <Button
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() =>
            void runAction(
              "revert",
              () => props.onRevertFlaggedTurns(revertTarget),
              gt`Could not revert the flagged turns.`,
            )
          }
        >
          {revertTarget.flaggedRunCount > 1
            ? gt`Revert ${{ count: revertTarget.flaggedRunCount }} flagged turns`
            : gt`Revert flagged turn`}
        </Button>
      ) : null}
    </>
  );
}
