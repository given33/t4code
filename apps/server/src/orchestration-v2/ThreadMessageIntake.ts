import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { remapComposerContextAttachments } from "@t3tools/shared/composerContextReferences";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import {
  availableAccountSelection,
  isFallbackOriginRestorable,
  isModelSelectionExhausted,
  isModelSelectionUsable,
} from "@t3tools/shared/usageLimits";
import { appendUserInputAttachmentPaths } from "../provider/userInputAttachments.ts";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { extractedTextPath } from "../attachmentPaths.ts";
import { resolveAttachmentPath } from "../attachmentStore.ts";
import { rpcAuthorizationError } from "../auth/RpcAuthorization.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";

import * as AttachmentClaims from "./AttachmentClaims.ts";
import {
  AccountFallback,
  isNativeMaintenanceCommand,
  isProviderSignOutPrompt,
} from "./CommandPolicy.ts";
import { ProjectionStoreThreadNotFoundError } from "./ProjectionStore.ts";
import * as ThreadLaunch from "./ThreadLaunchService.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitCooldownStore from "./UsageLimitCooldownStore.ts";

// These failures precede commitCommand; generic dispatch errors can follow commits and remain ambiguous.
function dispatchWasNotAccepted(
  error: Orchestrator.OrchestratorV2Error | ThreadManagement.ThreadManagementError,
) {
  switch (error._tag) {
    case "OrchestratorCommandRejectedError":
    case "OrchestratorThreadAlreadyExistsError":
    case "OrchestratorProjectionError":
    case "OrchestratorProviderAdapterError":
    case "OrchestratorCommandPreviouslyRejectedError":
    case "OrchestratorCommandIdConflictError":
    case "OrchestratorSubagentThreadReadOnlyError":
    case "OrchestratorThreadMovedError":
    case "OrchestratorThreadAboveModeLimitError":
    case "OrchestratorProviderSelectionBusyError":
    case "OrchestratorRuntimeModeAboveCeilingError":
    case "OrchestratorSteerBlockedByQuestionError":
    case "ThreadManagementProviderInstanceDisabledError":
    case "ThreadManagementWorktreeRestoreError":
      return true;
    default:
      return false;
  }
}
const isOrchestratorError = Schema.is(Orchestrator.OrchestratorV2Error);
const isThreadManagementError = Schema.is(ThreadManagement.ThreadManagementError);

const releaseUnusedClaims = Effect.fn("ThreadMessageIntake.releaseUnusedClaims")(function* (
  claimedPaths: ReadonlyArray<string>,
  accepted: ReadonlyArray<ChatAttachment>,
) {
  if (claimedPaths.length === 0) return;
  const config = yield* ServerConfig.ServerConfig;
  const retained = new Set(
    accepted.flatMap((attachment) => {
      const path = resolveAttachmentPath({
        attachmentsDir: config.attachmentsDir,
        attachment,
      });
      return path ? [path, extractedTextPath(path)] : [];
    }),
  );
  yield* AttachmentClaims.releaseClaimedAttachments(
    claimedPaths.filter((path) => !retained.has(path)),
  );
});

/**
 * A guest message goes out with the files the guest attached, never ones a client names. They
 * are already the thread's attachments. A message no longer waiting gets none; the orchestrator
 * then refuses or replays the send.
 */
const withGuestAttachments = Effect.fn("ThreadMessageIntake.withGuestAttachments")(function* (
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
) {
  if (command.guestMessageId === undefined) return command;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const { threadId } = command;
  const { thread } = yield* threads.getThreadRecords(threadId, []).pipe(
    // Record reads include deleted threads. Keep the snapshot's not-found error for them.
    Effect.filterOrFail(
      ({ thread }) => thread.deletedAt === null,
      () =>
        new Orchestrator.OrchestratorProjectionError({
          threadId,
          cause: new ProjectionStoreThreadNotFoundError({ threadId }),
        }),
    ),
    Effect.mapError(
      (cause) =>
        new AttachmentClaims.AttachmentClaimError({
          message: "Failed to read the guest message.",
          cause,
        }),
    ),
  );
  const message = thread.guestShare?.messages.find(
    (candidate) => candidate.id === command.guestMessageId && candidate.status === "pending",
  );
  return { ...command, attachments: message?.attachments ?? [] };
});

