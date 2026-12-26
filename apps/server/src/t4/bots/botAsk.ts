import {
  CommandId,
  EnvironmentId,
  MessageId,
  type ProjectId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  T4_BOT_TASK_THREAD_TAG,
  type T4BotAskDelivery,
  type T4BotAskInput,
  type T4BotAskResult,
  type T4BotDirectoryEntry,
  type T4BotError,
  type T4BotListInput,
  type T4BotListResult,
} from "@t3tools/contracts/t4/bot";
import { T4ThreadTaskError } from "@t3tools/contracts/t4/threadTask";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { resolveBotTarget } from "@t3tools/shared/t4/botMentions";
import type * as Tool from "effect/ai/Tool";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Option from "effect/Option";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import type * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { callerLinkOrigin } from "../../mcp/linkOrigin.ts";
import { assertLiveCaller, assertTargetWithinLimits, readCaller } from "../../mcp/threadAccess.ts";
import * as ThreadLaunch from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as RemoteDelegation from "../../peer/RemoteDelegation.ts";
import * as RealmGate from "../realm/RealmGate.ts";
import * as ThreadTaskService from "../threadTasks/ThreadTaskService.ts";
import { MAX_CHAIN_DEPTH } from "../threadTasks/ThreadTaskStore.ts";
import * as BotService from "./BotService.ts";
import {
  readOnlyConsultDenied,
  UntrustedIngressGuard,
  untrustedIngressDenied,
} from "./UntrustedIngressGuard.ts";

const RUNTIME_MODE_RANK: Record<RuntimeMode, number> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

const minRuntimeMode = (left: RuntimeMode, right: RuntimeMode): RuntimeMode =>
  RUNTIME_MODE_RANK[left] <= RUNTIME_MODE_RANK[right] ? left : right;

const botFailure = (error: T4BotError) =>
  new OrchestratorMcpFailure({
    code: error.code,
    message: error.message,
  });

const taskFailure = (error: T4ThreadTaskError) =>
  new OrchestratorMcpFailure({
    code: error.code,
    message: error.message,
  });

const taskTitlePreview = (task: string): string => {
  const singleLine = task.replace(/\s+/g, " ").trim();
  return singleLine.length > 48 ? `${singleLine.slice(0, 47)}...` : singleLine || "Task";
};

const buildTaskPrompt = (input: {
  readonly callerTitle: string | null;
  readonly callerEnvironmentId: string;
  readonly deliveryMode: T4BotAskDelivery;
  readonly task: string;
  readonly context?: string | undefined;
}): string => {
  const attrs = [
    input.callerTitle ? `caller=${JSON.stringify(input.callerTitle)}` : undefined,
    `environment=${JSON.stringify(input.callerEnvironmentId)}`,
    `delivery=${JSON.stringify(input.deliveryMode)}`,
  ].filter((part): part is string => part !== undefined);
  const contextBlock = input.context ? `\n<context>\n${input.context}\n</context>` : "";
  return `<t4_bot_task_request ${attrs.join(" ")}>\n${input.task}${contextBlock}\n</t4_bot_task_request>`;
};

const deriveRemoteTaskIds = Effect.fn("botAsk.deriveRemoteTaskIds")(function* (input: {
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
        commandId: CommandId.make(`cmd:t4-bot-ask:${short}`),
        targetThreadId: ThreadId.make(`thread:t4-bot-task:${short}`),
        messageId: MessageId.make(`message:t4-bot-ask:${short}`),
      };
    }
  }
  const nonce = yield* randomUuidV4;
  return {
    commandId: CommandId.make(`cmd:t4-bot-ask:${nonce}`),
    targetThreadId: ThreadId.make(`thread:t4-bot-task:${nonce}`),
    messageId: MessageId.make(`message:t4-bot-ask:${nonce}`),
  };
});

export interface BotAskTools<
  TList extends Tool.Any & {
    readonly parametersSchema: { readonly Type: T4BotListInput };
    readonly successSchema: { readonly Type: T4BotListResult };
  },
  TAsk extends Tool.Any & {
    readonly parametersSchema: { readonly Type: T4BotAskInput };
    readonly successSchema: { readonly Type: T4BotAskResult };
  },
> {
  readonly listTool: TList;
  readonly askTool: TAsk;
}

