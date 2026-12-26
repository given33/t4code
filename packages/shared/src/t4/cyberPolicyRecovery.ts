import type {
  CheckpointId,
  CheckpointScopeId,
  MessageId,
  RunId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointScope,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";

const CYBER_POLICY_ERROR_CODE = "cyberPolicy";

export const CYBER_POLICY_CONTINUATION_PROMPT =
  "Continue the interrupted task from the previous turn using neutral engineering terms. Review the latest context and recent subagent results before proceeding.";

const CYBER_POLICY_MESSAGE_PATTERN =
  /flagged for possible cybersecurity risk|apply for daybreak access/i;

export function isCyberPolicyFailure(input: {
  readonly errorCode?: string | null | undefined;
  readonly errorMessage?: string | null | undefined;
}): boolean {
  if (input.errorCode === CYBER_POLICY_ERROR_CODE) return true;
  if (input.errorCode != null && input.errorCode.trim().length > 0) return false;
  return (
    typeof input.errorMessage === "string" && CYBER_POLICY_MESSAGE_PATTERN.test(input.errorMessage)
  );
}

export interface CyberPolicyFallbackOption {
  readonly selection: ModelSelection;
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly driver: ProviderDriverKind;
  readonly isCrossProvider: boolean;
}

const CROSS_PROVIDER_DRIVER_PRIORITY: Readonly<Record<string, number>> = {
  antigravity: 0,
  claudeAgent: 1,
  cursor: 2,
  opencode: 3,
  pi: 4,
};

function providerPriority(driver: string, currentDriver: string): number {
  if (driver === currentDriver) return 100;
  return CROSS_PROVIDER_DRIVER_PRIORITY[driver] ?? 50;
}

function isModelUsable(provider: ServerProvider, model: ServerProviderModel): boolean {
  if (model.isLegacy === true) return false;
  if (model.subProvider) {
    const sub = provider.subProviders?.find((entry) => entry.name === model.subProvider);
    if (sub?.unavailableReason) return false;
  }
  return true;
}

function pickPrimaryModelForProvider(
  provider: ServerProvider,
  currentSelection: ModelSelection,
  isModelAllowed?: (selection: ModelSelection) => boolean,
): ServerProviderModel | null {
  const candidates = provider.models.filter(
    (model) =>
      isModelUsable(provider, model) &&
      !(
        provider.instanceId === currentSelection.instanceId && model.slug === currentSelection.model
      ) &&
      (isModelAllowed?.({ instanceId: provider.instanceId, model: model.slug }) ?? true),
  );
  if (candidates.length === 0) return null;
  return candidates.find((model) => model.isDefault === true) ?? candidates[0] ?? null;
}

export function pickCyberPolicyFallbackModels(input: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly currentSelection: ModelSelection;
  readonly maxChoices?: number;
  readonly isModelAllowed?: (selection: ModelSelection) => boolean;
}): ReadonlyArray<CyberPolicyFallbackOption> {
  const maxChoices = input.maxChoices ?? 3;
  const currentProvider = input.providers.find(
    (provider) => provider.instanceId === input.currentSelection.instanceId,
  );
  const currentDriver: string = currentProvider?.driver ?? "codex";
  // Switching models within the same Codex driver reuses the flagged native thread context,
  // so only ready cross-provider models are offered for clean continuation.
  const usableProviders = input.providers
    .filter(
      (provider) =>
        provider.enabled &&
        provider.installed &&
        provider.status !== "error" &&
        provider.status !== "disabled" &&
        provider.auth.status !== "unauthenticated" &&
        !provider.unavailableReason &&
        provider.driver !== currentDriver &&
        provider.models.length > 0,
    )
    .sort((a, b) => {
      const priorityDiff =
        providerPriority(a.driver, currentDriver) - providerPriority(b.driver, currentDriver);
      if (priorityDiff !== 0) return priorityDiff;
      return a.instanceId.localeCompare(b.instanceId);
    });

  const options: Array<CyberPolicyFallbackOption> = [];
  for (const provider of usableProviders) {
    if (options.length >= maxChoices) break;
    const model = pickPrimaryModelForProvider(
      provider,
      input.currentSelection,
      input.isModelAllowed,
    );
    if (model === null) continue;
    options.push({
      selection: {
        instanceId: provider.instanceId,
        model: model.slug,
      },
      providerLabel: provider.displayName?.trim() || provider.driver,
      modelLabel: model.shortName?.trim() || model.name,
      driver: provider.driver,
      isCrossProvider: provider.driver !== currentDriver,
    });
  }
  return options;
}