/**
 * For a caller without `providers:manage`. An edit that omits `attachments` keeps the queued
 * ones, so `/logout` signs out only when the queued message has none. The edit goes on with
 * the files read here, so an edit racing this one cannot strip them afterwards.
 */
export const withQueuedAttachmentsOnSignOutText = Effect.fn(
  "ThreadMessageIntake.withQueuedAttachmentsOnSignOutText",
)(function* (command: Extract<OrchestrationV2Command, { readonly type: "queued-run.edit" }>) {
  if (
    command.attachments !== undefined ||
    !isProviderSignOutPrompt({ text: command.text, attachments: [] })
  ) {
    return command;
  }
  const threads = yield* ThreadManagement.ThreadManagementService;
  // A retry of an accepted edit replays its receipt, even after its run left the queue.
  if (yield* threads.hasReceipt(command.commandId)) return command;
  const { runs } = yield* threads.getThreadRecords(command.threadId, ["runs"], {
    runIds: [command.runId],
  });
  const queuedRun = runs.find((run) => run.id === command.runId && run.status === "queued");
  const attachments =
    queuedRun === undefined
      ? []
      : ((yield* threads.getMessagesById(command.threadId, [queuedRun.userMessageId])).get(
          queuedRun.userMessageId,
        )?.attachments ?? []);
  if (attachments.length === 0) return yield* rpcAuthorizationError(AuthProvidersManageScope);
  return { ...command, attachments };
});

/** Null unless the user lets sends move off an account that is out of usage. */
const readAccountChoice = Effect.fn("ThreadMessageIntake.readAccountChoice")(function* () {
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.orElseSucceed(() => null),
  );
  if (!settings?.fallbackToAvailableAccounts) return null;
  const providers = yield* ProviderRegistry.ProviderRegistry.pipe(
    Effect.flatMap((registry) => registry.getProviders),
  );
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  return (selection: ModelSelection, projectId: ProjectId) =>
    availableAccountSelection({ selection, providers, now, settings, projectId }) ?? selection;
});

const withAvailableAccount = Effect.fn("ThreadMessageIntake.withAvailableAccount")(function* (
  command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
) {
  // Steering and maintenance commands stay on the target account; server continuations validate their own.
  if (
    command.dispatchMode.type === "steer_active" ||
    command.dispatchMode.type === "restart_active" ||
    command.manualContinuationOfRunId !== undefined ||
    command.usageLimitContinuationOfRunId !== undefined ||
    command.restartContinuationOfRunId !== undefined ||
    isNativeMaintenanceCommand(command)
  ) {
    return { command, fallback: undefined };
  }
  const choose = yield* readAccountChoice();
  if (choose === null) return { command, fallback: undefined };
  const threads = yield* ThreadManagement.ThreadManagementService;
  const records = yield* threads
    .getThreadRecords(command.threadId, [])
    .pipe(Effect.orElseSucceed(() => null));
  if (records === null) return { command, fallback: undefined };
  const { thread } = records;
  const selection = command.modelSelection ?? thread.modelSelection;
  const next = choose(selection, thread.projectId);
  return {
    command: next === selection ? command : { ...command, modelSelection: next },
    fallback:
      next === selection
        ? undefined
        : {
            commandId: command.commandId,
            threadSelection: thread.modelSelection,
            requestedSelection: command.modelSelection,
          },
  };
});