export const attachRemoteBotAskDelegation = Effect.fn("botAsk.attachRemoteDelegation")(function* (
  params: Omit<T4BotAskInput, "environmentId">,
  environmentId: EnvironmentId,
  result: T4BotAskResult,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread === undefined) return result;
  const remoteDelegation = yield* Effect.serviceOption(RemoteDelegation.RemoteDelegation);
  if (Option.isNone(remoteDelegation)) return result;
  const tracked = yield* remoteDelegation.value.trackExternalTask(
    { ...scope, thread: scope.thread },
    {
      environmentId,
      environmentLabel: result.environmentLabel,
      remoteThreadId: result.targetThreadId,
      remoteRunId: result.targetRunId,
      title: `Task @${result.botSlug}: ${taskTitlePreview(params.task)}`,
      task: params.task,
      queued: result.runDelivery === "queued",
      ...(result.deliveryMode === "bot_thread" ? { sharedThread: true } : {}),
      ...(params.outputSchema === undefined ? {} : { expectsOutput: true }),
      ...(params.clientRequestId === undefined ? {} : { clientRequestId: params.clientRequestId }),
    },
  );
  if (tracked === undefined) return result;
  return {
    ...result,
    taskId: tracked.taskId,
    next: "End your turn. This thread wakes automatically when the remote specialist finishes. Do not poll t3_thread_wait or task_status.",
  };
});

