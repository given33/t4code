import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { MessageId, type EnvironmentId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  CYBER_POLICY_CONTINUATION_PROMPT,
  findCyberPolicyRevertTarget,
  isCyberPolicyFailure,
  pickCyberPolicyFallbackModels,
  type CyberPolicyRevertTarget,
} from "@t3tools/shared/t4/cyberPolicyRecovery";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { uuidv4 } from "../lib/uuid";
import { ProviderIcon } from "../components/ProviderIcon";
import { AppText as Text } from "../components/ui/AppText";
import { environmentThreadDetails, threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import {
  getComposerDraftSnapshot,
  updateComposerDraftSettings,
} from "../state/use-composer-drafts";

interface CyberPolicyRecoveryCardProps {
  readonly thread: EnvironmentThreadShell;
  readonly threadRef: ScopedThreadRef | null;
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly canOperate: boolean;
  readonly canSwitchProvider: boolean;
  readonly composerDraftKey: string | null;
  readonly disabled?: boolean;
  readonly onChangeDraftMessage?: (value: string) => void;
}

export function CyberPolicyRecoveryCard(props: CyberPolicyRecoveryCardProps) {
  // Parent keys this card by latestRun.runId so a new flagged run resets dismissal.
  const [dismissed, setDismissed] = useState(false);
  const runId = props.thread.latestRun?.runId ?? null;
  const isFlagged =
    props.thread.runtime?.status === "failed" &&
    runId !== null &&
    isCyberPolicyFailure({
      errorCode: props.thread.runtime.lastErrorCode,
      errorMessage: props.thread.runtime.lastError,
    });

  if (!isFlagged || !runId || props.threadRef === null || dismissed) {
    return null;
  }

  return (
    <CyberPolicyRecoveryCardBody
      {...props}
      threadRef={props.threadRef}
      runId={runId}
      onDismiss={() => setDismissed(true)}
    />
  );
}

function CyberPolicyRecoveryCardBody(
  props: Omit<CyberPolicyRecoveryCardProps, "threadRef"> & {
    readonly threadRef: ScopedThreadRef;
    readonly runId: RunId;
    readonly onDismiss: () => void;
  },
) {
  const m = useMessages();
  const gt = useGT();
  const startTurn = useAtomCommand(threadEnvironment.startTurn);
  const revertCheckpoint = useAtomCommand(threadEnvironment.revertCheckpoint);
  const detail = useAtomValue(environmentThreadDetails.threadAtom(props.threadRef));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentProvider = props.providers.find(
    (provider) => provider.instanceId === props.thread.modelSelection.instanceId,
  );
  const supportsConversationRollback = currentProvider?.supportsConversationRollback !== false;
  const fallbackOptions = props.canSwitchProvider
    ? pickCyberPolicyFallbackModels({
        providers: props.providers,
        currentSelection: props.thread.modelSelection,
        maxChoices: 2,
      })
    : [];
  const projection = detail?.projection ?? null;
  const revertTarget =
    supportsConversationRollback && projection !== null
      ? findCyberPolicyRevertTarget({
          runs: projection.runs,
          turnItems: projection.turnItems,
          messages: projection.messages,
          checkpoints: projection.checkpoints,
          checkpointScopes: projection.checkpointScopes,
        })
      : null;

  const actionsDisabled = busy || props.disabled === true;

  async function handleSwitchAndContinue(selection: ModelSelection) {
    if (!props.canOperate || actionsDisabled) return;
    setBusy(true);
    setError(null);
    const result = await startTurn({
      environmentId: props.environmentId,
      input: {
        threadId: props.thread.id,
        message: {
          messageId: MessageId.make(uuidv4()),
          role: "user",
          text: CYBER_POLICY_CONTINUATION_PROMPT,
          attachments: [],
        },
        modelSelection: selection,
        runtimeMode: props.thread.runtimeMode,
        interactionMode: props.thread.interactionMode,
        dispatchMode: "auto",
      },
    });
    setBusy(false);
    if (AsyncResult.isFailure(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(errorDisplayMessage(cause, m) ?? gt`Could not switch models and continue.`);
      return;
    }
    if (props.composerDraftKey !== null) {
      updateComposerDraftSettings(props.composerDraftKey, { modelSelection: selection });
    }
  }

  async function handleRevertFlaggedTurns(target: CyberPolicyRevertTarget) {
    if (!props.canOperate || actionsDisabled) return;
    setBusy(true);
    setError(null);
    const result = await revertCheckpoint({
      environmentId: props.environmentId,
      input: {
        threadId: props.thread.id,
        checkpointId: target.checkpointId,
        scopeId: target.scopeId,
        turnCount: target.targetTurnCount,
        restoreFiles: false,
      },
    });
    setBusy(false);
    if (AsyncResult.isFailure(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(errorDisplayMessage(cause, m) ?? gt`Could not revert the flagged turns.`);
      return;
    }
    const existingDraft =
      props.composerDraftKey === null ? "" : getComposerDraftSnapshot(props.composerDraftKey).text;
    if (target.restorePrompt.length > 0 && existingDraft.trim().length === 0) {
      props.onChangeDraftMessage?.(target.restorePrompt);
    }
  }

  return (
    <View
      accessibilityRole="alert"
      className="mx-3 mb-2 flex-row gap-2 rounded-xl border border-warning-foreground/25 bg-screen p-3"
    >
      <View className="pt-0.5">
        <ProviderIcon provider={currentProvider?.driver ?? "codex"} size={16} />
      </View>
      <View className="min-w-0 flex-1 gap-1">
        <Text className="text-sm font-t3-medium text-foreground">
          <T>Blocked by OpenAI safety policy</T>
        </Text>
        <Text className="text-sm text-foreground-muted">
          {revertTarget !== null
            ? gt`This Codex context triggered a cybersecurity flag. Follow-up replies in the same context will usually be blocked again. Switch models to continue cleanly, or revert the flagged turns (keeps local file edits).`
            : gt`This Codex context triggered a cybersecurity flag. Follow-up replies in the same context will usually be blocked again. Switch models to continue cleanly.`}
        </Text>
        {props.canOperate ? (
          // The margins cancel the 44pt touch height so the links sit 8pt under the text.
          <View className="-mb-3 -mt-2 flex-row flex-wrap gap-x-4">
            {fallbackOptions.map((option, index) => (
              <CardAction
                key={`${option.selection.instanceId}:${option.selection.model}`}
                label={
                  index === 0
                    ? gt`Switch to ${{ model: option.modelLabel }} & continue`
                    : gt`Use ${{ model: option.modelLabel }}`
                }
                disabled={actionsDisabled}
                onPress={() => void handleSwitchAndContinue(option.selection)}
              />
            ))}
            {revertTarget !== null ? (
              <CardAction
                label={
                  revertTarget.flaggedRunCount > 1
                    ? gt`Revert ${{ count: revertTarget.flaggedRunCount }} flagged turns`
                    : gt`Revert flagged turn`
                }
                disabled={actionsDisabled}
                onPress={() => void handleRevertFlaggedTurns(revertTarget)}
              />
            ) : null}
            <CardAction label={gt`Dismiss`} disabled={busy} muted onPress={props.onDismiss} />
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
            {error}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function CardAction(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly muted?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      hitSlop={{ left: 8, right: 8 }}
      onPress={props.onPress}
      className="min-h-11 justify-center active:opacity-70"
    >
      <Text
        className={
          props.disabled || props.muted
            ? "text-sm font-t3-medium text-foreground-muted"
            : "text-sm font-t3-medium text-primary-text"
        }
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