const resolveMessageDispatchFallback = Effect.fn(
  "ThreadMessageIntake.resolveMessageDispatchFallback",
)(function* (command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>) {
  if (
    command.dispatchMode.type === "steer_active" ||
    command.createdBy === "agent" ||
    command.fallbackOrigin !== undefined ||
    command.manualContinuationOfRunId !== undefined ||
    command.usageLimitContinuationOfRunId !== undefined ||
    command.restartContinuationOfRunId !== undefined
  ) {
    return command;
  }
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const providerRegistry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  if (settingsService === undefined || providerRegistry === undefined) {
    return command;
  }
  const cooldownStore = Option.getOrUndefined(
    yield* Effect.serviceOption(UsageLimitCooldownStore.UsageLimitCooldownStore),
  );
  const threads = yield* ThreadManagement.ThreadManagementService;
  const thread = yield* threads.getThreadSnapshotWindow(command.threadId, { rowLimit: 1 }).pipe(
    Effect.map(({ projection }) => projection.thread),
    Effect.orElseSucceed(() => null),
  );
  if (thread === null) return command;
  const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
  if (settings === null) return command;
  const providers = yield* providerRegistry.getProviders;
  const now = yield* DateTime.now;
  const nowMs = DateTime.toEpochMillis(now);
  const cooldowns = cooldownStore === undefined ? [] : yield* cooldownStore.getActive(nowMs);
  const fallbackOrigin = thread.fallbackOrigin ?? null;

  // 1. If the thread was previously auto-switched to fallback, switch back once usage returns.
  if (fallbackOrigin !== null) {
    const userChangedModel =
      (command.modelSelection !== undefined &&
        !modelSelectionsEqual(command.modelSelection, fallbackOrigin.fallbackSelection)) ||
      !modelSelectionsEqual(thread.modelSelection, fallbackOrigin.fallbackSelection);
    if (userChangedModel) {
      return { ...command, fallbackOrigin: null };
    }
    if (
      isFallbackOriginRestorable({
        fallbackOrigin,
        providers,
        now: nowMs,
        settings,
        projectId: thread.projectId,
        cooldowns,
      })
    ) {
      return {
        ...command,
        modelSelection: fallbackOrigin.originSelection,
        fallbackOrigin: null,
      };
    }
    return command;
  }

  // 2. Otherwise, if opt-in fallback is enabled and the target model is exhausted, route to fallback.
  const fallback = settings.fallbackModelSelection;
  if (!settings.fallbackOnUsageLimit || fallback === null) {
    return command;
  }
  const requested = command.modelSelection ?? thread.modelSelection;
  if (requested.instanceId === fallback.instanceId && requested.model === fallback.model) {
    return command;
  }
  const exhausted = isModelSelectionExhausted({
    selection: requested,
    providers,
    now: nowMs,
    cooldowns,
  });
  if (
    exhausted === null ||
    !isModelSelectionUsable({
      selection: fallback,
      providers,
      now: nowMs,
      settings,
      projectId: thread.projectId,
      cooldowns,
    })
  ) {
    return command;
  }
  return {
    ...command,
    modelSelection: fallback,
    fallbackOrigin: {
      originSelection: requested,
      fallbackSelection: fallback,
      switchedFromRunId: null,
      switchedAt: DateTime.formatIso(now),
      resetAt: exhausted.resetAt,
    },
  };
});

const resolveLaunchFallback = Effect.fn("ThreadMessageIntake.resolveLaunchFallback")(function* (
  input: ThreadLaunch.ThreadLaunchInput,
) {
  if (input.createdBy === "agent" || input.fallbackOrigin !== undefined) {
    return input;
  }
  const settingsService = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const providerRegistry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  if (settingsService === undefined || providerRegistry === undefined) {
    return input;
  }
  const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
  const fallback = settings?.fallbackModelSelection ?? null;
  if (!settings?.fallbackOnUsageLimit || fallback === null) {
    return input;
  }
  if (
    input.modelSelection.instanceId === fallback.instanceId &&
    input.modelSelection.model === fallback.model
  ) {
    return input;
  }
  const cooldownStore = Option.getOrUndefined(
    yield* Effect.serviceOption(UsageLimitCooldownStore.UsageLimitCooldownStore),
  );
  const providers = yield* providerRegistry.getProviders;
  const now = yield* DateTime.now;
  const nowMs = DateTime.toEpochMillis(now);
  const cooldowns = cooldownStore === undefined ? [] : yield* cooldownStore.getActive(nowMs);
  const exhausted = isModelSelectionExhausted({
    selection: input.modelSelection,
    providers,
    now: nowMs,
    cooldowns,
  });
  if (
    exhausted === null ||
    !isModelSelectionUsable({
      selection: fallback,
      providers,
      now: nowMs,
      settings,
      projectId: input.projectId,
      cooldowns,
    })
  ) {
    return input;
  }
  return {
    ...input,
    modelSelection: fallback,
    fallbackOrigin: {
      originSelection: input.modelSelection,
      fallbackSelection: fallback,
      switchedFromRunId: null,
      switchedAt: DateTime.formatIso(now),
      resetAt: exhausted.resetAt,
    },
  };
});