export interface CyberPolicyRevertTarget {
  readonly targetTurnCount: number;
  readonly checkpointId: CheckpointId;
  readonly scopeId: CheckpointScopeId;
  readonly flaggedRunCount: number;
  readonly restorePrompt: string;
}

export interface CyberPolicyRevertTurnItem {
  readonly runId: RunId | null;
  readonly type: string;
  readonly messageId?: MessageId | undefined;
  readonly text?: string | undefined;
  readonly failure?:
    | string
    | {
        readonly code?: string | null | undefined;
        readonly message: string;
      }
    | undefined;
}

export interface CyberPolicyRevertMessage {
  readonly id: MessageId;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
}

function isRunCyberPolicyFailed(
  run: Pick<OrchestrationV2Run, "id" | "status">,
  turnItems: ReadonlyArray<CyberPolicyRevertTurnItem>,
): boolean {
  if (run.status !== "failed") return false;
  return turnItems.some(
    (item) =>
      item.runId === run.id &&
      item.type === "error" &&
      typeof item.failure === "object" &&
      item.failure !== null &&
      isCyberPolicyFailure({
        errorCode: item.failure.code ?? null,
        errorMessage: item.failure.message,
      }),
  );
}

/**
 * Finds the latest clean conversation checkpoint before a trailing streak of
 * `cyberPolicy`-blocked runs so Codex can revert the poisoned turn(s) without touching files.
 */
export function findCyberPolicyRevertTarget(input: {
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">>;
  readonly turnItems: ReadonlyArray<CyberPolicyRevertTurnItem>;
  readonly messages?: ReadonlyArray<CyberPolicyRevertMessage> | undefined;
  readonly checkpoints: ReadonlyArray<
    Pick<
      OrchestrationV2Checkpoint,
      "id" | "scopeId" | "ordinalWithinScope" | "appRunOrdinal" | "conversationOnly" | "status"
    >
  >;
  readonly checkpointScopes: ReadonlyArray<
    Pick<OrchestrationV2CheckpointScope, "id" | "repositoryPath">
  >;
}): CyberPolicyRevertTarget | null {
  const activeRuns = input.runs
    .filter((run) => run.status !== "rolled_back" && run.status !== "cancelled")
    .sort((a, b) => a.ordinal - b.ordinal);
  if (activeRuns.length === 0) return null;

  let firstFlaggedIndex = activeRuns.length;
  for (let index = activeRuns.length - 1; index >= 0; index -= 1) {
    const run = activeRuns[index];
    if (run && isRunCyberPolicyFailed(run, input.turnItems)) {
      firstFlaggedIndex = index;
    } else {
      break;
    }
  }
  if (firstFlaggedIndex === activeRuns.length) return null;

  const firstFlaggedRun = activeRuns[firstFlaggedIndex];
  if (!firstFlaggedRun) return null;
  // Run ordinals are monotonic across rollbacks/cancellations, so target the
  // preceding active run's ordinal rather than assuming `ordinal - 1` exists.
  const targetTurnCount = firstFlaggedIndex > 0 ? activeRuns[firstFlaggedIndex - 1]!.ordinal : 0;
  if (targetTurnCount < 0) return null;

  const repositoryScopeIds = new Set(
    input.checkpointScopes
      .filter(
        (scope) =>
          typeof scope.repositoryPath === "string" && scope.repositoryPath.trim().length > 0,
      )
      .map((scope) => scope.id),
  );
  const checkpoint = input.checkpoints.findLast(
    (candidate) =>
      !repositoryScopeIds.has(candidate.scopeId) &&
      candidate.status !== "stale" &&
      (candidate.appRunOrdinal === targetTurnCount ||
        (candidate.appRunOrdinal === null &&
          candidate.ordinalWithinScope === targetTurnCount &&
          (targetTurnCount === 0 || candidate.conversationOnly === true))),
  );
  if (checkpoint === undefined) return null;

  const firstFlaggedUserItem = input.turnItems.find(
    (item) => item.runId === firstFlaggedRun.id && item.type === "user_message",
  );
  const resolvedMessageText =
    firstFlaggedUserItem?.text ??
    (firstFlaggedUserItem?.messageId !== undefined
      ? input.messages?.find(
          (message) => message.role === "user" && message.id === firstFlaggedUserItem.messageId,
        )?.text
      : undefined);

  return {
    targetTurnCount,
    checkpointId: checkpoint.id,
    scopeId: checkpoint.scopeId,
    flaggedRunCount: activeRuns.length - firstFlaggedIndex,
    restorePrompt: resolvedMessageText?.trim() ?? "",
  };
}
