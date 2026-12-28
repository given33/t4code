import { AuthSourceControlWriteScope } from "@t3tools/contracts/auth";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as RpcGroup from "effect/rpc/RpcGroup";

import type * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as TailnetSignIn from "../../auth/TailnetSignIn.ts";
import * as TailnetPeers from "../../environment/TailnetPeers.ts";
import * as GitWorkflowService from "../../git/GitWorkflowService.ts";
import * as ThreadInspector from "../../mcpApps/ThreadInspector.ts";
import * as SecretRequests from "../../secrets/SecretRequests.ts";
import * as UsageLimitSources from "../../usage/UsageLimitSources.ts";
import * as ActiveWaitService from "../activeWaits/ActiveWaitService.ts";
import * as BotService from "../bots/BotService.ts";
import * as SyncedDraftService from "../drafts/SyncedDraftService.ts";
import * as ExternalWatchService from "../externalWatches/ExternalWatchService.ts";
import * as ThreadLifecycleService from "../lifecycle/ThreadLifecycleService.ts";
import * as T4PluginService from "../plugins/T4PluginService.ts";
import * as ThreadTaskService from "../threadTasks/ThreadTaskService.ts";
import * as ProjectTodoService from "../todo/ProjectTodoService.ts";
import type { ServerWsRpc } from "../../ws.ts";

type T4WsMethod =
  | typeof WS_METHODS.projectTodosList
  | typeof WS_METHODS.projectTodosGet
  | typeof WS_METHODS.projectTodosDailyReview
  | typeof WS_METHODS.projectTodosCreate
  | typeof WS_METHODS.projectTodosUpdate
  | typeof WS_METHODS.projectTodosDelete
  | typeof WS_METHODS.syncedDraftsSubscribe
  | typeof WS_METHODS.syncedDraftsUpsert
  | typeof WS_METHODS.syncedDraftsClear
  | typeof WS_METHODS.activeWaitsSubscribe
  | typeof WS_METHODS.activeWaitsUnwatch
  | typeof WS_METHODS.t4LifecycleInspectKill
  | typeof WS_METHODS.t4LifecycleSafeKill
  | typeof WS_METHODS.usageLimitsHistory
  | typeof WS_METHODS.magpieDetect
  | typeof WS_METHODS.pluginsSubscribe
  | typeof WS_METHODS.pluginsResolveLinks
  | typeof WS_METHODS.pluginsCommand
  | typeof WS_METHODS.botsSubscribe
  | typeof WS_METHODS.botsSubscribeReceivedTasks
  | typeof WS_METHODS.botsUpsert
  | typeof WS_METHODS.botsDemote
  | typeof WS_METHODS.botsUndoPinboard
  | typeof WS_METHODS.botsSchedule
  | typeof WS_METHODS.botsTestCheck
  | typeof WS_METHODS.botsUpsertSentinel
  | typeof WS_METHODS.botsRemoveSentinel
  | typeof WS_METHODS.botsRespondInbox
  | typeof WS_METHODS.botsAckInboxDelivery
  | typeof WS_METHODS.providerThreadInspect
  | typeof WS_METHODS.providerMcpReconnect
  | typeof WS_METHODS.providerMcpToggle
  | typeof WS_METHODS.tailnetDevicesList
  | typeof WS_METHODS.tailnetDevicesBlock
  | typeof WS_METHODS.tailnetDevicesUnblock
  | typeof WS_METHODS.tailnetPeersList
  | typeof WS_METHODS.secretsListRemembered
  | typeof WS_METHODS.secretsForgetRemembered
  | typeof WS_METHODS.vcsDeleteLocalBranch;

type T4WsHandlers = Pick<RpcGroup.HandlersFrom<ServerWsRpc>, T4WsMethod>;