/**
 * `sender.managesProviders` is whether the caller holds `providers:manage`. RPC authorization
 * has already checked every command whose payload shows a provider sign-out; a queued edit
 * that keeps its attachments is the one case decided here.
 */
export const dispatchCommand = Effect.fn("ThreadMessageIntake.dispatchCommand")(function* (
  incoming: OrchestrationV2Command,
  sender: { readonly managesProviders: boolean },
) {
  const prepared =
    incoming.type === "message.dispatch"
      ? yield* withGuestAttachments(incoming).pipe(
          Effect.flatMap(withAvailableAccount),
          Effect.filterOrElse(
            (result) => result.fallback !== undefined,
            (result) =>
              resolveMessageDispatchFallback(result.command).pipe(
                Effect.map((command) => ({ command, fallback: undefined })),
              ),
          ),
        )
      : {
          command:
            incoming.type === "queued-run.edit" && !sender.managesProviders
              ? yield* withQueuedAttachmentsOnSignOutText(incoming)
              : incoming,
          fallback: undefined,
        };
  const { command } = prepared;
  const threads = yield* ThreadManagement.ThreadManagementService;
  if (command.type === "runtime-request.respond" && command.attachmentsByQuestionId) {
    const config = yield* ServerConfig.ServerConfig;
    const incomingByQuestionId = command.attachmentsByQuestionId;
    yield* AttachmentClaims.validateAttachmentLimits(Object.values(incomingByQuestionId).flat());
    const claimedPaths: string[] = [];
    const prepared = yield* Effect.gen(function* () {
      const attachmentsByQuestionId: import("@t3tools/contracts/providerPolicy").UserInputAttachments =
        {};
      for (const [questionId, attachments] of Object.entries(incomingByQuestionId)) {
        const claimed = yield* AttachmentClaims.claimPendingAttachments({
          threadId: command.threadId,
          attachments,
        });
        claimedPaths.push(...claimed.claimedPaths);
        Object.defineProperty(attachmentsByQuestionId, questionId, {
          value: claimed.attachments,
          enumerable: true,
        });
      }
      // An answer by message carries its files as message attachments, not paths in its text.
      const { runtimeRequests } = yield* threads
        .getThreadRecords(command.threadId, ["runtimeRequests"], {
          runtimeRequestStatuses: ["pending"],
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new AttachmentClaims.AttachmentClaimError({
                message: "Failed to read the question.",
                cause,
              }),
          ),
        );
      const answersByMessage =
        runtimeRequests.find((request) => request.id === command.requestId)?.responseCapability
          .type === "message";
      const answers = answersByMessage
        ? (command.answers ?? {})
        : yield* appendUserInputAttachmentPaths({
            answers: command.answers ?? {},
            attachmentsByQuestionId,
            attachmentsDir: config.attachmentsDir,
          }).pipe(
            Effect.mapError(
              (cause) => new AttachmentClaims.AttachmentClaimError({ message: cause.issue }),
            ),
          );
      return { answers, attachmentsByQuestionId };
    }).pipe(Effect.onError(() => AttachmentClaims.releaseClaimedAttachments(claimedPaths)));
    return yield* threads
      .dispatch({
        ...command,
        answers: prepared.answers,
        attachmentsByQuestionId: prepared.attachmentsByQuestionId,
      })
      .pipe(
        Effect.tap((result) => {
          // Replayed receipts refer to the first answer; release this attempt's unused copies only with a resolved item.
          // Missing questionAnswer means no accepted attachments; missing resolution leaves delivery ambiguous.
          const answeredItems = result.storedEvents.flatMap(({ event }) =>
            event.type === "turn-item.updated" &&
            event.payload.type === "user_input_request" &&
            event.payload.requestId === command.requestId
              ? [event.payload]
              : [],
          );
          return answeredItems.length > 0
            ? releaseUnusedClaims(
                claimedPaths,
                answeredItems.flatMap((item) =>
                  item.questionAnswer === undefined
                    ? []
                    : Object.values(item.questionAnswer.attachmentsByQuestionId).flat(),
                ),
              )
            : Effect.void;
        }),
        Effect.tapError((error) =>
          dispatchWasNotAccepted(error)
            ? AttachmentClaims.releaseClaimedAttachments(claimedPaths)
            : Effect.void,
        ),
      );
  }
  if (
    command.type !== "message.dispatch" &&
    (command.type !== "queued-run.edit" || command.attachments === undefined)
  )
    return yield* threads.dispatch(command);
  // An accepted edit's retry replays its receipt even if a later cleanup removed its files.
  if (command.type === "queued-run.edit") {
    if (yield* threads.hasReceipt(command.commandId)) {
      return yield* threads.dispatch(command);
    }
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    // A stale view can keep a file that another client's edit dropped and deleted.
    for (const attachment of command.attachments ?? []) {
      if (AttachmentClaims.attachmentIsPendingUpload(attachment)) continue;
      const path = resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment });
      if (
        path !== null &&
        !(yield* fileSystem.exists(path).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* new AttachmentClaims.AttachmentClaimError({
          message: `Attachment '${attachment.name}' cannot be sent: attachment not found.`,
        });
      }
    }
  }
  // Register cleanup as the claim completes. A live confirmation may cancel a
  // retry before dispatch starts, or while it waits for the thread lock.
  const claim = yield* Effect.acquireRelease(
    AttachmentClaims.claimPendingAttachments({
      threadId: command.threadId,
      attachments: command.attachments ?? [],
    }),
    (claimed, exit) => {
      if (!Exit.hasInterrupts(exit) || claimed.claimedPaths.length === 0) return Effect.void;
      // The stored message decides, not the receipt: a failed read must keep the files.
      return Effect.gen(function* () {
        const messageId =
          command.type === "message.dispatch"
            ? command.messageId
            : (yield* threads.getThreadRecords(command.threadId, ["runs"], {
                runIds: [command.runId],
              })).runs[0]?.userMessageId;
        const stored =
          messageId === undefined
            ? undefined
            : (yield* threads.getMessagesById(command.threadId, [messageId])).get(messageId);
        yield* releaseUnusedClaims(claimed.claimedPaths, stored?.attachments ?? []);
      }).pipe(Effect.ignore({ log: "Warn" }));
    },
    { interruptible: true },
  ).pipe(Effect.result);
  if (claim._tag === "Failure") {
    // A retry can lose access to the upload after the first send or edit committed its own copy.
    if (yield* threads.hasReceipt(command.commandId)) {
      return yield* threads.dispatch(command);
    }
    return yield* claim.failure;
  }
  const claimed = claim.success;
  return yield* threads
    .dispatch({
      ...command,
      attachments: claimed.attachments,
      ...(command.context
        ? {
            context: remapComposerContextAttachments(
              command.context,
              command.attachments ?? [],
              claimed.attachments,
            ),
          }
        : {}),
    })
    .pipe(
      Effect.provideService(AccountFallback, prepared.fallback),
      Effect.tap((result) =>
        releaseUnusedClaims(
          claimed.claimedPaths,
          result.storedEvents.flatMap(({ event }) =>
            event.type === "message.updated" ? event.payload.attachments : [],
          ),
        ),
      ),
      Effect.tapError((error) =>
        dispatchWasNotAccepted(error)
          ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)
          : Effect.void,
      ),
    );
}, Effect.scoped);