export const executeBotAsk = Effect.fn("botAsk.execute")(function* <
  TList extends Tool.Any & {
    readonly parametersSchema: { readonly Type: T4BotListInput };
    readonly successSchema: { readonly Type: T4BotListResult };
  },
  TAsk extends Tool.Any & {
    readonly parametersSchema: { readonly Type: T4BotAskInput };
    readonly successSchema: { readonly Type: T4BotAskResult };
  },
>(
  params: Omit<T4BotAskInput, "environmentId">,
  startedModes: McpToolAccess.StartedModes,
  tools: BotAskTools<TList, TAsk>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const service = yield* BotService.BotService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const guard = yield* Effect.serviceOption(UntrustedIngressGuard);

  if (params.chainDepth !== undefined && params.chainDepth > MAX_CHAIN_DEPTH) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "This handoff exceeds the chain depth limit.",
    });
  }

  let callerShell: {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly title: string;
    readonly activeRunId: RunId | null;
  } | null = null;
  let callerRootThreadId: ThreadId | null = null;
  let callerLimits: {
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: McpToolAccess.StartedModes["interactionMode"];
  } = {
    runtimeMode: startedModes.runtimeMode,
    interactionMode: startedModes.interactionMode,
  };
  let linkOrigin: ReturnType<typeof callerLinkOrigin> = startedModes.linkOrigin;

  if (scope.thread !== undefined) {
    const ctx = yield* readCaller();
    if (!ctx.caller) {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "t4_bot_ask requires a live calling thread or authenticated linked environment.",
      });
    }
    yield* assertLiveCaller(ctx);
    callerLimits = ctx.limits;
    linkOrigin = callerLinkOrigin(ctx);
    if (Option.isSome(guard)) {
      if (yield* guard.value.isReadOnlyConsultCaller({ threadId: ctx.caller.id })) {
        return yield* readOnlyConsultDenied("t4_bot_ask");
      }
      if (
        yield* guard.value.isUntrustedCaller({
          threadId: ctx.caller.id,
          activeRunId: ctx.caller.activeRunId ?? null,
        })
      ) {
        return yield* untrustedIngressDenied("t4_bot_ask");
      }
    }
    callerShell = ctx.caller;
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
        message: "Read-only linked environments cannot delegate tasks to Specialist Bots.",
      });
    }
    callerLimits = McpInvocationContext.clientModeCeiling(scope.client);
    linkOrigin = {
      sessionId: scope.client.sessionId,
      label: scope.client.label,
    };
  } else {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "t4_bot_ask requires a live calling thread or authenticated linked environment.",
    });
  }

  const inboundLinked = scope.client?.linked === true;
  const inboundNonDirectRelay = inboundLinked && scope.client?.directTransport === false;
  const deliveryMode: T4BotAskDelivery = params.delivery ?? "isolated_task";
  const localMatch = yield* service
    .resolveConsultTarget({
      target: params.target,
      callerRootThreadId,
      callerProjectId: callerShell?.projectId ?? null,
      inboundLinked,
      inboundNonDirectRelay,
    })
    .pipe(Effect.mapError(botFailure));

  if (Option.isNone(localMatch)) {
    if (params.threadTaskId !== undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          "threadTaskId only follows up a local specialist task. Omit threadTaskId to start a new remote delegation or use t3_thread_send on the remote thread.",
      });
    }
    const realmGate = yield* Effect.serviceOption(RealmGate.RealmGate);
    const callerIsCompany =
      callerShell !== null && Option.isSome(realmGate)
        ? (yield* realmGate.value.projectRealm(callerShell.projectId)) === "company"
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
    const nextRemoteDepth = (params.chainDepth ?? 0) + 1;
    if (nextRemoteDepth > MAX_CHAIN_DEPTH) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "This handoff exceeds the chain depth limit.",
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
    const remoteResolution = resolveBotTarget(remoteLists.flat(), params.target);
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
    const targetEnvironmentId = remoteResolution.candidate.environmentId;
    const remoteResult = yield* forwarding.value.call(scope, tools.askTool, targetEnvironmentId, {
      ...params,
      environmentId: targetEnvironmentId,
      target: remoteResolution.candidate.threadId,
      chainDepth: nextRemoteDepth,
    } as Tool.Parameters<TAsk>);
    return yield* attachRemoteBotAskDelegation(
      params,
      targetEnvironmentId,
      remoteResult as T4BotAskResult,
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

  if (deliveryMode === "bot_thread") {
    if (inboundLinked && scope.client?.access !== "full-access") {
      return yield* new OrchestratorMcpFailure({
        code: "capability_denied",
        message:
          'Writing directly into an existing 1v1 Specialist Bot thread from another machine requires a full-access link. Omit delivery (default "isolated_task") or relink with full-access.',
      });
    }
    yield* assertTargetWithinLimits(callerLimits, botShell, scope.client);
  }

  const launches = yield* Effect.serviceOption(ThreadLaunch.ThreadLaunchService);
  if (deliveryMode === "isolated_task" && Option.isNone(launches)) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: "ThreadLaunchService is unavailable for isolated Bot tasks.",
    });
  }

  const effectiveRuntimeMode = minRuntimeMode(
    startedModes.runtimeMode,
    target.autonomyLevel === "observe" ? "approval-required" : botShell.runtimeMode,
  );
  const taskTitle = `Task @${target.slug}: ${taskTitlePreview(params.task)}`;
  const promptText = buildTaskPrompt({
    callerTitle: callerShell?.title ?? scope.client?.senderThread?.title ?? null,
    callerEnvironmentId: scope.client?.senderThread?.environmentId ?? scope.environmentId,
    deliveryMode,
    task: params.task,
    context: params.context,
  });

  const launchIsolated = (ids: {
    readonly commandId: CommandId;
    readonly targetThreadId: ThreadId;
    readonly messageId: MessageId;
  }) =>
    launches.pipe(
      Option.match({
        onNone: () =>
          Effect.fail(
            new T4ThreadTaskError({
              code: "orchestration_error",
              message: "ThreadLaunchService is unavailable for isolated Bot tasks.",
            }),
          ),
        onSome: (launchService) =>
          launchService
            .launch({
              commandId: ids.commandId,
              threadId: ids.targetThreadId,
              projectId: botShell.projectId,
              title: taskTitle,
              titleRenamed: true,
              modelSelection: botShell.modelSelection,
              runtimeMode: effectiveRuntimeMode,
              interactionMode: startedModes.interactionMode,
              ...(botShell.toolOverrides === undefined
                ? {}
                : { toolOverrides: botShell.toolOverrides }),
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
              tags: [T4_BOT_TASK_THREAD_TAG],
              createdBy: "agent",
              creationSource: "mcp",
              ...(linkOrigin === undefined ? {} : { linkOrigin }),
              initialMessage: {
                messageId: ids.messageId,
                text: promptText,
                attachments: [],
                ...(callerShell !== null ? { senderThreadId: callerShell.id } : {}),
                ...(scope.client?.senderThread === undefined
                  ? {}
                  : { linkedSender: scope.client.senderThread }),
                ...(params.outputSchema === undefined ? {} : { outputSchema: params.outputSchema }),
              },
            })
            .pipe(
              Effect.map((launched) => {
                const run =
                  launched.projection.runs.find(
                    (candidate) => candidate.userMessageId === ids.messageId,
                  ) ?? launched.projection.runs.at(-1);
                return { run, launched };
              }),
              Effect.flatMap(({ run }) =>
                run === undefined
                  ? Effect.fail(
                      new T4ThreadTaskError({
                        code: "orchestration_error",
                        message: `Specialist task thread '${ids.targetThreadId}' started without a run.`,
                      }),
                    )
                  : Effect.succeed({
                      runId: run.id,
                      status: run.status,
                      delivery: (run.status === "queued" ? "queued" : "started") as
                        | "started"
                        | "queued",
                      title: taskTitle,
                    }),
              ),
              Effect.mapError(
                (error) =>
                  new T4ThreadTaskError({
                    code: "orchestration_error",
                    message: `Failed to start specialist task with @${target.slug}: ${error.message}`,
                  }),
              ),
            ),
      }),
    );

  // Local thread callers persist and watch through ThreadTaskService; inbound peer calls execute directly
  // so the calling machine's RemoteDelegation tracks completion over the link.
  if (callerShell !== null && !inboundLinked) {
    const fullCallerShell = yield* threads
      .getThreadShell(callerShell.id)
      .pipe(Effect.orElseSucceed(() => null));
    const taskService = yield* Effect.serviceOption(ThreadTaskService.ThreadTaskService);
    if (fullCallerShell !== null && Option.isSome(taskService)) {
      const dispatched = yield* taskService.value
        .dispatchBotTask(fullCallerShell, {
          botThreadId: botShell.id,
          targetProjectId: botShell.projectId,
          message: promptText,
          ...(params.threadTaskId === undefined ? {} : { threadTaskId: params.threadTaskId }),
          ...(params.outputSchema === undefined ? {} : { outputSchema: params.outputSchema }),
          ...(params.notifyOnBlocked === undefined
            ? {}
            : { notifyOnBlocked: params.notifyOnBlocked }),
          ...(params.resumeHint === undefined ? {} : { resumeHint: params.resumeHint }),
          ...(params.clientRequestId === undefined
            ? {}
            : { clientRequestId: params.clientRequestId }),
          ...(params.chainDepth === undefined ? {} : { chainDepthFloor: params.chainDepth }),
          linkFor: (targetThreadId, title) =>
            McpInvocationContext.threadLinkFor(scope, targetThreadId, title),
          mode:
            deliveryMode === "isolated_task"
              ? { type: "isolated_launch", launch: launchIsolated }
              : {
                  type: "existing_thread",
                  targetThreadId: botShell.id,
                  targetTitle: botShell.title,
                },
        })
        .pipe(Effect.mapError(taskFailure));
      return {
        environmentId: target.environmentId,
        environmentLabel: target.environmentLabel,
        botThreadId: target.threadId,
        botSlug: target.slug,
        botName: target.name,
        deliveryMode,
        targetThreadId: dispatched.targetThreadId,
        link: dispatched.link,
        targetMessageId: dispatched.targetMessageId,
        targetRunId: dispatched.targetRunId,
        status: dispatched.status,
        runDelivery: dispatched.delivery,
        threadTaskId: dispatched.threadTaskId,
        round: dispatched.round,
        chainDepth: dispatched.chainDepth,
        maxChainDepth: dispatched.maxChainDepth,
        next: dispatched.next,
      } satisfies T4BotAskResult;
    }
  }

  const ids = yield* deriveRemoteTaskIds({
    namespace: scope.requestNamespace,
    botThreadId: target.threadId,
    clientRequestId: params.clientRequestId,
  });

  if (deliveryMode === "isolated_task") {
    const launched = yield* launchIsolated(ids).pipe(Effect.mapError(taskFailure));
    return {
      environmentId: target.environmentId,
      environmentLabel: target.environmentLabel,
      botThreadId: target.threadId,
      botSlug: target.slug,
      botName: target.name,
      deliveryMode,
      targetThreadId: ids.targetThreadId,
      link: McpInvocationContext.threadLinkFor(scope, ids.targetThreadId, taskTitle),
      targetMessageId: ids.messageId,
      targetRunId: launched.runId,
      status: launched.status,
      runDelivery: launched.delivery,
      next: "End your turn. This thread wakes automatically when the specialist finishes. Do not poll t3_thread_wait.",
    } satisfies T4BotAskResult;
  }

  const sent = yield* threads
    .sendToThread({
      projectId: botShell.projectId,
      threadId: botShell.id,
      messageId: ids.messageId,
      commandId: ids.commandId,
      ...(callerShell !== null ? { senderThreadId: callerShell.id } : {}),
      ...(scope.client?.senderThread === undefined
        ? {}
        : { linkedSender: scope.client.senderThread }),
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
      text: promptText,
      attachments: [],
      ...(params.outputSchema === undefined ? {} : { outputSchema: params.outputSchema }),
    })
    .pipe(
      Effect.mapError(
        (error) =>
          new OrchestratorMcpFailure({
            code: "thread_not_sendable",
            message: error.message,
          }),
      ),
    );
  return {
    environmentId: target.environmentId,
    environmentLabel: target.environmentLabel,
    botThreadId: target.threadId,
    botSlug: target.slug,
    botName: target.name,
    deliveryMode,
    targetThreadId: botShell.id,
    link: McpInvocationContext.threadLinkFor(scope, botShell.id, botShell.title),
    targetMessageId: ids.messageId,
    targetRunId: sent.run.id,
    status: sent.run.status,
    runDelivery: sent.delivery === "queued" ? "queued" : "started",
    next: "End your turn. This thread wakes automatically when the specialist finishes. Do not poll t3_thread_wait.",
  } satisfies T4BotAskResult;
});
