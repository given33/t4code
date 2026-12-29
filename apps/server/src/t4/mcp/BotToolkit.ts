import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  T4BotAskInput,
  T4BotAskResult,
  T4BotConsultInput,
  T4BotConsultResult,
  type T4BotDirectoryEntry,
  type T4BotError,
  T4BotListInput,
  T4BotListResult,
  T4BotNoUpdateInput,
  T4BotNoUpdateResult,
  T4BotPinUpdateInput,
  T4BotPinUpdateResult,
  T4BotSentinelStatusInput,
  T4BotSentinelStatusResult,
  T4BotSetAlarmInput,
  T4BotSetAlarmResult,
  T4BotSubmitInboxInput,
  T4BotSubmitInboxResult,
} from "@t3tools/contracts/t4/bot";
import * as McpSchema from "effect/ai/McpSchema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { callerLinkOrigin } from "../../mcp/linkOrigin.ts";
import { assertLiveCaller, readCaller } from "../../mcp/threadAccess.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as BotService from "../bots/BotService.ts";
import { attachRemoteBotAskDelegation, executeBotAsk } from "../bots/botAsk.ts";
import { executeBotConsultation } from "../bots/botConsultation.ts";
import { UntrustedIngressGuard } from "../bots/UntrustedIngressGuard.ts";
import * as RealmGate from "../realm/RealmGate.ts";
import * as ThreadTaskService from "../threadTasks/ThreadTaskService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    BotService.BotService,
  ],
};

export const BotToolkit = Toolkit.make(
  Tool.make("t4_bot_list", {
    ...shared,
    description:
      "List on-duty T4 Specialist Bots (@slug, role, governed scope, and host environment) on this machine and linked environments.",
    parameters: T4BotListInput,
    success: T4BotListResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("t4_bot_consult", {
    ...shared,
    description:
      "Ask an on-duty T4 Specialist Bot for a strictly read-only, single-turn consultation using its Charter and PinBoard snapshot without cluttering its main chat. Stops hard at timeoutMs (max 45s) or if interactive approval is requested.",
    parameters: T4BotConsultInput,
    success: T4BotConsultResult,
  }).annotate(Tool.Readonly, true),
  Tool.make("t4_bot_ask", {
    ...shared,
    dependencies: [...shared.dependencies, SecureRandom.SecureRandom],
    description:
      "Delegate stateful work to an on-duty T4 Specialist Bot locally or across linked environments. Defaults to delivery='isolated_task' under the specialist so its 1v1 chat stays clean; completion wakes this thread automatically.",
    parameters: T4BotAskInput,
    success: T4BotAskResult,
  }),
  Tool.make("t4_bot_pin_update", {
    ...shared,
    description:
      "Overwrite this Bot's persistent PinBoard working memory (`<=3KB`) with optimistic `expectedRevision` CAS.",
    parameters: T4BotPinUpdateInput,
    success: T4BotPinUpdateResult,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t4_bot_set_alarm", {
    ...shared,
    description:
      "Schedule or cancel one time-based reminder for this Bot. Reusing alarmKey replaces it. Tasks already signal completion. Do not set polling or progress broadcast loops.",
    parameters: T4BotSetAlarmInput,
    success: T4BotSetAlarmResult,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t4_bot_submit_inbox", {
    ...shared,
    description:
      "Submit a requested digest, a needed question, a snapshot-bound decision (2-4 options with a recommendation), or a critical alert. Keep routine task progress out of the inbox.",
    parameters: T4BotSubmitInboxInput,
    success: T4BotSubmitInboxResult,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t4_bot_sentinel_status", {
    ...shared,
    description:
      "Inspect this Bot's sentinels, alarms, and hourly wake budget, or update a sentinel's `cursorValue` / `activeIncidentKey`.",
    parameters: T4BotSentinelStatusInput,
    success: T4BotSentinelStatusResult,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t4_bot_no_update", {
    ...shared,
    description:
      "Record a quiet check for this Bot on a sentinel, alarm or successful delegated/peer task return with no user-relevant change. Use for duplicate or intermediate receipts while other tasks report automatically. Never on a direct request, decision, failure, risk, new dispatch or final deliverable. End your turn immediately with no user-facing text after this call succeeds.",
    parameters: T4BotNoUpdateInput,
    success: T4BotNoUpdateResult,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);

const localBotCaller = Effect.fn("BotToolkit.localBotCaller")(function* () {
  const ctx = yield* readCaller();
  if (!ctx.caller || callerLinkOrigin(ctx) || !ThreadTaskService.localPeer(ctx.caller)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message:
        "Proactive Bot tools require a local top-level Bot thread (not a delegated subagent or linked caller).",
    });
  }
  yield* assertLiveCaller(ctx);
  return {
    caller: ctx.caller,
    service: yield* BotService.BotService,
  };
});

const localBotOrTaskCaller = Effect.fn("BotToolkit.localBotOrTaskCaller")(function* (options: {
  readonly allowLinkedTask: boolean;
}) {
  const ctx = yield* readCaller();
  const isTask = ctx.caller !== undefined && ThreadTaskService.isBotTaskThread(ctx.caller);
  const allowed =
    ctx.caller !== undefined &&
    (isTask
      ? options.allowLinkedTask || !callerLinkOrigin(ctx)
      : !callerLinkOrigin(ctx) && ThreadTaskService.localPeer(ctx.caller));
  if (!allowed || !ctx.caller) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: isTask
        ? "This Bot tool cannot be called from a remotely linked specialist task thread."
        : "Proactive Bot tools require a local top-level Bot thread or its isolated specialist task thread.",
    });
  }
  yield* assertLiveCaller(ctx);
  return {
    caller: ctx.caller,
    service: yield* BotService.BotService,
  };
});