class AttachmentSendConflictError extends Schema.TaggedError<AttachmentSendConflictError>()(
  "AttachmentSendConflictError",
  {},
) {
  override get message(): string {
    return "This clientRequestId was already used for another send. Use a new key for a new message.";
  }
}

const sendToThread = Effect.fn("ThreadMessageIntake.sendToThread")(function* (
  input: ThreadManagement.ThreadManagementSendInput,
) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const claim = yield* AttachmentClaims.claimPendingAttachments(input).pipe(Effect.result);
  if (claim._tag === "Failure") {
    // A rejected send's retry replays its rejection even after the upload is gone.
    if (yield* threads.hasReceipt(input.commandId)) return yield* threads.sendToThread(input);
    return yield* claim.failure;
  }
  const claimed = claim.success;
  return yield* threads.sendToThread({ ...input, attachments: claimed.attachments }).pipe(
    Effect.tap((result) => releaseUnusedClaims(claimed.claimedPaths, result.message.attachments)),
    Effect.tapError((error) =>
      dispatchWasNotAccepted(error)
        ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)
        : Effect.void,
    ),
  );
});

export const makeAttachmentSender = Effect.gen(function* () {
  const sends = yield* KeyedLock.make<CommandId>();
  return Effect.fn("ThreadMessageIntake.sendAttachments")(function* ({
    retryable,
    ...input
  }: ThreadManagement.ThreadManagementSendInput & { readonly retryable: boolean }) {
    if (!retryable) return yield* sendToThread(input);
    // Claims happen before dispatch takes the thread lock. Only the first call needs the pending files.
    return yield* sends.withLock(
      input.commandId,
      Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        if (!(yield* threads.hasAcceptedReceipt(input.commandId)))
          return yield* sendToThread(input);
        const { runs } = yield* threads.getProjectThreadRecords(input, ["runs"], {
          runForMessageId: input.messageId,
        });
        const run = runs[0];
        if (run === undefined) return yield* new AttachmentSendConflictError();
        return { run };
      }),
    );
  });
});