/** T4-only WS RPC handlers, spread into the upstream handler map in `ws.ts`. */
export const makeHandlers = Effect.fn("T4WsRpc.makeHandlers")(function* (
  currentSession: EnvironmentAuth.AuthenticatedSession,
) {
  const projectTodos = yield* ProjectTodoService.ProjectTodoService;
  const syncedDrafts = yield* SyncedDraftService.SyncedDraftService;
  const activeWaits = yield* ActiveWaitService.ActiveWaitService;
  const threadLifecycle = yield* ThreadLifecycleService.ThreadLifecycleService;
  const t4Plugins = yield* T4PluginService.T4PluginService;
  const bots = yield* BotService.BotService;
  const usageLimitSources = yield* UsageLimitSources.UsageLimitSources;
  const threadInspector = yield* ThreadInspector.ThreadInspector;
  const tailnetSignIn = yield* TailnetSignIn.TailnetSignIn;
  const tailnetPeers = yield* TailnetPeers.TailnetPeers;
  const secretRequests = yield* SecretRequests.SecretRequests;
  const gitWorkflow = yield* GitWorkflowService.GitWorkflowService;

  const handlers = {
    [WS_METHODS.projectTodosList]: (input) => projectTodos.list(input),
    [WS_METHODS.projectTodosGet]: (input) => projectTodos.get(input),
    [WS_METHODS.projectTodosDailyReview]: (input) => projectTodos.dailyReview(input),
    [WS_METHODS.projectTodosCreate]: (input) => projectTodos.create(input),
    [WS_METHODS.projectTodosUpdate]: (input) => projectTodos.update(input),
    [WS_METHODS.projectTodosDelete]: (input) => projectTodos.remove(input),
    [WS_METHODS.syncedDraftsSubscribe]: () => syncedDrafts.subscribe(),
    [WS_METHODS.syncedDraftsUpsert]: (input) => syncedDrafts.upsert(input),
    [WS_METHODS.syncedDraftsClear]: (input) => syncedDrafts.clear(input),
    [WS_METHODS.activeWaitsSubscribe]: () => activeWaits.subscribe(),
    [WS_METHODS.activeWaitsUnwatch]: (input) => activeWaits.unwatch(input),
    [WS_METHODS.t4LifecycleInspectKill]: (input) => threadLifecycle.inspectKill(input.threadId),
    [WS_METHODS.t4LifecycleSafeKill]: (input) =>
      threadLifecycle.safeKill(input, {
        canWriteSourceControl: currentSession.scopes.includes(AuthSourceControlWriteScope),
      }),
    [WS_METHODS.usageLimitsHistory]: (input) => usageLimitSources.readHistory(input.days),
    [WS_METHODS.magpieDetect]: () => usageLimitSources.detectLocalMagpie,
    [WS_METHODS.pluginsSubscribe]: () => t4Plugins.subscribe(),
    [WS_METHODS.pluginsResolveLinks]: (input) => t4Plugins.resolveLinks(input),
    [WS_METHODS.pluginsCommand]: (input) => t4Plugins.runCommand(input),
    [WS_METHODS.botsSubscribe]: () => bots.subscribe(),
    [WS_METHODS.botsSubscribeReceivedTasks]: ({ threadId }) =>
      bots.subscribeReceivedTasks(threadId),
    [WS_METHODS.botsUpsert]: (input) => bots.upsertBot(input),
    [WS_METHODS.botsDemote]: (input) => bots.demoteBot(input),
    [WS_METHODS.botsUndoPinboard]: (input) => bots.undoPinboard(input),
    [WS_METHODS.botsSchedule]: (input) => bots.schedule(input),
    [WS_METHODS.botsTestCheck]: (input) => bots.testCheck(input),
    [WS_METHODS.botsUpsertSentinel]: (input) => bots.upsertSentinel(input),
    [WS_METHODS.botsRemoveSentinel]: (input) => bots.removeSentinel(input),
    [WS_METHODS.botsRespondInbox]: (input) => bots.respondInbox(input),
    [WS_METHODS.botsAckInboxDelivery]: (input) => bots.ackInboxDelivery(input),
    [WS_METHODS.providerThreadInspect]: (input) => threadInspector.inspect(input),
    [WS_METHODS.providerMcpReconnect]: (input) => threadInspector.reconnectMcpServer(input),
    [WS_METHODS.providerMcpToggle]: (input) => threadInspector.toggleMcpServer(input),
    [WS_METHODS.tailnetDevicesList]: (_input) =>
      tailnetSignIn
        .listDevices(currentSession.subject)
        .pipe(Effect.map((devices) => ({ devices }))),
    [WS_METHODS.tailnetDevicesBlock]: ({ stableNodeId }) =>
      tailnetSignIn
        .blockDevice(stableNodeId)
        .pipe(Effect.map((revokedSessionCount) => ({ revokedSessionCount }))),
    [WS_METHODS.tailnetDevicesUnblock]: ({ stableNodeId }) =>
      tailnetSignIn.unblockDevice(stableNodeId).pipe(Effect.map((unblocked) => ({ unblocked }))),
    [WS_METHODS.tailnetPeersList]: (_input) =>
      tailnetPeers.list.pipe(Effect.map((peers) => ({ peers }))),
    [WS_METHODS.secretsListRemembered]: (_input) => secretRequests.listRemembered(),
    [WS_METHODS.secretsForgetRemembered]: (input) => secretRequests.forgetRemembered(input),
    [WS_METHODS.vcsDeleteLocalBranch]: ({ cwd, refName }) =>
      gitWorkflow.deleteLocalBranch({ cwd, refName }),
  } satisfies T4WsHandlers;

  const afterCommandDispatched = (command: OrchestrationV2Command) =>
    command.type === "message.dispatch"
      ? syncedDrafts
          .clearOnMessageDispatch({
            threadId: command.threadId,
            dispatchedText: command.text,
            dispatchedAttachmentIds: command.attachments.map((attachment) => attachment.id),
          })
          .pipe(Effect.ignore)
      : Effect.void;

  return { handlers, afterCommandDispatched };
});

/** Server-lifetime T4 services, re-provided to every WS connection's RPC layer. */
export const captureServices = Effect.gen(function* () {
  return Layer.mergeAll(
    Layer.succeed(ThreadTaskService.ThreadTaskService, yield* ThreadTaskService.ThreadTaskService),
    Layer.succeed(
      ExternalWatchService.ExternalWatchService,
      yield* ExternalWatchService.ExternalWatchService,
    ),
    Layer.succeed(
      ProjectTodoService.ProjectTodoService,
      yield* ProjectTodoService.ProjectTodoService,
    ),
    Layer.succeed(
      SyncedDraftService.SyncedDraftService,
      yield* SyncedDraftService.SyncedDraftService,
    ),
    Layer.succeed(ActiveWaitService.ActiveWaitService, yield* ActiveWaitService.ActiveWaitService),
    Layer.succeed(
      ThreadLifecycleService.ThreadLifecycleService,
      yield* ThreadLifecycleService.ThreadLifecycleService,
    ),
    Layer.succeed(T4PluginService.T4PluginService, yield* T4PluginService.T4PluginService),
    Layer.succeed(BotService.BotService, yield* BotService.BotService),
    // Shared across connections, so the peer probe cache is too.
    Layer.succeed(TailnetSignIn.TailnetSignIn, yield* TailnetSignIn.TailnetSignIn),
    Layer.succeed(TailnetPeers.TailnetPeers, yield* TailnetPeers.TailnetPeers),
  );
});
