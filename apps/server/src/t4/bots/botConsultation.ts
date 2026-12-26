import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  T4_BOT_CONSULT_MAX_TIMEOUT_MS,
  T4_BOT_CONSULT_THREAD_TAG,
  type T4BotConsultInput,
  type T4BotConsultResult,
  type T4BotDirectoryEntry,
  type T4BotError,
  type T4BotListInput,
  type T4BotListResult,
} from "@t3tools/contracts/t4/bot";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
} from "@t3tools/provider-core/server/subagentProjection";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { resolveBotTarget } from "@t3tools/shared/t4/botMentions";
import type * as Tool from "effect/ai/Tool";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { callerLinkOrigin } from "../../mcp/linkOrigin.ts";
import { assertLiveCaller, readCaller } from "../../mcp/threadAccess.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as RealmGate from "../realm/RealmGate.ts";
import * as BotService from "./BotService.ts";
import {
  readOnlyConsultDenied,
  UntrustedIngressGuard,
  untrustedIngressDenied,
} from "./UntrustedIngressGuard.ts";

const failure = (error: T4BotError) =>
  new OrchestratorMcpFailure({
    code: error.code,
    message: error.message,
  });

const buildConsultPrompt = (input: {
  readonly callerTitle: string | null;
  readonly callerEnvironmentId: string;
  readonly question: string;
  readonly context?: string | undefined;
}): string => {
  const fromParts = [
    input.callerTitle ? `caller=${JSON.stringify(input.callerTitle)}` : undefined,
    `environment=${JSON.stringify(input.callerEnvironmentId)}`,
  ].filter((part): part is string => part !== undefined);
  const openTag = `<t4_bot_consult_request ${fromParts.join(" ")}>`;
  const contextBlock = input.context ? `\n<context>\n${input.context}\n</context>` : "";
  return `${openTag}\n${input.question}${contextBlock}\n</t4_bot_consult_request>`;
};

const questionTitlePreview = (question: string): string => {
  const singleLine = question.replace(/\s+/g, " ").trim();
  return singleLine.length > 48 ? `${singleLine.slice(0, 47)}...` : singleLine || "Question";
};

const deriveConsultIds = Effect.fn("botConsultation.deriveConsultIds")(function* (input: {
  readonly namespace: string;
  readonly botThreadId: ThreadId;
  readonly clientRequestId: string | undefined;
}) {
  if (input.clientRequestId !== undefined) {
    const digest = yield* Effect.serviceOption(Digest.Digest);
    if (Option.isSome(digest)) {
      const hash = yield* digest.value
        .digest(
          Digest.sha256,
          new TextEncoder().encode(
            `${input.namespace}\n${input.botThreadId}\n${input.clientRequestId}`,
          ),
        )
        .pipe(Effect.map(Hex.encode), Effect.orDie);
      const short = hash.slice(0, 24);
      return {
        commandId: CommandId.make(`cmd:t4-bot-consult:${short}`),
        consultThreadId: ThreadId.make(`thread:t4-bot-consult:${short}`),
        messageId: MessageId.make(`message:t4-bot-consult:${short}`),
      };
    }
  }
  const nonce = yield* randomUuidV4;
  return {
    commandId: CommandId.make(`cmd:t4-bot-consult:${nonce}`),
    consultThreadId: ThreadId.make(`thread:t4-bot-consult:${nonce}`),
    messageId: MessageId.make(`message:t4-bot-consult:${nonce}`),
  };
});

export interface BotConsultTools<
  TList extends Tool.Any & {
    readonly parametersSchema: { readonly Type: T4BotListInput };
    readonly successSchema: { readonly Type: T4BotListResult };
  },
  TConsult extends Tool.Any & {
    readonly parametersSchema: { readonly Type: T4BotConsultInput };
    readonly successSchema: { readonly Type: T4BotConsultResult };
  },
> {
  readonly listTool: TList;
  readonly consultTool: TConsult;
}