export const launchThread = Effect.fn("ThreadMessageIntake.launchThread")(function* (
  incoming: ThreadLaunch.ThreadLaunchInput,
) {
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const choose = yield* readAccountChoice();
  const afterAccountChoice =
    choose === null
      ? incoming
      : {
          ...incoming,
          modelSelection: choose(incoming.modelSelection, incoming.projectId),
        };
  const input = yield* resolveLaunchFallback(afterAccountChoice);
  yield* AttachmentClaims.validateAttachmentLimits(input.initialMessage?.attachments ?? []);
  if (!input.initialMessage?.attachments.some(AttachmentClaims.attachmentIsPendingUpload)) {
    return yield* launches.launch(input);
  }
  if (input.threadId === undefined) {
    return yield* new AttachmentClaims.AttachmentClaimError({
      message: "Uploaded attachments need a thread id at launch.",
    });
  }
  const claimed = yield* AttachmentClaims.claimPendingAttachments({
    threadId: input.threadId,
    attachments: input.initialMessage.attachments,
  });
  return yield* launches
    .launch({
      ...input,
      initialMessage: {
        ...input.initialMessage,
        attachments: claimed.attachments,
        ...(input.initialMessage.context
          ? {
              context: remapComposerContextAttachments(
                input.initialMessage.context,
                input.initialMessage.attachments,
                claimed.attachments,
              ),
            }
          : {}),
      },
    })
    .pipe(
      Effect.tap((result) =>
        releaseUnusedClaims(
          claimed.claimedPaths,
          result.projection.messages.flatMap((message) => message.attachments),
        ),
      ),
      Effect.tapError((error) => {
        if (error._tag === "ThreadManagementProviderInstanceDisabledError") {
          return AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths);
        }
        // Project/receipt reads precede dispatch; create-thread errors can wrap post-message reads and prove nothing alone.
        const notAccepted =
          error.operation === "resolve-project" ||
          error.operation === "read-receipt" ||
          ((error.operation === "create-thread" || error.operation === "dispatch-message") &&
            (isOrchestratorError(error.cause) || isThreadManagementError(error.cause)) &&
            // Projection errors under create-thread can occur after the message commit.
            (error.operation !== "create-thread" ||
              error.cause._tag !== "OrchestratorProjectionError") &&
            dispatchWasNotAccepted(error.cause));
        return notAccepted
          ? AttachmentClaims.releaseClaimedAttachments(claimed.claimedPaths)
          : Effect.void;
      }),
    );
});
