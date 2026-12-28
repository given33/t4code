import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { EnvironmentAuthorizationError } from "../auth.ts";
import { NonNegativeInt, ThreadId } from "../baseSchemas.ts";
import { GitCommandError, VcsDeleteLocalBranchInput } from "../git.ts";
import {
  ProviderMcpControlError,
  ProviderMcpReconnectInput,
  ProviderMcpReconnectResult,
  ProviderMcpToggleInput,
  ProviderMcpToggleResult,
  ProviderThreadInspectError,
  ProviderThreadInspectInput,
  ProviderThreadInspectResult,
} from "../provider.ts";
import {
  DetectMagpieGatewayResult,
  UsageLimitHistoryInput,
  UsageLimitHistoryResult,
  UsageLimitSourceError,
} from "../providerUsageLimits.ts";
import { SecretRequestError } from "../secretRequest.ts";
import {
  TailnetAccessError,
  TailnetDeviceInput,
  TailnetDeviceList,
  TailnetPeerList,
} from "../tailnet.ts";
import {
  T4ActiveWaitError,
  T4ActiveWaitEvent,
  T4ActiveWaitUnwatchInput,
  T4ActiveWaitUnwatchResult,
} from "./activeWait.ts";
import {
  T4BotDemoteInput,
  T4BotDemoteResult,
  T4BotError,
  T4BotEvent,
  T4BotReceivedTask,
  T4BotInboxAckDeliveryInput,
  T4BotInboxAckDeliveryResult,
  T4BotInboxRespondInput,
  T4BotInboxRespondResult,
  T4BotScheduleInput,
  T4BotTestCheckInput,
  T4BotTestCheckResult,
  T4BotSentinelRemoveInput,
  T4BotSentinelRemoveResult,
  T4BotSentinelUpsertInput,
  T4BotSentinelUpsertResult,
  T4BotUndoPinboardInput,
  T4BotUndoPinboardResult,
  T4BotUpsertInput,
  T4BotUpsertResult,
} from "./bot.ts";
import {
  T4PluginCommandInput,
  T4PluginCommandResult,
  T4PluginError,
  T4PluginRegistrySnapshot,
  T4PluginResolveLinksInput,
  T4PluginResolveLinksResult,
} from "./plugin.ts";
import {
  ProjectTodoCreateInput,
  ProjectTodoCreateResult,
  ProjectTodoDailyReviewInput,
  ProjectTodoDailyReviewResult,
  ProjectTodoDeleteInput,
  ProjectTodoDeleteResult,
  ProjectTodoError,
  ProjectTodoGetInput,
  ProjectTodoGetResult,
  ProjectTodoListInput,
  ProjectTodoListResult,
  ProjectTodoUpdateInput,
  ProjectTodoUpdateResult,
} from "./projectTodo.ts";
import {
  ForgetRememberedSecretInput,
  ForgetRememberedSecretResult,
  ListRememberedSecretsInput,
  ListRememberedSecretsResult,
} from "./rememberedSecret.ts";
import {
  SyncedDraftClearInput,
  SyncedDraftClearResult,
  SyncedDraftError,
  SyncedDraftEvent,
  SyncedDraftUpsertInput,
  SyncedDraftUpsertResult,
} from "./syncedDraft.ts";
import {
  T4InspectKillInput,
  T4InspectKillResult,
  T4LifecycleError,
  T4SafeKillInput,
  T4SafeKillResult,
} from "./threadLifecycle.ts";

/** T4-only WebSocket methods, spread into `WS_METHODS`. */
export const T4_WS_METHODS = {
  providerThreadInspect: "provider.thread.inspect",
  providerMcpReconnect: "provider.mcp.reconnect",
  providerMcpToggle: "provider.mcp.toggle",
  vcsDeleteLocalBranch: "vcs.deleteLocalBranch",
  tailnetDevicesList: "tailnetDevices.list",
  tailnetDevicesBlock: "tailnetDevices.block",
  tailnetDevicesUnblock: "tailnetDevices.unblock",
  tailnetPeersList: "tailnetPeers.list",
  secretsListRemembered: "secrets.listRemembered",
  secretsForgetRemembered: "secrets.forgetRemembered",
  projectTodosList: "t4.projectTodos.list",
  projectTodosGet: "t4.projectTodos.get",
  projectTodosDailyReview: "t4.projectTodos.dailyReview",
  projectTodosCreate: "t4.projectTodos.create",
  projectTodosUpdate: "t4.projectTodos.update",
  projectTodosDelete: "t4.projectTodos.delete",
  syncedDraftsSubscribe: "t4.syncedDrafts.subscribe",
  syncedDraftsUpsert: "t4.syncedDrafts.upsert",
  syncedDraftsClear: "t4.syncedDrafts.clear",
  activeWaitsSubscribe: "t4.activeWaits.subscribe",
  activeWaitsUnwatch: "t4.activeWaits.unwatch",
  t4LifecycleInspectKill: "t4.lifecycle.inspectKill",
  t4LifecycleSafeKill: "t4.lifecycle.safeKill",
  usageLimitsHistory: "t4.usageLimits.history",
  magpieDetect: "t4.magpie.detect",
  pluginsSubscribe: "t4.plugins.subscribe",
  pluginsResolveLinks: "t4.plugins.resolveLinks",
  pluginsCommand: "t4.plugins.command",
  botsSubscribe: "t4.bots.subscribe",
  botsSubscribeReceivedTasks: "t4.bots.subscribeReceivedTasks",
  botsUpsert: "t4.bots.upsert",
  botsDemote: "t4.bots.demote",
  botsUndoPinboard: "t4.bots.undoPinboard",
  botsSchedule: "t4.bots.schedule",
  botsTestCheck: "t4.bots.testCheck",
  botsUpsertSentinel: "t4.bots.upsertSentinel",
  botsRemoveSentinel: "t4.bots.removeSentinel",
  botsRespondInbox: "t4.bots.respondInbox",
  botsAckInboxDelivery: "t4.bots.ackInboxDelivery",
} as const;