export const executeBotConsultation = Effect.fn("botConsultation.execute")(function* <
  TList extends Tool.Any & {
    readonly parametersSchema: { readonly Type: T4BotListInput };
    readonly successSchema: { readonly Type: T4BotListResult };
  },
  TConsult extends Tool.Any & {
    readonly parametersSchema: { readonly Type: T4BotConsultInput };
    readonly successSchema: { readonly Type: T4BotConsultResult };
  },
>(params: Omit<T4BotConsultInput, "environmentId">, tools: BotConsultTools<TList, TConsult>) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const service = yield* BotService.BotService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const guard = yield* Effect.serviceOption(UntrustedIngressGuard);

  let caller: {
    readonly id: ThreadId;
    readonly projectId: import("@t3tools/contracts/baseSchemas").ProjectId;
    readonly title: string;
    readonly activeRunId: import("@t3tools/contracts/baseSchemas").RunId | null;
  } | null = null;
  let callerRootThreadId: ThreadId | null = null;
  let linkOrigin: ReturnType<typeof callerLinkOrigin> = undefined;

  if (scope.thread !== undefined) {
    const ctx = yield* readCaller();
    if (!ctx.caller) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          "t4_bot_consult requires a live calling thread or authenticated linked environment.",
      });
    }
    yield* assertLiveCaller(ctx);
    linkOrigin = callerLinkOrigin(ctx);
    if (Option.isSome(guard)) {
      if (yield* guard.value.isReadOnlyConsultCaller({ threadId: ctx.caller.id })) {
        return yield* readOnlyConsultDenied("t4_bot_consult");
      }
      if (
        yield* guard.value.isUntrustedCaller({
          threadId: ctx.caller.id,
          activeRunId: ctx.caller.activeRunId ?? null,
        })
      ) {
        return yield* untrustedIngressDenied("t4_bot_consult");
      }
    }
    caller = ctx.caller;
    let currentThreadId = ctx.caller.id;
    for (let hop = 0; hop < 8; hop++) {
      const shell = yield* threads
        .getThreadShell(currentThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell === null) break;
      if (
        shell.lineage.relationshipToParent !== "subagent" ||
        shell.lineage.parentThreadId === null ||
        shell.lineage.sideChat === true
      ) {
        callerRootThreadId = shell.id;
        break;
      }
      currentThreadId = shell.lineage.parentThreadId;
    }
  } else if (scope.client?.linked === true) {
    if (scope.client.access === "read-only") {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "Read-only linked environments cannot start Specialist Bot consultations.",
      });
    }
    linkOrigin = {
      sessionId: scope.client.sessionId,
      label: scope.client.label,
    };
  } else {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "t4_bot_consult requires a live calling thread or authenticated linked environment.",
    });
  }

  const inboundLinked = scope.client?.linked === true;
  const inboundNonDirectRelay = inboundLinked && scope.client?.directTransport === false;
  const localMatch = yield* service
    .resolveConsultTarget({
      target: params.target,
      callerRootThreadId,
      callerProjectId: caller?.projectId ?? null,
      inboundLinked,
      inboundNonDirectRelay,
    })
    .pipe(Effect.mapError(failure));

  if (Option.isNone(localMatch)) {
    const realmGate = yield* Effect.serviceOption(RealmGate.RealmGate);
    const callerIsCompany =
      caller !== null && Option.isSome(realmGate)
        ? (yield* realmGate.value.projectRealm(caller.projectId)) === "company"
        : false;
    const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    if (
      inboundLinked ||
      scope.linkedEnvironments === false ||
      callerIsCompany ||
      Option.isNone(forwarding)
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: `No on-duty Specialist Bot matched '${params.target}'. Call t4_bot_list() to see available specialists.`,
      });
    }
    const linksResult = yield* forwarding.value.links(scope).pipe(Effect.orElseSucceed(() => null));
    const reachableLinks = linksResult?.links.filter((link) => link.status === "reachable") ?? [];
    if (reachableLinks.length === 0) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: `No on-duty Specialist Bot matched '${params.target}'. Call t4_bot_list() to see available specialists.`,
      });
    }
    const remoteLists = yield* Effect.forEach(
      reachableLinks,
      (link) =>
        forwarding.value
          .call(scope, tools.listTool, link.environmentId, {
            environmentId: link.environmentId,
            localOnly: true,
          } as Tool.Parameters<TList>)
          .pipe(
            Effect.timeoutOption("3 seconds"),
            Effect.map(
              Option.match({
                onNone: (): ReadonlyArray<T4BotDirectoryEntry> => [],
                onSome: (res) => (res as T4BotListResult).bots,
              }),
            ),
            Effect.orElseSucceed((): ReadonlyArray<T4BotDirectoryEntry> => []),
          ),
      { concurrency: 4 },
    );
    const remoteBots = remoteLists.flat();
    const remoteResolution = resolveBotTarget(remoteBots, params.target);
    if (remoteResolution._tag === "not_found") {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: `No on-duty Specialist Bot matched '${params.target}'. Call t4_bot_list() to see available specialists.`,
      });
    }
    if (remoteResolution._tag === "ambiguous") {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Ambiguous Specialist Bot target '${params.target}' across linked machines. Disambiguate with environmentId and threadId: ${remoteResolution.candidates.map((c) => `@${c.slug} on ${c.environmentLabel} (environmentId=${c.environmentId}, threadId=${c.threadId})`).join(", ")}`,
      });
    }
    return yield* forwarding.value.call(
      scope,
      tools.consultTool,
      remoteResolution.candidate.environmentId,
      {
        ...params,
        environmentId: remoteResolution.candidate.environmentId,
        target: remoteResolution.candidate.threadId,
      } as Tool.Parameters<TConsult>,
    );
  }

  const target = localMatch.value;
  const botShell = yield* threads
    .getThreadShell(target.threadId)
    .pipe(Effect.orElseSucceed(() => null));
  if (botShell === null || botShell.deletedAt !== null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: `Specialist Bot @${target.slug} thread '${target.threadId}' was not found.`,
    });
  }

  const launches = yield* Effect.serviceOption(ThreadLaunch.ThreadLaunchService);
  if (Option.isNone(launches)) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "ThreadLaunchService is unavailable for read-only Bot consultations.",
    });
  }

  const { commandId, consultThreadId, messageId } = yield* deriveConsultIds({
    namespace: scope.requestNamespace,
    botThreadId: target.threadId,
    clientRequestId: params.clientRequestId,
  });

  const promptText = buildConsultPrompt({
    callerTitle: caller?.title ?? scope.client?.senderThread?.title ?? null,
    callerEnvironmentId: scope.client?.senderThread?.environmentId ?? scope.environmentId,
    question: params.question,
    context: params.context,
  });

  const launched = yield* launches.value
    .launch({
      commandId,
      threadId: consultThreadId,
      projectId: botShell.projectId,
      title: `Consult @${target.slug}: ${questionTitlePreview(params.question)}`,
      titleRenamed: true,
      modelSelection: botShell.modelSelection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      ...(botShell.toolOverrides === undefined ? {} : { toolOverrides: botShell.toolOverrides }),
      workspaceStrategy:
        botShell.worktreePath !== null
          ? {
              type: "existing_worktree",
              worktreePath: botShell.worktreePath,
              ...(botShell.branch === null ? {} : { branch: botShell.branch }),
            }
          : {
              type: "root",
              ...(botShell.branch === null ? {} : { branch: botShell.branch }),
            },
      parentSubagent: {
        parentThreadId: botShell.id,
        rootThreadId: botShell.lineage.rootThreadId,
      },
      tags: [T4_BOT_CONSULT_THREAD_TAG],
      createdBy: "agent",
      creationSource: "mcp",
      ...(linkOrigin === undefined ? {} : { linkOrigin }),
      initialMessage: {
        messageId,
        text: promptText,
        attachments: [],
        ...(caller !== null ? { senderThreadId: caller.id } : {}),
        ...(scope.client?.senderThread === undefined
          ? {}
          : { linkedSender: scope.client.senderThread }),
        ...(params.outputSchema === undefined ? {} : { outputSchema: params.outputSchema }),
      },
    })
    .pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: `Failed to start read-only consultation with @${target.slug}: ${error.message}`,
          }),
      ),
    );

  const run =
    launched.projection.runs.find((candidate) => candidate.userMessageId === messageId) ??
    launched.projection.runs.at(-1);
  if (run === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `Consultation thread '${consultThreadId}' started without a run.`,
    });
  }

  const settleConsultThread = Effect.suspend(() =>
    threads
      .dispatch({
        type: "thread.settle",
        commandId: CommandId.make(`${commandId}:settle`),
        threadId: consultThreadId,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("botConsultation.cleanup settle failed", { consultThreadId, cause }),
        ),
      ),
  );

  const hardStopConsultThread = Effect.uninterruptible(
    Effect.gen(function* () {
      const stopNonce = yield* randomUuidV4;
      yield* threads
        .dispatch({
          type: "thread.stop",
          commandId: CommandId.make(`${commandId}:stop:${stopNonce}`),
          threadId: consultThreadId,
          stopDelegatedTasks: true,
          reason: "Read-only Bot consultation ended",
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("botConsultation.cleanup stop failed", { consultThreadId, cause }),
          ),
        );
      yield* threads
        .interruptThread({
          projectId: botShell.projectId,
          commandId: CommandId.make(`${commandId}:interrupt:${stopNonce}`),
          threadId: consultThreadId,
          runId: run.id,
          followRestart: true,
          reason: "Read-only Bot consultation ended",
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("botConsultation.cleanup interrupt failed", {
              consultThreadId,
              cause,
            }),
          ),
        );
      yield* settleConsultThread;
    }),
  );

  const timeoutMs = Math.min(
    T4_BOT_CONSULT_MAX_TIMEOUT_MS,
    Math.max(1_000, params.timeoutMs ?? T4_BOT_CONSULT_MAX_TIMEOUT_MS),
  );

  const afterSequence = yield* threads
    .getThreadEventSequence(consultThreadId)
    .pipe(Effect.orElseSucceed(() => 0));

  const waitForPendingRequest = Effect.gen(function* () {
    const existing = yield* threads
      .getThreadRecords(consultThreadId, ["runtimeRequests"], {
        runtimeRequestStatuses: ["pending"],
      })
      .pipe(Effect.orElseSucceed(() => ({ runtimeRequests: [] })));
    if (
      existing.runtimeRequests.some(
        (request) => request.status === "pending" && request.kind !== "auth_refresh",
      )
    ) {
      return "pending_request" as const;
    }
    yield* threads
      .streamStoredEventsFrom({
        threadId: consultThreadId,
        afterSequence,
        eventType: "runtime-request.updated",
      })
      .pipe(
        Stream.filter(
          (stored) =>
            stored.event.type === "runtime-request.updated" &&
            stored.event.payload.status === "pending" &&
            stored.event.payload.kind !== "auth_refresh",
        ),
        Stream.runHead,
        Effect.catch((error) =>
          Effect.logWarning("botConsultation.waitForPendingRequest stream failed", {
            consultThreadId,
            error,
          }).pipe(Effect.andThen(Effect.never)),
        ),
      );
    return "pending_request" as const;
  });

  const baseResult = {
    environmentId: target.environmentId,
    environmentLabel: target.environmentLabel,
    botThreadId: target.threadId,
    botSlug: target.slug,
    botName: target.name,
    consultThreadId,
    runId: run.id,
    charterRev: target.charterRev,
    pinboardRev: target.pinboardRev,
  };

  const raceResult = yield* Effect.raceFirst(
    threads
      .waitForThread({
        projectId: botShell.projectId,
        threadId: consultThreadId,
        runId: run.id,
        timeoutMs,
        ...(params.outputSchema === undefined ? {} : { untilOutput: true }),
      })
      .pipe(
        Effect.map((waited) => ({ _tag: "waited" as const, waited })),
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: `Failed waiting for consultation with @${target.slug}: ${error.message}`,
            }),
        ),
      ),
    waitForPendingRequest.pipe(Effect.map(() => ({ _tag: "pending_request" as const }))),
  ).pipe(Effect.onError(() => hardStopConsultThread));

  if (raceResult._tag === "pending_request" || raceResult.waited.run?.status === "waiting") {
    yield* hardStopConsultThread;
    return {
      ...baseResult,
      status: "blocked",
      reply: "",
      reason:
        "Consultation attempted to request interactive approval or user input, which is disabled in read-only t4_bot_consult.",
    } satisfies T4BotConsultResult;
  }

  const waited = raceResult.waited;
  if (waited.timedOut || waited.run === null) {
    yield* hardStopConsultThread;
    return {
      ...baseResult,
      status: "timed_out",
      reply: "",
      reason: `Consultation exceeded the ${timeoutMs}ms deadline and was stopped.`,
    } satisfies T4BotConsultResult;
  }

  if (waited.run.status === "completed") {
    yield* settleConsultThread;
    const records = yield* threads
      .getThreadRecords(consultThreadId, ["messages", "turnItems", "providerTurns"], {
        messageRoles: ["assistant"],
        messageRunIds: [waited.run.id],
        turnItemRunId: waited.run.id,
        turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
        providerTurnAttemptIds:
          waited.run.activeAttemptId === null ? [] : [waited.run.activeAttemptId],
      })
      .pipe(
        Effect.orElseSucceed(() => ({
          messages: [],
          turnItems: [],
          providerTurns: [],
        })),
      );
    const reply = subagentResultForRun(records, waited.run).text;
    return {
      ...baseResult,
      runId: waited.run.id,
      status: "completed",
      reply,
      ...(waited.run.output === undefined ? {} : { output: waited.run.output.value }),
    } satisfies T4BotConsultResult;
  }

  yield* settleConsultThread;
  const errorRecords = yield* threads
    .getThreadRecords(consultThreadId, ["turnItems"], {
      turnItemRunId: waited.run.id,
      turnItemTypes: ["error"],
    })
    .pipe(Effect.orElseSucceed(() => ({ turnItems: [] })));
  let errorMessage: string | undefined;
  for (let i = errorRecords.turnItems.length - 1; i >= 0; i--) {
    const item = errorRecords.turnItems[i];
    if (item !== undefined && item.type === "error") {
      errorMessage = item.failure.message;
      break;
    }
  }
  return {
    ...baseResult,
    runId: waited.run.id,
    status: "failed",
    reply: "",
    reason: errorMessage ? `${waited.run.status}: ${errorMessage}` : waited.run.status,
  } satisfies T4BotConsultResult;
});
