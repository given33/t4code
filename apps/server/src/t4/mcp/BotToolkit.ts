import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type T4BotError, T4BotNoUpdateInput, T4BotNoUpdateResult, T4BotPinUpdateInput, T4BotPinUpdateResult, T4BotSentinelStatusInput, T4BotSentinelStatusResult, T4BotSetAlarmInput, T4BotSetAlarmResult, T4BotSubmitInboxInput, T4BotSubmitInboxResult } from "@t3tools/contracts/t4/bot";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../../mcp/McpToolAccess.ts";
import { callerLinkOrigin } from "../../mcp/linkOrigin.ts";
import { assertLiveCaller, readCaller } from "../../mcp/threadAccess.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as BotService from "../bots/BotService.ts";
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
      "Schedule or cancel a zero-token one-shot follow-up alarm for this Bot. Reusing `alarmKey` overwrites in place.",
    parameters: T4BotSetAlarmInput,
    success: T4BotSetAlarmResult,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t4_bot_submit_inbox", {
    ...shared,
    description:
      "Submit a Bot digest, question, snapshot-bound decision card (2-4 options), or critical alert with delivery-receipt tracking.",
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
      "Conclude a sentinel or alarm wake silently when inspection finds only benign noise (e.g. promotional emails or routine fluctuations) that needs no user notification. Folds the check into a silent footprint and suppresses unread badges.",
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

const failure = (error: T4BotError) =>
  new OrchestratorMcpFailure({
    code: error.code,
    message: error.message,
  });

export const layer = McpToolAccess.toLayer(BotToolkit, {
  t4_bot_pin_update: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.pinUpdate")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotCaller();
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
  ),
  t4_bot_submit_inbox: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.submitInbox")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotCaller();
      return yield* service
        .submitInboxAsBot(caller.id, activeRunId, params)
        .pipe(Effect.mapError(failure));
    }),
  ),
  t4_bot_sentinel_status: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.sentinelStatus")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotCaller();
      return yield* service
        .sentinelStatusAsBot(caller.id, activeRunId, params)
        .pipe(Effect.mapError(failure));
    }),
  ),
  t4_bot_no_update: McpToolAccess.actsAsCaller(
    Effect.fn("BotToolkit.noUpdate")(function* (params, activeRunId) {
      const { caller, service } = yield* localBotCaller();
      return yield* service
        .recordNoUpdateAsBot(caller.id, activeRunId, params)
        .pipe(Effect.mapError(failure));
    }),
  ),
});