const M = T4_WS_METHODS;

const ProjectTodoRpcError = Schema.Union([ProjectTodoError, EnvironmentAuthorizationError]);
const SyncedDraftRpcError = Schema.Union([SyncedDraftError, EnvironmentAuthorizationError]);
const ActiveWaitRpcError = Schema.Union([T4ActiveWaitError, EnvironmentAuthorizationError]);
const PluginRpcError = Schema.Union([T4PluginError, EnvironmentAuthorizationError]);
const BotRpcError = Schema.Union([T4BotError, EnvironmentAuthorizationError]);
const T4LifecycleRpcError = Schema.Union([T4LifecycleError, EnvironmentAuthorizationError]);
const TailnetRpcError = Schema.Union([TailnetAccessError, EnvironmentAuthorizationError]);
const ProviderMcpRpcError = Schema.Union([ProviderMcpControlError, EnvironmentAuthorizationError]);
const SecretRpcError = Schema.Union([SecretRequestError, EnvironmentAuthorizationError]);

/** T4-only RPCs, spread into `WsRpcGroup`. */
export const T4WsRpcs = [
  Rpc.make(M.providerThreadInspect, {
    payload: ProviderThreadInspectInput,
    success: ProviderThreadInspectResult,
    error: Schema.Union([ProviderThreadInspectError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(M.providerMcpReconnect, {
    payload: ProviderMcpReconnectInput,
    success: ProviderMcpReconnectResult,
    error: ProviderMcpRpcError,
  }),
  Rpc.make(M.providerMcpToggle, {
    payload: ProviderMcpToggleInput,
    success: ProviderMcpToggleResult,
    error: ProviderMcpRpcError,
  }),
  Rpc.make(M.vcsDeleteLocalBranch, {
    payload: VcsDeleteLocalBranchInput,
    error: Schema.Union([GitCommandError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(M.tailnetDevicesList, {
    payload: Schema.Struct({}),
    success: TailnetDeviceList,
    error: TailnetRpcError,
  }),
  /** Ends the device's sessions here and refuses its Tailscale sign-in until unblocked. */
  Rpc.make(M.tailnetDevicesBlock, {
    payload: TailnetDeviceInput,
    success: Schema.Struct({ revokedSessionCount: NonNegativeInt }),
    error: TailnetRpcError,
  }),
  Rpc.make(M.tailnetDevicesUnblock, {
    payload: TailnetDeviceInput,
    success: Schema.Struct({ unblocked: Schema.Boolean }),
    error: TailnetRpcError,
  }),
  /** T3 Code environments on this host's tailnet, so a phone finds boxes it has not seen. */
  Rpc.make(M.tailnetPeersList, {
    payload: Schema.Struct({}),
    success: TailnetPeerList,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(M.secretsListRemembered, {
    payload: ListRememberedSecretsInput,
    success: ListRememberedSecretsResult,
    error: SecretRpcError,
  }),
  Rpc.make(M.secretsForgetRemembered, {
    payload: ForgetRememberedSecretInput,
    success: ForgetRememberedSecretResult,
    error: SecretRpcError,
  }),
  Rpc.make(M.projectTodosList, {
    payload: ProjectTodoListInput,
    success: ProjectTodoListResult,
    error: ProjectTodoRpcError,
  }),
  Rpc.make(M.projectTodosGet, {
    payload: ProjectTodoGetInput,
    success: ProjectTodoGetResult,
    error: ProjectTodoRpcError,
  }),
  Rpc.make(M.projectTodosDailyReview, {
    payload: ProjectTodoDailyReviewInput,
    success: ProjectTodoDailyReviewResult,
    error: ProjectTodoRpcError,
  }),
  Rpc.make(M.projectTodosCreate, {
    payload: ProjectTodoCreateInput,
    success: ProjectTodoCreateResult,
    error: ProjectTodoRpcError,
  }),
  Rpc.make(M.projectTodosUpdate, {
    payload: ProjectTodoUpdateInput,
    success: ProjectTodoUpdateResult,
    error: ProjectTodoRpcError,
  }),
  Rpc.make(M.projectTodosDelete, {
    payload: ProjectTodoDeleteInput,
    success: ProjectTodoDeleteResult,
    error: ProjectTodoRpcError,
  }),
  Rpc.make(M.syncedDraftsSubscribe, {
    success: SyncedDraftEvent,
    error: SyncedDraftRpcError,
    stream: true,
  }),
  Rpc.make(M.syncedDraftsUpsert, {
    payload: SyncedDraftUpsertInput,
    success: SyncedDraftUpsertResult,
    error: SyncedDraftRpcError,
  }),
  Rpc.make(M.syncedDraftsClear, {
    payload: SyncedDraftClearInput,
    success: SyncedDraftClearResult,
    error: SyncedDraftRpcError,
  }),
  Rpc.make(M.activeWaitsSubscribe, {
    success: T4ActiveWaitEvent,
    error: ActiveWaitRpcError,
    stream: true,
  }),
  Rpc.make(M.activeWaitsUnwatch, {
    payload: T4ActiveWaitUnwatchInput,
    success: T4ActiveWaitUnwatchResult,
    error: ActiveWaitRpcError,
  }),
  Rpc.make(M.t4LifecycleInspectKill, {
    payload: T4InspectKillInput,
    success: T4InspectKillResult,
    error: T4LifecycleRpcError,
  }),
  Rpc.make(M.t4LifecycleSafeKill, {
    payload: T4SafeKillInput,
    success: T4SafeKillResult,
    error: T4LifecycleRpcError,
  }),
  Rpc.make(M.usageLimitsHistory, {
    payload: UsageLimitHistoryInput,
    success: UsageLimitHistoryResult,
    error: Schema.Union([UsageLimitSourceError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(M.magpieDetect, {
    payload: Schema.Struct({}),
    success: DetectMagpieGatewayResult,
    error: EnvironmentAuthorizationError,
  }),
  Rpc.make(M.pluginsSubscribe, {
    success: T4PluginRegistrySnapshot,
    error: PluginRpcError,
    stream: true,
  }),
  Rpc.make(M.pluginsResolveLinks, {
    payload: T4PluginResolveLinksInput,
    success: T4PluginResolveLinksResult,
    error: PluginRpcError,
  }),
  Rpc.make(M.pluginsCommand, {
    payload: T4PluginCommandInput,
    success: T4PluginCommandResult,
    error: PluginRpcError,
  }),
  Rpc.make(M.botsSubscribe, {
    success: T4BotEvent,
    error: BotRpcError,
    stream: true,
  }),
  Rpc.make(M.botsSubscribeReceivedTasks, {
    payload: { threadId: ThreadId },
    success: Schema.Array(T4BotReceivedTask),
    error: BotRpcError,
    stream: true,
  }),
  Rpc.make(M.botsUpsert, {
    payload: T4BotUpsertInput,
    success: T4BotUpsertResult,
    error: BotRpcError,
  }),
  Rpc.make(M.botsDemote, {
    payload: T4BotDemoteInput,
    success: T4BotDemoteResult,
    error: BotRpcError,
  }),
  Rpc.make(M.botsUndoPinboard, {
    payload: T4BotUndoPinboardInput,
    success: T4BotUndoPinboardResult,
    error: BotRpcError,
  }),
  Rpc.make(M.botsSchedule, {
    payload: T4BotScheduleInput,
    success: Schema.Void,
    error: BotRpcError,
  }),
  Rpc.make(M.botsTestCheck, {
    payload: T4BotTestCheckInput,
    success: T4BotTestCheckResult,
    error: BotRpcError,
  }),
  Rpc.make(M.botsUpsertSentinel, {
    payload: T4BotSentinelUpsertInput,
    success: T4BotSentinelUpsertResult,
    error: BotRpcError,
  }),
  Rpc.make(M.botsRemoveSentinel, {
    payload: T4BotSentinelRemoveInput,
    success: T4BotSentinelRemoveResult,
    error: BotRpcError,
  }),
  Rpc.make(M.botsRespondInbox, {
    payload: T4BotInboxRespondInput,
    success: T4BotInboxRespondResult,
    error: BotRpcError,
  }),
  Rpc.make(M.botsAckInboxDelivery, {
    payload: T4BotInboxAckDeliveryInput,
    success: T4BotInboxAckDeliveryResult,
    error: BotRpcError,
  }),
] as const;