const failure = (error: T4BotError) =>
  new OrchestratorMcpFailure({
    code: error.code,
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(BotToolkit, {
  t4_bot_list: McpToolAccess.reads(
    Effect.fn("BotToolkit.list")(function* (params) {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* BotService.BotService;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const caller =
        scope.thread !== undefined
          ? yield* threads
              .getThreadShell(scope.thread.threadId)
              .pipe(Effect.orElseSucceed(() => null))
          : null;
      const guard = yield* Effect.serviceOption(UntrustedIngressGuard);
      const callerUntrusted =
        caller !== null && Option.isSome(guard)
          ? yield* guard.value.isUntrustedCaller({
              threadId: caller.id,
              activeRunId: caller.activeRunId ?? null,
            })
          : false;
      const localBots = yield* service
        .listDirectory({
          query: params.query,
          includePaused: params.includePaused,
          callerProjectId: caller?.projectId ?? null,
          inboundLinked: scope.client?.linked === true,
          inboundNonDirectRelay:
            scope.client?.linked === true && scope.client.directTransport === false,
        })
        .pipe(Effect.mapError(failure));

      if (
        params.localOnly === true ||
        scope.client?.linked === true ||
        scope.linkedEnvironments === false ||
        callerUntrusted
      ) {
        return { bots: localBots };
      }

      const realmGate = yield* Effect.serviceOption(RealmGate.RealmGate);
      if (caller !== null && Option.isSome(realmGate)) {
        if ((yield* realmGate.value.projectRealm(caller.projectId)) === "company") {
          return { bots: localBots };
        }
      }

      const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
      if (Option.isNone(forwarding)) {
        return { bots: localBots };
      }

      const linksResult = yield* forwarding.value
        .links(scope)
        .pipe(Effect.orElseSucceed(() => null));
      const reachableLinks = linksResult?.links.filter((link) => link.status === "reachable") ?? [];
      if (reachableLinks.length === 0) {
        return { bots: localBots };
      }

      const remoteLists = yield* Effect.forEach(
        reachableLinks,
        (link) =>
          forwarding.value
            .call(scope, BotToolkit.tools.t4_bot_list, link.environmentId, {
              environmentId: link.environmentId,
              ...(params.query !== undefined ? { query: params.query } : {}),
              ...(params.includePaused !== undefined
                ? { includePaused: params.includePaused }
                : {}),
              localOnly: true,
            })
            .pipe(
              Effect.timeoutOption("3 seconds"),
              Effect.map(
                Option.match({
                  onNone: (): ReadonlyArray<T4BotDirectoryEntry> => [],
                  onSome: (res) => res.bots,
                }),
              ),
              Effect.orElseSucceed((): ReadonlyArray<T4BotDirectoryEntry> => []),
            ),
        { concurrency: 4 },
      );

      return { bots: [...localBots, ...remoteLists.flat()] };
    }),
  ),
  t4_bot_consult: McpToolAccess.reads(
    Effect.fn("BotToolkit.consult")(function* (params) {
      return yield* executeBotConsultation(params, {
        listTool: BotToolkit.tools.t4_bot_list,
        consultTool: BotToolkit.tools.t4_bot_consult,
      });
    }),
  ),
  t4_bot_ask: McpToolAccess.afterForwarding(
    McpToolAccess.startsThreads(
      () => ({}),
      Effect.fn("BotToolkit.ask")(function* (params, modes) {
        return yield* executeBotAsk(params, modes, {
          listTool: BotToolkit.tools.t4_bot_list,
          askTool: BotToolkit.tools.t4_bot_ask,
        });
      }),
      "stamped",
    ),
    (params, environmentId, result) => attachRemoteBotAskDelegation(params, environmentId, result),
  ),
  t4_bot_pin_update: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.pinUpdate")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotOrTaskCaller({ allowLinkedTask: false });
      return yield* service
        .updatePinboardAsBot(caller.id, activeRunId, params)
        .pipe(Effect.mapError(failure));
    }),
  ),
  t4_bot_set_alarm: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.setAlarm")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotCaller();
      return yield* service
        .setAlarmAsBot(caller.id, activeRunId, params)
        .pipe(Effect.mapError(failure));
    }),
    { allowUntrustedCaller: true },
  ),
  t4_bot_submit_inbox: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.submitInbox")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotOrTaskCaller({ allowLinkedTask: true });
      return yield* service
        .submitInboxAsBot(caller.id, activeRunId, params)
        .pipe(Effect.mapError(failure));
    }),
    { allowUntrustedCaller: true },
  ),
  t4_bot_sentinel_status: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.sentinelStatus")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotCaller();
      return yield* service
        .sentinelStatusAsBot(caller.id, activeRunId, params)
        .pipe(Effect.mapError(failure));
    }),
    { allowUntrustedCaller: true },
  ),
  t4_bot_no_update: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.noUpdate")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotCaller();
      return yield* service
        .recordNoUpdateAsBot(caller.id, activeRunId, params)
        .pipe(Effect.mapError(failure));
    }),
    { allowUntrustedCaller: true },
  ),
});
