import * as NodeOS from "node:os";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  PositiveInt,
  ProjectId,
  type ProviderThreadId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Notification,
  OrchestrationV2Run,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import {
  pickDefaultBotAvatarColor,
  T4_BOT_AVATAR_COLORS,
  T4_BOT_CHARTER_MAX_BYTES,
  T4_BOT_CONSULT_THREAD_TAG,
  T4_BOT_TASK_THREAD_TAG,
  T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR,
  T4_BOT_DISPATCHED_TASKS_LIMIT,
  T4_BOT_INBOX_SUMMARY_MAX_BYTES,
  T4_BOT_MAX_ACTIVE_ALARMS,
  T4_BOT_PINBOARD_HISTORY_LIMIT,
  T4_BOT_PINBOARD_MAX_BYTES,
  T4_BOT_QUIET_CHECKS_HISTORY_LIMIT,
  T4_BOT_SENTINEL_CURSOR_MAX_BYTES,
  ReceivedT4BotAvatar,
  T4BotAvatar,
  type T4Bot,
  type T4BotAutonomyLevel,
  type T4BotAvatarColor,
  type T4BotDailyActivity,
  type T4BotScheduleInput,
  type T4BotTestCheckInput,
  type T4BotTestCheckResult,
  type T4BotDemoteInput,
  type T4BotDemoteResult,
  type T4BotDirectoryEntry,
  type T4BotDispatchedPeerTask,
  type T4BotDispatchedPeerTaskState,
  T4BotError,
  type T4BotEvent,
  type T4BotInboxAckDeliveryInput,
  type T4BotInboxAckDeliveryResult,
  T4BotInboxId,
  type T4BotInboxItem,
  T4BotInboxOption,
  type T4BotInboxRespondInput,
  type T4BotInboxRespondResult,
  type T4BotNoUpdateInput,
  type T4BotNoUpdateResult,
  type T4BotPinUpdateInput,
  type T4BotPinUpdateResult,
  T4BotPinboardRevisionEntry,
  T4BotQuietCheckId,
  type T4BotQuietCheck,
  type T4BotReceivedTask,
  type T4BotRegistrySnapshot,
  T4BotSentinelId,
  type T4BotSentinel,
  type T4BotSentinelRemoveInput,
  type T4BotSentinelRemoveResult,
  type T4BotSentinelStatusInput,
  type T4BotFollowUp,
  type T4BotSentinelStatusResult,
  type T4BotSentinelUpsertInput,
  type T4BotSentinelUpsertResult,
  type T4BotSetAlarmInput,
  type T4BotSetAlarmResult,
  type T4BotSlug,
  type T4BotSnapshotStatus,
  type T4BotSubmitInboxInput,
  type T4BotSubmitInboxResult,
  type T4BotTrustLevel,
  type T4BotUndoPinboardInput,
  type T4BotUndoPinboardResult,
  type T4BotUpsertInput,
  type T4BotUpsertResult,
} from "@t3tools/contracts/t4/bot";
import { T4ThreadTaskId } from "@t3tools/contracts/t4/threadTask";
import { utf8ByteLength } from "@t3tools/contracts/t4/projectTodo";
import {
  formatT4BotConsultGuard,
  formatT4BotDutyInstructions,
  formatT4BotTaskReturnWakeHint,
  formatT4BotUntrustedTurnGuard,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  allocateUniqueBotSlug,
  deriveDefaultBotSlug,
  isValidBotSlug,
  normalizeBotLookupToken,
  resolveBotTarget,
} from "@t3tools/shared/t4/botMentions";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import { DispatchModeLimit } from "../../orchestration-v2/DispatchModeLimit.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProcessRunner from "../../processRunner.ts";
import * as T4Sqlite from "../persistence/T4Sqlite.ts";
import * as RealmGate from "../realm/RealmGate.ts";
import * as ThreadTaskReactor from "../threadTasks/ThreadTaskReactor.ts";
import {
  blocksQuietBotReply,
  isBotCheck,
  isSuccessfulBotTaskReturn,
  isTaskReturn,
} from "./botQuietWake.ts";
import * as BotBus from "./BotBus.ts";
import * as BotInboxDelivery from "./BotInboxDelivery.ts";
import { readBotReceivedTasks } from "./BotReceivedTasks.ts";
import * as BotTurnHooks from "./BotTurnHooks.ts";
import {
  readOnlyConsultDenied,
  UntrustedIngressGuard,
  untrustedIngressDenied,
  type UntrustedIngressGuardService,
} from "./UntrustedIngressGuard.ts";

const HOUR_MS = 60 * 60 * 1_000;
const SEVEN_DAYS_MS = 7 * 24 * HOUR_MS;
const MAX_STORED_WAKE_TIMESTAMPS = 64;
const MAX_UNTRUSTED_LINEAGE_ENTRIES = 48;
const INBOX_RETRY_DELAYS_MS = [5_000, 15_000, 60_000, 300_000, 900_000] as const;

const UntrustedLineageEntry = Schema.Struct({
  messageId: MessageId,
  sentinelId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
type UntrustedLineageEntry = typeof UntrustedLineageEntry.Type;

const PinboardHistoryJson = Schema.fromJsonString(Schema.Array(T4BotPinboardRevisionEntry));
const encodePinboardHistory = Schema.encodeEffect(PinboardHistoryJson);
const decodePinboardHistory = Schema.decodeUnknownOption(PinboardHistoryJson);

const InboxOptionsJson = Schema.fromJsonString(Schema.Array(T4BotInboxOption));
const encodeInboxOptions = Schema.encodeEffect(InboxOptionsJson);
const decodeInboxOptions = Schema.decodeUnknownOption(InboxOptionsJson);

const StringArrayJson = Schema.fromJsonString(Schema.Array(Schema.String));
const encodeStringArray = Schema.encodeEffect(StringArrayJson);
const decodeStringArray = Schema.decodeUnknownOption(StringArrayJson);

const ProjectIdArrayJson = Schema.fromJsonString(Schema.Array(ProjectId));
const encodeProjectIdArray = Schema.encodeEffect(ProjectIdArrayJson);
const decodeProjectIdArray = Schema.decodeUnknownOption(ProjectIdArrayJson);

const EnvironmentIdArrayJson = Schema.fromJsonString(Schema.Array(EnvironmentId));
const encodeEnvironmentIdArray = Schema.encodeEffect(EnvironmentIdArrayJson);
const decodeEnvironmentIdArray = Schema.decodeUnknownOption(EnvironmentIdArrayJson);

const BotAvatarEncodeJson = Schema.fromJsonString(T4BotAvatar);
const BotAvatarDecodeJson = Schema.fromJsonString(ReceivedT4BotAvatar);
const encodeBotAvatar = Schema.encodeEffect(BotAvatarEncodeJson);
const decodeBotAvatar = Schema.decodeUnknownOption(BotAvatarDecodeJson);

const OutputSchemaJson = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));
const decodeOutputSchema = Schema.decodeUnknownOption(OutputSchemaJson);

const PROBE_TIMEOUT = "15 seconds";
type CheckResult = T4BotTestCheckResult & { readonly nextCursor: string };
const permanentInboxResumeFailure = /archived|deleted|cannot queue messages|not found|withdrawn/i;

const VALID_AVATAR_COLORS = new Set<string>(T4_BOT_AVATAR_COLORS);
const normalizeAvatarColor = (value: string | null | undefined, seed: string): T4BotAvatarColor =>
  value && VALID_AVATAR_COLORS.has(value)
    ? (value as T4BotAvatarColor)
    : pickDefaultBotAvatarColor(seed);

const UntrustedLineageJson = Schema.fromJsonString(Schema.Array(UntrustedLineageEntry));
const encodeUntrustedLineage = Schema.encodeEffect(UntrustedLineageJson);
const decodeUntrustedLineage = Schema.decodeUnknownOption(
  UntrustedLineageEntry.pipe(Schema.Array, Schema.fromJsonString),
);
const isT4BotError = Schema.is(T4BotError);
const mapBotStorageError = (err: unknown): T4BotError =>
  isT4BotError(err) ? err : storageFailure();

export interface BotRow {
  readonly thread_id: ThreadId;
  readonly project_id: ProjectId;
  readonly assigned_project_ids_json: string;
  readonly peer_environment_ids_json: string;
  readonly slug: string;
  readonly name: string;
  readonly short_name: string | null;
  readonly role_subtitle: string;
  readonly avatar_text: string | null;
  readonly avatar_color: string;
  readonly avatar_spec: string | null;
  readonly enabled: number;
  readonly autonomy_level: T4BotAutonomyLevel;
  readonly charter_md: string;
  readonly pinboard_md: string;
  readonly pinboard_history_json: string;
  readonly max_wakes_per_hour: number;
  readonly charter_rev: number;
  readonly pinboard_rev: number;
  readonly paused_until?: string | null;
  readonly recent_wakes_json: string;
  readonly untrusted_lineage_json: string;
  readonly delivered_provider_thread_id: string | null;
  readonly delivered_native_thread_id: string | null;
  readonly delivered_charter_rev: number | null;
  readonly delivered_pinboard_rev: number | null;
  readonly delivered_autonomy_level: string | null;
  readonly delivered_at: string | null;
  readonly archived_paused: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface SentinelRow {
  readonly id: T4BotSentinelId;
  readonly bot_thread_id: ThreadId;
  readonly kind: T4BotSentinel["kind"];
  readonly sentinel_key: string;
  readonly scheduled_task_id: string | null;
  readonly trust_level: T4BotTrustLevel;
  readonly state: T4BotSentinel["state"];
  readonly gate_command: string | null;
  readonly interval_seconds: number | null;
  readonly cursor_value: string | null;
  readonly active_incident_key: string | null;
  readonly consecutive_failures: number;
  readonly last_error: string | null;
  readonly last_checked_at: string | null;
  readonly last_triggered_at: string | null;
  readonly next_due_at: string | null;
  readonly alarm_reason: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface InboxRow {
  readonly id: T4BotInboxId;
  readonly bot_thread_id: ThreadId;
  readonly resume_thread_id: string | null;
  readonly origin_run_id: string | null;
  readonly thread_task_id: string | null;
  readonly thread_task_round: number | null;
  readonly resume_status: "none" | "pending" | "dispatched" | "skipped" | "failed";
  readonly snoozed_until?: string | null;
  readonly resume_error: string | null;
  readonly resume_command_id: string | null;
  readonly resume_message_id: string | null;
  readonly project_id: ProjectId;
  readonly level: T4BotInboxItem["level"];
  readonly title: string;
  readonly summary_md: string;
  readonly options_json: string;
  readonly snapshot_fingerprint: string | null;
  readonly dedupe_key: string | null;
  readonly untrusted_origin: number;
  readonly delivery_status: T4BotInboxItem["deliveryStatus"];
  readonly delivery_attempts: number;
  readonly delivery_error: string | null;
  readonly next_delivery_at: string | null;
  readonly delivered_at: string | null;
  readonly resolution_status: T4BotInboxItem["resolutionStatus"];
  readonly selected_option_id: string | null;
  readonly answer_note: string | null;
  readonly answered_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface QuietCheckRow {
  readonly id: T4BotQuietCheckId;
  readonly bot_thread_id: ThreadId;
  readonly run_id: RunId | null;
  readonly user_message_id: MessageId | null;
  readonly sentinel_key: string | null;
  readonly summary: string;
  readonly created_at: string;
}

interface DispatchedPeerTaskRow {
  readonly id: string;
  readonly subscriber_thread_id: ThreadId;
  readonly target_thread_id: ThreadId;
  readonly current_round: number;
  readonly state: T4BotDispatchedPeerTaskState;
  readonly resume_hint: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

const mapQuietCheckRow = (row: QuietCheckRow): T4BotQuietCheck => ({
  id: row.id,
  botThreadId: row.bot_thread_id,
  runId: row.run_id,
  userMessageId: row.user_message_id,
  sentinelKey: row.sentinel_key,
  summary: row.summary,
  createdAt: row.created_at,
});

const WAKE_KEY_TAG_RE = /<t4_bot_(?:sentinel|alarm)[a-z_]*\s+key="([^"]+)"/u;
const UNTRUSTED_WAKE_TAG_RE =
  /^\s*<t4_bot_(?:sentinel_wake|alarm_wake|sentinel_probe_failure)\b[^>]*\btrust="untrusted_external"/u;

export type PreparedBotTurn = BotTurnHooks.PreparedBotTurn;

const storageFailure = () =>
  new T4BotError({
    code: "orchestration_error",
    message: "Proactive bot persistence operation failed.",
  });

const invalidRequest = (
  message: string,
  revisions?: { readonly expectedRevision: number; readonly actualRevision: number },
) =>
  new T4BotError({
    code: "invalid_request",
    message,
    ...revisions,
  });

const recentWakesInWindow = (recentWakesJson: string, nowMs: number): ReadonlyArray<string> => {
  const cutoffIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - HOUR_MS));
  const parsed = Option.getOrElse(decodeStringArray(recentWakesJson), () => []);
  return parsed.filter((ts) => ts > cutoffIso);
};

export const decodeAssignedProjectIds = (
  json: string | null | undefined,
): ReadonlyArray<ProjectId> =>
  json ? [...Option.getOrElse(decodeProjectIdArray(json), () => [])] : [];

const decodePeerEnvironmentIds = (json: string | null | undefined): ReadonlyArray<EnvironmentId> =>
  json ? [...Option.getOrElse(decodeEnvironmentIdArray(json), () => [])] : [];

const mapBotRow = (row: BotRow, nowMs: number): T4Bot => ({
  threadId: row.thread_id,
  projectId: row.project_id,
  assignedProjectIds: [...decodeAssignedProjectIds(row.assigned_project_ids_json)],
  peerEnvironmentIds: [...decodePeerEnvironmentIds(row.peer_environment_ids_json)],
  slug: isValidBotSlug(row.slug) ? row.slug : deriveDefaultBotSlug(row.name, row.thread_id),
  name: row.name,
  shortName: row.short_name,
  roleSubtitle: row.role_subtitle ?? "",
  avatarText: row.avatar_text ?? null,
  avatarColor: normalizeAvatarColor(row.avatar_color, row.name),
  avatar: row.avatar_spec ? Option.getOrElse(decodeBotAvatar(row.avatar_spec), () => null) : null,
  pausedUntil: row.paused_until ?? null,
  enabled: row.enabled === 1,
  autonomyLevel: row.autonomy_level,
  charterMd: row.charter_md,
  pinboardMd: row.pinboard_md,
  pinboardHistory: [
    ...Option.getOrElse(decodePinboardHistory(row.pinboard_history_json), () => []),
  ],
  maxWakesPerHour: row.max_wakes_per_hour,
  wakesLastHour: recentWakesInWindow(row.recent_wakes_json, nowMs).length,
  charterRev: row.charter_rev,
  pinboardRev: row.pinboard_rev,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapSentinelRow = (row: SentinelRow): T4BotSentinel => ({
  id: row.id,
  botThreadId: row.bot_thread_id,
  kind: row.kind,
  sentinelKey: row.sentinel_key,
  scheduledTaskId: row.scheduled_task_id,
  trustLevel: row.trust_level,
  state: row.state,
  gateCommand: row.gate_command,
  intervalSeconds: row.interval_seconds,
  cursorValue: row.cursor_value,
  activeIncidentKey: row.active_incident_key,
  consecutiveFailures: row.consecutive_failures,
  lastError: row.last_error,
  lastCheckedAt: row.last_checked_at,
  lastTriggeredAt: row.last_triggered_at,
  nextDueAt: row.next_due_at,
  alarmReason: row.alarm_reason,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const mapInboxRow = (row: InboxRow): T4BotInboxItem => ({
  id: row.id,
  botThreadId: row.bot_thread_id,
  snoozedUntil: row.snoozed_until ?? null,
  resumeStatus: row.resume_status,
  ...(row.resume_thread_id !== null ? { resumeThreadId: ThreadId.make(row.resume_thread_id) } : {}),
  projectId: row.project_id,
  level: row.level,
  title: row.title,
  summaryMd: row.summary_md,
  options: [...Option.getOrElse(decodeInboxOptions(row.options_json), () => [])],
  snapshotFingerprint: row.snapshot_fingerprint,
  dedupeKey: row.dedupe_key,
  untrustedOrigin: row.untrusted_origin === 1,
  deliveryStatus: row.delivery_status,
  deliveryAttempts: row.delivery_attempts,
  deliveryError: row.delivery_error,
  nextDeliveryAt: row.next_delivery_at,
  deliveredAt: row.delivered_at,
  resolutionStatus: row.resolution_status,
  selectedOptionId: row.selected_option_id,
  answerNote: row.answer_note,
  answeredAt: row.answered_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const nextInboxRetryAt = (nowMs: number, completedAttempts: number): string => {
  const index = Math.min(Math.max(0, completedAttempts - 1), INBOX_RETRY_DELAYS_MS.length - 1);
  return DateTime.formatIso(DateTime.makeUnsafe(nowMs + INBOX_RETRY_DELAYS_MS[index]!));
};

export interface ResolvedLocalBotConsultTarget {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly slug: T4BotSlug;
  readonly name: string;
  readonly roleSubtitle: string;
  readonly charterRev: number;
  readonly pinboardRev: number;
  readonly autonomyLevel: T4BotAutonomyLevel;
}

export class BotService extends Context.Service<
  BotService,
  {
    readonly getBot: (threadId: ThreadId) => Effect.Effect<T4Bot | null, T4BotError>;
    readonly listDirectory: (input: {
      readonly query?: string | undefined;
      readonly includePaused?: boolean | undefined;
      readonly callerProjectId?: ProjectId | null | undefined;
      readonly inboundLinked?: boolean | undefined;
      readonly inboundNonDirectRelay?: boolean | undefined;
    }) => Effect.Effect<ReadonlyArray<T4BotDirectoryEntry>, T4BotError>;
    readonly resolveConsultTarget: (input: {
      readonly target: string;
      readonly callerRootThreadId?: ThreadId | null | undefined;
      readonly callerProjectId?: ProjectId | null | undefined;
      readonly inboundLinked?: boolean | undefined;
      readonly inboundNonDirectRelay?: boolean | undefined;
    }) => Effect.Effect<Option.Option<ResolvedLocalBotConsultTarget>, T4BotError>;
    readonly getSnapshot: () => Effect.Effect<T4BotRegistrySnapshot, T4BotError>;
    readonly subscribe: () => Stream.Stream<T4BotEvent, T4BotError>;
    readonly subscribeReceivedTasks: (
      threadId: ThreadId,
    ) => Stream.Stream<ReadonlyArray<T4BotReceivedTask>, T4BotError>;
    readonly upsertBot: (input: T4BotUpsertInput) => Effect.Effect<T4BotUpsertResult, T4BotError>;
    readonly demoteBot: (input: T4BotDemoteInput) => Effect.Effect<T4BotDemoteResult, T4BotError>;
    readonly undoPinboard: (
      input: T4BotUndoPinboardInput,
    ) => Effect.Effect<T4BotUndoPinboardResult, T4BotError>;
    readonly schedule: (input: T4BotScheduleInput) => Effect.Effect<void, T4BotError>;
    readonly runCheck: (bot: BotRow, row: SentinelRow) => Effect.Effect<CheckResult>;
    readonly testCheck: (
      input: T4BotTestCheckInput,
    ) => Effect.Effect<T4BotTestCheckResult, T4BotError>;
    readonly upsertSentinel: (
      input: T4BotSentinelUpsertInput,
    ) => Effect.Effect<T4BotSentinelUpsertResult, T4BotError>;
    readonly removeSentinel: (
      input: T4BotSentinelRemoveInput,
    ) => Effect.Effect<T4BotSentinelRemoveResult, T4BotError>;
    readonly respondInbox: (
      input: T4BotInboxRespondInput,
    ) => Effect.Effect<T4BotInboxRespondResult, T4BotError>;
    readonly ackInboxDelivery: (
      input: T4BotInboxAckDeliveryInput,
    ) => Effect.Effect<T4BotInboxAckDeliveryResult, T4BotError>;
    readonly updatePinboardAsBot: (
      callerThreadId: ThreadId,
      activeRunId: RunId | null,
      input: T4BotPinUpdateInput,
    ) => Effect.Effect<T4BotPinUpdateResult, T4BotError>;
    readonly setAlarmAsBot: (
      callerThreadId: ThreadId,
      activeRunId: RunId | null,
      input: T4BotSetAlarmInput,
    ) => Effect.Effect<T4BotSetAlarmResult, T4BotError>;
    readonly submitInboxAsBot: (
      callerThreadId: ThreadId,
      activeRunId: RunId | null,
      input: T4BotSubmitInboxInput,
    ) => Effect.Effect<T4BotSubmitInboxResult, T4BotError>;
    readonly sentinelStatusAsBot: (
      callerThreadId: ThreadId,
      activeRunId: RunId | null,
      input: T4BotSentinelStatusInput,
    ) => Effect.Effect<T4BotSentinelStatusResult, T4BotError>;
    readonly recordNoUpdateAsBot: (
      callerThreadId: ThreadId,
      activeRunId: RunId | null,
      input: T4BotNoUpdateInput,
    ) => Effect.Effect<T4BotNoUpdateResult, T4BotError>;
    readonly isOnDutyBot: (threadId: ThreadId) => Effect.Effect<boolean>;
    readonly prepareBotTurn: (input: {
      readonly threadId: ThreadId;
      readonly userMessageId: MessageId;
      readonly providerThreadId: ProviderThreadId;
      readonly nativeThreadId: string | undefined;
      readonly forceRedeliver: boolean;
      readonly isCompactionTurn?: boolean | undefined;
    }) => Effect.Effect<PreparedBotTurn>;
    readonly setThreadArchiveState: (input: {
      readonly threadId: ThreadId;
      readonly archived: boolean;
    }) => Effect.Effect<void, T4BotError>;
    readonly reconcileArchivedBots: () => Effect.Effect<void, T4BotError>;
    readonly recordScheduledGateCheck: (input: {
      readonly botThreadId: ThreadId;
      readonly scheduledTaskId: string;
      readonly outcome: "passed" | "skipped" | { readonly error: string };
    }) => Effect.Effect<void>;
    readonly recordScheduledWake: (input: {
      readonly botThreadId: ThreadId;
      readonly scheduledTaskId: string;
      readonly messageId: MessageId;
      readonly isWebhook: boolean;
    }) => Effect.Effect<void>;
    readonly recoverPendingInboxResumes: () => Effect.Effect<void>;
    readonly expireStaleInboxCards: () => Effect.Effect<void>;
    readonly reserveWakeSlot: (input: {
      readonly botThreadId: ThreadId;
      readonly messageId: MessageId;
      readonly sentinelId: string | null;
      readonly trustLevel: T4BotTrustLevel;
      readonly expectedBot?: BotRow;
    }) => Effect.Effect<
      | { readonly allowed: true; readonly release: Effect.Effect<void, T4BotError> }
      | { readonly allowed: false; readonly retryAtIso: string },
      T4BotError
    >;
  }
>()("t3/t4/bots/BotService") {}

const make = Effect.gen(function* () {
  const db = yield* T4Sqlite.T4Sqlite;
  const core = yield* SqlClient.SqlClient;
  const bus = yield* BotBus.BotBus;
  const delivery = yield* BotInboxDelivery.BotInboxDelivery;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const projectStore = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const realmGate = yield* RealmGate.RealmGate;
  const serverEnvironment = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironment);
  const orch = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);
  const processRunner = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
  const threadTaskReactor = yield* Effect.serviceOption(ThreadTaskReactor.ThreadTaskReactor);
  const random = yield* SecureRandom.SecureRandom;
  const lock = yield* KeyedLock.make<ThreadId>();
  const MAX_TASK_SESSION_DELIVERIES = 512;
  const taskSessionDeliveries = new Map<
    ProviderThreadId,
    {
      readonly nativeThreadId: string | undefined;
      readonly charterRev: number;
      readonly pinboardRev: number;
      readonly autonomyLevel: string;
    }
  >();

  const getSql = db.getClient.pipe(Effect.mapError(() => storageFailure()));

  const validateMarkdownBudget = (label: string, text: string, maxBytes: number) => {
    const actual = utf8ByteLength(text);
    return actual <= maxBytes
      ? Effect.void
      : Effect.fail(
          invalidRequest(`${label} exceeds the ${maxBytes}-byte UTF-8 limit (${actual} bytes).`),
        );
  };

  const loadBotRow = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
    sql<BotRow>`SELECT * FROM t4_bots WHERE thread_id = ${threadId}`.pipe(
      Effect.map((rows) => rows[0] ?? null),
      Effect.mapError(() => storageFailure()),
    );

  const loadActiveBotRow = Effect.fn("BotService.loadActiveBotRow")(function* (
    sql: SqlClient.SqlClient,
    threadId: ThreadId,
  ) {
    const row = yield* loadBotRow(sql, threadId);
    if (row === null) {
      return yield* new T4BotError({
        code: "capability_denied",
        message:
          "This thread is not configured as a T4 Bot. Promote the thread to Bot Duty before calling t4_bot_* tools.",
      });
    }
    if (row.enabled !== 1) {
      return yield* new T4BotError({
        code: "capability_denied",
        message: "Bot Duty is currently paused on this thread.",
      });
    }
    return row;
  });

  const resolveBotOwnerForCaller = Effect.fn("BotService.resolveBotOwnerForCaller")(function* (
    sql: SqlClient.SqlClient,
    callerThreadId: ThreadId,
  ) {
    const own = yield* loadBotRow(sql, callerThreadId);
    if (own !== null) {
      return { botThreadId: callerThreadId, resumeThreadId: null as ThreadId | null };
    }
    const shell = yield* store
      .getThreadShell(callerThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (
      shell !== null &&
      shell.tags?.includes(T4_BOT_TASK_THREAD_TAG) &&
      shell.lineage.relationshipToParent === "subagent" &&
      shell.lineage.parentThreadId !== null
    ) {
      return { botThreadId: shell.lineage.parentThreadId, resumeThreadId: callerThreadId };
    }
    return yield* new T4BotError({
      code: "capability_denied",
      message:
        "This thread is not configured as a T4 Bot. Promote the thread to Bot Duty before calling t4_bot_* tools.",
    });
  });

  const resolveOwningThreadTaskRound = Effect.fn("BotService.resolveOwningThreadTaskRound")(
    function* (input: {
      readonly sql: SqlClient.SqlClient;
      readonly targetThreadId: ThreadId;
      readonly isIsolatedTaskThread: boolean;
      readonly activeRunId: RunId | null;
    }) {
      const matchByRunId = (runId: RunId) =>
        input.sql<{ readonly task_id: T4ThreadTaskId; readonly round: number }>`
          SELECT r.task_id, r.round FROM t4_thread_tasks t
          JOIN t4_thread_task_rounds r ON t.id = r.task_id AND t.current_round = r.round
          WHERE r.target_thread_id = ${input.targetThreadId}
            AND r.target_run_id = ${runId}
            AND t.state IN ('dispatching', 'working', 'blocked')
          ORDER BY r.round DESC
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));

      const matchByMessageId = (messageId: MessageId) =>
        input.sql<{ readonly task_id: T4ThreadTaskId; readonly round: number }>`
          SELECT r.task_id, r.round FROM t4_thread_tasks t
          JOIN t4_thread_task_rounds r ON t.id = r.task_id AND t.current_round = r.round
          WHERE r.target_thread_id = ${input.targetThreadId}
            AND r.target_message_id = ${messageId}
            AND t.state IN ('dispatching', 'working', 'blocked')
          ORDER BY r.round DESC
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));

      if (input.activeRunId !== null) {
        const visited = new Set<RunId>();
        let cursorRunId: RunId | null = input.activeRunId;
        for (let hop = 0; hop < 16 && cursorRunId !== null; hop++) {
          if (visited.has(cursorRunId)) break;
          visited.add(cursorRunId);
          const byRun = yield* matchByRunId(cursorRunId);
          if (byRun[0]) {
            return {
              originRunId: input.activeRunId,
              threadTaskId: byRun[0].task_id,
              threadTaskRound: byRun[0].round,
            };
          }
          const runs: ReadonlyArray<OrchestrationV2Run> = yield* store
            .getThreadRecords(input.targetThreadId, ["runs"], { runIds: [cursorRunId] })
            .pipe(
              Effect.map((records) => records.runs),
              Effect.orElseSucceed(() => []),
            );
          const run = runs[0];
          if (!run) break;
          const byMessage = yield* matchByMessageId(run.userMessageId);
          if (byMessage[0]) {
            return {
              originRunId: input.activeRunId,
              threadTaskId: byMessage[0].task_id,
              threadTaskRound: byMessage[0].round,
            };
          }
          cursorRunId = run.restartContinuationOfRunId ?? null;
        }
      }

      if (input.isIsolatedTaskThread) {
        const activeRows = yield* input.sql<{
          readonly task_id: T4ThreadTaskId;
          readonly round: number;
        }>`
          SELECT r.task_id, r.round FROM t4_thread_tasks t
          JOIN t4_thread_task_rounds r ON t.id = r.task_id AND t.current_round = r.round
          WHERE r.target_thread_id = ${input.targetThreadId}
            AND t.state IN ('dispatching', 'working', 'blocked')
          ORDER BY r.round DESC
          LIMIT 2
        `.pipe(Effect.orElseSucceed(() => []));
        if (activeRows.length === 1) {
          return {
            originRunId: input.activeRunId,
            threadTaskId: activeRows[0]!.task_id,
            threadTaskRound: activeRows[0]!.round,
          };
        }
      }

      return {
        originRunId: input.activeRunId,
        threadTaskId: null as T4ThreadTaskId | null,
        threadTaskRound: null as number | null,
      };
    },
  );

  const isMessageUntrustedOnBot = (
    row: BotRow,
    messageId: MessageId,
    promptText?: string | null,
  ): boolean => {
    if (promptText && UNTRUSTED_WAKE_TAG_RE.test(promptText)) {
      return true;
    }
    const entries = Option.getOrElse(decodeUntrustedLineage(row.untrusted_lineage_json), () => []);
    return entries.some((entry) => entry.messageId === messageId);
  };

  const MAX_LINEAGE_HOPS = 64;

  const isUntrustedCaller = Effect.fn("BotService.isUntrustedCaller")(function* (input: {
    readonly threadId: ThreadId | undefined;
    readonly activeRunId: RunId | null;
  }) {
    if (input.threadId === undefined) return false;
    const sqlOpt = yield* Effect.option(getSql);
    if (Option.isNone(sqlOpt)) return true;
    const sql = sqlOpt.value;

    // 1) Walk subagent lineage via lightweight in-memory thread shells ONLY.
    const hops: Array<{
      readonly childThreadId: ThreadId;
      readonly childCreatedAt: DateTime.Utc;
      readonly parentThreadId: ThreadId;
    }> = [];
    const visited = new Set<ThreadId>();
    let currentThreadId = input.threadId;
    let rootShell: OrchestrationV2ThreadShell | null = null;

    for (let hop = 0; hop < MAX_LINEAGE_HOPS; hop++) {
      if (visited.has(currentThreadId)) return true;
      visited.add(currentThreadId);
      const shellResult = yield* Effect.result(store.getThreadShell(currentThreadId));
      if (shellResult._tag === "Failure") return true;
      const shell = shellResult.success;
      if (shell === null) return false;
      if (
        shell.lineage.relationshipToParent !== "subagent" ||
        shell.lineage.parentThreadId === null ||
        shell.lineage.sideChat === true
      ) {
        rootShell = shell;
        break;
      }
      hops.push({
        childThreadId: currentThreadId,
        childCreatedAt: shell.createdAt,
        parentThreadId: shell.lineage.parentThreadId,
      });
      currentThreadId = shell.lineage.parentThreadId;
    }
    if (rootShell === null) return true;

    // 2) Short-circuit non-Bot threads immediately: ZERO getThreadRecords queries for normal threads!
    const botRowResult = yield* Effect.result(loadBotRow(sql, currentThreadId));
    if (botRowResult._tag === "Failure") return true;
    const botRow = botRowResult.success;
    if (botRow === null) return false;

    // 3) Resolve the exact ancestor Bot run that owns this execution.
    let effectiveRunId: RunId | null =
      hops.length === 0 ? (input.activeRunId ?? rootShell.activeRunId) : null;
    let sawAnyAncestorRun =
      hops.length === 0 && (input.activeRunId !== null || rootShell.activeRunId !== null);
    for (const hop of hops) {
      const childTransfersResult = yield* Effect.result(
        store.getThreadRecords(hop.childThreadId, ["contextTransfers"]),
      );
      if (childTransfersResult._tag === "Failure") return true;
      const spawnTransfer = childTransfersResult.success.contextTransfers.find(
        (transfer) =>
          transfer.type === "subagent_spawn" &&
          transfer.targetThreadId === hop.childThreadId &&
          transfer.sourceThreadId === hop.parentThreadId,
      );
      if (spawnTransfer?.sourcePoint.runId !== undefined) {
        effectiveRunId = spawnTransfer.sourcePoint.runId;
        sawAnyAncestorRun = true;
      } else {
        const parentRecordsResult = yield* Effect.result(
          store.getThreadRecords(hop.parentThreadId, ["runs"]),
        );
        if (parentRecordsResult._tag === "Failure") return true;
        const parentShell =
          hop.parentThreadId === currentThreadId
            ? rootShell
            : yield* store
                .getThreadShell(hop.parentThreadId)
                .pipe(Effect.orElseSucceed(() => null));
        if (
          parentRecordsResult.success.runs.length > 0 ||
          parentShell?.activeRunId != null ||
          parentShell?.latestRunId != null
        ) {
          sawAnyAncestorRun = true;
        }
        const spawnedUnder = parentRecordsResult.success.runs.findLast(
          (r) =>
            DateTime.toEpochMillis(r.requestedAt) <= DateTime.toEpochMillis(hop.childCreatedAt),
        );
        effectiveRunId =
          spawnedUnder?.id ?? parentShell?.activeRunId ?? parentShell?.latestRunId ?? null;
      }
    }
    if (effectiveRunId === null) return sawAnyAncestorRun;

    // 4) Fetch ONLY that single run row, then check lineage JSON before touching messages at all.
    const runRecordsResult = yield* Effect.result(
      store.getThreadRecords(currentThreadId, ["runs"], { runIds: [effectiveRunId] }),
    );
    if (runRecordsResult._tag === "Failure") return true;
    const userMessageId = runRecordsResult.success.runs[0]?.userMessageId ?? null;
    if (userMessageId === null) return false;
    if (isMessageUntrustedOnBot(botRow, userMessageId)) return true;
    if (!userMessageId.startsWith("message:t4-bot-wake:")) return false;

    // 5) Only for Bot wake messages not in rolling lineage JSON, fetch that 1 message by ID.
    const msgRecordsResult = yield* Effect.result(
      store.getThreadRecords(currentThreadId, ["messages"], { messageIds: [userMessageId] }),
    );
    if (msgRecordsResult._tag === "Failure") return true;
    return isMessageUntrustedOnBot(
      botRow,
      userMessageId,
      msgRecordsResult.success.messages[0]?.text ?? null,
    );
  });

  const isReadOnlyConsultCaller = Effect.fn("BotService.isReadOnlyConsultCaller")(
    function* (input: { readonly threadId: ThreadId | undefined }) {
      if (input.threadId === undefined) return false;
      const visited = new Set<ThreadId>();
      let currentThreadId = input.threadId;
      let rootShell: OrchestrationV2ThreadShell | null = null;
      for (let hop = 0; hop < MAX_LINEAGE_HOPS; hop++) {
        if (visited.has(currentThreadId)) return true;
        visited.add(currentThreadId);
        const shellResult = yield* Effect.result(store.getThreadShell(currentThreadId));
        if (shellResult._tag === "Failure") return true;
        const shell = shellResult.success;
        if (shell === null) return false;
        if (shell.tags?.includes(T4_BOT_CONSULT_THREAD_TAG)) return true;
        if (
          shell.lineage.relationshipToParent !== "subagent" ||
          shell.lineage.parentThreadId === null ||
          shell.lineage.sideChat === true
        ) {
          rootShell = shell;
          break;
        }
        currentThreadId = shell.lineage.parentThreadId;
      }
      return rootShell === null;
    },
  );

  const guard: UntrustedIngressGuardService = {
    isUntrustedCaller,
    isReadOnlyConsultCaller,
    assertTrustedWrite: (input) =>
      isReadOnlyConsultCaller({ threadId: input.threadId }).pipe(
        Effect.flatMap((isConsult) =>
          isConsult
            ? Effect.fail(readOnlyConsultDenied(input.action))
            : isUntrustedCaller(input).pipe(
                Effect.flatMap((untrusted) =>
                  untrusted ? Effect.fail(untrustedIngressDenied(input.action)) : Effect.void,
                ),
              ),
        ),
      ),
  };

  const getBot = Effect.fn("BotService.getBot")(function* (threadId: ThreadId) {
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const row = yield* loadBotRow(sql, threadId);
    return row === null ? null : mapBotRow(row, nowMs);
  });

  const subscribeReceivedTasks = (threadId: ThreadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const read = Effect.gen(function* () {
          if (!(yield* getBot(threadId))) return [];
          return yield* readBotReceivedTasks(core, yield* getSql, threadId);
        });
        if (Option.isNone(orch)) return Stream.fromEffect(read);
        const cards = yield* bus.subscribe;
        const sequence = yield* orch.value.getLatestEventSequence();
        const updates = orch.value.streamReactorEvents("lifecycle", sequence).pipe(
          Stream.filter((event) => {
            if (!event.threadId.startsWith("thread:t4-bot-task:")) return false;
            if (event.type === "run.created" || event.type === "run.updated") {
              return (
                event.payload.userMessageId.startsWith("message:t4-thread-dispatch:") ||
                event.payload.userMessageId.startsWith("message:t4-bot-inbox-answer:") ||
                event.payload.userMessageId.startsWith("message:restart-continuation:") ||
                event.payload.userMessageId.startsWith("message:t4-bot-ask:")
              );
            }
            return event.type === "thread.deleted" || event.type === "thread.tags-updated";
          }),
          Stream.merge(Stream.fromSubscription(cards)),
          Stream.debounce("150 millis"),
          Stream.mapEffect(() => read),
        );
        return Stream.concat(Stream.fromEffect(read), updates).pipe(
          Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        );
      }),
    ).pipe(Stream.mapError(storageFailure));

  const readActivity = Effect.fn("BotService.readActivity")(function* (
    nowMs: number,
    onlyBot: ThreadId | null,
  ) {
    const sql = yield* getSql;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const daily = yield* sql<T4BotDailyActivity & { readonly thread_id: ThreadId }>`
      WITH days(day) AS (VALUES(date(${nowIso},'localtime')), (date(${nowIso},'localtime','-1 day'))),
      dates AS (
        SELECT day, strftime('%Y-%m-%dT%H:%M:%fZ',day,'utc') AS start_at,
          strftime('%Y-%m-%dT%H:%M:%fZ',day,'+1 day','utc') AS end_at FROM days
      )
      SELECT b.thread_id,d.day,coalesce(a.checks,0) AS checks,coalesce(a.failures,0) AS failures,coalesce(a.wakes,0) AS wakes,
        COALESCE(
          (SELECT substr(i.title,1,160) FROM t4_bot_inbox i WHERE i.bot_thread_id=b.thread_id AND i.created_at>=d.start_at AND i.created_at<d.end_at ORDER BY i.created_at DESC LIMIT 1),
          (SELECT substr(q.summary,1,160) FROM t4_bot_quiet_checks q WHERE q.bot_thread_id=b.thread_id AND q.created_at>=d.start_at AND q.created_at<d.end_at ORDER BY q.created_at DESC LIMIT 1)
        ) AS highlight,
        (SELECT count(*) FROM t4_bot_inbox i WHERE i.bot_thread_id=b.thread_id AND i.created_at>=d.start_at AND i.created_at<d.end_at) AS received,
        (SELECT count(*) FROM t4_bot_inbox i WHERE i.bot_thread_id=b.thread_id AND i.answered_at>=d.start_at AND i.answered_at<d.end_at AND i.resolution_status='answered') AS answered
      FROM t4_bots b CROSS JOIN dates d LEFT JOIN t4_bot_daily a ON b.thread_id=a.thread_id AND a.day=d.day
      WHERE (${onlyBot} IS NULL OR b.thread_id=${onlyBot}) ORDER BY d.day DESC`.pipe(
      Effect.mapError(mapBotStorageError),
    );
    const activity = new Map<ThreadId, T4BotDailyActivity[]>();
    for (const { thread_id, ...entry } of daily) {
      const rows = activity.get(thread_id) ?? [];
      rows.push(entry);
      activity.set(thread_id, rows);
    }
    return activity;
  });

  const getSnapshot = Effect.fn("BotService.getSnapshot")(function* () {
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const [botRows, sentinelRows, inboxRows, quietCheckRows, dispatchedRows] = yield* Effect.all([
      sql<BotRow>`SELECT * FROM t4_bots ORDER BY enabled DESC, updated_at DESC`,
      sql<SentinelRow>`SELECT * FROM t4_bot_sentinels ORDER BY updated_at DESC`,
      sql<InboxRow>`SELECT * FROM t4_bot_inbox
        WHERE resolution_status = 'open' OR updated_at >= ${DateTime.formatIso(DateTime.makeUnsafe(nowMs - SEVEN_DAYS_MS))}
        ORDER BY CASE resolution_status WHEN 'open' THEN 0 ELSE 1 END, created_at DESC
        LIMIT 100`,
      sql<QuietCheckRow>`SELECT qc.* FROM t4_bot_quiet_checks qc
        JOIN t4_bots b ON b.thread_id = qc.bot_thread_id
        ORDER BY qc.created_at DESC
        LIMIT 200`,
      sql<DispatchedPeerTaskRow>`SELECT tt.id, tt.subscriber_thread_id, tt.target_thread_id,
          tt.current_round, tt.state, tt.resume_hint, tt.created_at, tt.updated_at
        FROM t4_thread_tasks tt
        WHERE EXISTS (SELECT 1 FROM t4_bots)
          AND (tt.subscriber_thread_id IN (SELECT thread_id FROM t4_bots)
              OR tt.state IN ('dispatching','working','blocked'))
        ORDER BY CASE WHEN tt.state IN ('dispatching','working','blocked') THEN 0 ELSE 1 END,
          tt.updated_at DESC
        LIMIT ${T4_BOT_DISPATCHED_TASKS_LIMIT * 2}`,
    ]).pipe(Effect.mapError(() => storageFailure()));

    const activity = botRows.length
      ? yield* readActivity(nowMs, null)
      : new Map<ThreadId, T4BotDailyActivity[]>();
    const byTarget = new Map<ThreadId, MessageId[]>();
    for (const row of inboxRows) {
      if (row.resume_status !== "dispatched" || !row.resume_message_id) continue;
      const target = row.resume_thread_id ? ThreadId.make(row.resume_thread_id) : row.bot_thread_id;
      const messages = byTarget.get(target) ?? [];
      messages.push(MessageId.make(row.resume_message_id));
      byTarget.set(target, messages);
    }
    const statuses = new Map<MessageId, OrchestrationV2Run["status"]>();
    yield* Effect.forEach(
      [...byTarget],
      Effect.fn("BotService.decisionReceipts")(
        function* ([target, ids]) {
          const messages = yield* store.getMessagesById(target, ids);
          const runIds = [...messages.values()].flatMap((message) =>
            message.runId ? [message.runId] : [],
          );
          if (!runIds.length) return;
          const { runs } = yield* store.getThreadRecords(target, ["runs"], { runIds });
          for (const run of runs) {
            if (messages.get(run.userMessageId)?.runId === run.id)
              statuses.set(run.userMessageId, run.status);
          }
        },
        (effect) => Effect.ignore(effect),
      ),
      { concurrency: 4, discard: true },
    );
    const inbox = inboxRows.map((row) => {
      const item = mapInboxRow(row);
      const status = row.resume_message_id
        ? statuses.get(MessageId.make(row.resume_message_id))
        : null;
      return status ? { ...item, resumedRunStatus: status } : item;
    });

    // A nested dispatch waits on its isolated subscriber. Attribute that wait to
    // the parent locally, leaving the actual wake destination unchanged.
    const botIds = new Set(botRows.map((row) => row.thread_id));
    const subscribers = [...new Set(dispatchedRows.map((r) => r.subscriber_thread_id))];
    const owners = new Map<ThreadId, ThreadId>();
    yield* Effect.forEach(
      subscribers,
      Effect.fnUntraced(function* (id) {
        if (botIds.has(id)) {
          owners.set(id, id);
          return;
        }
        const shell = yield* store.getThreadShell(id).pipe(Effect.orElseSucceed(() => null));
        const parent = shell?.lineage.parentThreadId;
        if (
          shell &&
          !shell.archivedAt &&
          !shell.deletedAt &&
          !shell.linkOrigin &&
          !shell.delegatedFrom &&
          shell.tags?.includes(T4_BOT_TASK_THREAD_TAG) &&
          shell.lineage.relationshipToParent === "subagent" &&
          !shell.lineage.sideChat &&
          parent &&
          botIds.has(parent)
        )
          owners.set(id, parent);
      }),
      { concurrency: 6, discard: true },
    );
    const owned = dispatchedRows.filter((row) => owners.has(row.subscriber_thread_id));
    const uniqueTargetIds = [...new Set(owned.map((row) => row.target_thread_id))];
    const titlePairs = yield* Effect.forEach(
      uniqueTargetIds,
      (targetId) =>
        store.getThreadShell(targetId).pipe(
          Effect.map(
            (shell) => [targetId, shell && !shell.deletedAt ? shell.title : null] as const,
          ),
          Effect.orElseSucceed(() => [targetId, null] as const),
        ),
      { concurrency: 6 },
    );
    const titleByTargetId = new Map(titlePairs);

    const dispatchedTasks: T4BotDispatchedPeerTask[] = owned.map((row) => ({
      taskId: row.id,
      botThreadId: owners.get(row.subscriber_thread_id)!,
      targetThreadId: row.target_thread_id,
      targetTitle: titleByTargetId.get(row.target_thread_id) ?? null,
      round: PositiveInt.make(Math.max(1, Number(row.current_round) || 1)),
      state: row.state,
      resumeHint: row.resume_hint,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    return {
      bots: botRows.map((row) => ({
        ...mapBotRow(row, nowMs),
        activity: activity.get(row.thread_id) ?? [],
      })),
      sentinels: sentinelRows.map(mapSentinelRow),
      inbox,
      quietChecks: quietCheckRows.map(mapQuietCheckRow),
      dispatchedTasks,
    } satisfies T4BotRegistrySnapshot;
  });

  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const updates = yield* bus.subscribe;
        const initial = Stream.fromEffect(
          getSnapshot().pipe(
            Effect.map((snapshot): T4BotEvent => ({ type: "snapshot", snapshot })),
          ),
        );
        const live = Stream.fromSubscription(updates).pipe(
          Stream.debounce("150 millis"),
          Stream.mapEffect(() =>
            getSnapshot().pipe(
              Effect.map((snapshot): T4BotEvent => ({ type: "updated", snapshot })),
            ),
          ),
        );
        return Stream.concat(initial, live);
      }),
    );

  const assertSameRealmAssignment = Effect.fn("BotService.assertSameRealmAssignment")(function* (
    projectIds: ReadonlyArray<ProjectId>,
  ) {
    const unique = [...new Set(projectIds)];
    if (unique.length <= 1) return unique;
    const realms = yield* Effect.forEach(unique, (id) => realmGate.projectRealm(id), {
      concurrency: 4,
    });
    const hasCompany = realms.includes("company");
    const hasNonCompany = realms.some((realm) => realm !== "company");
    if (hasCompany && hasNonCompany) {
      return yield* invalidRequest(
        "Cannot mix company-isolated repositories and personal repositories on the same Bot.",
      );
    }
    return unique;
  });

  const upsertBot = Effect.fn("BotService.upsertBot")(function* (input: T4BotUpsertInput) {
    if (input.charterMd !== undefined) {
      yield* validateMarkdownBudget("charterMd", input.charterMd, T4_BOT_CHARTER_MAX_BYTES);
    }
    if (input.pinboardMd !== undefined) {
      yield* validateMarkdownBudget("pinboardMd", input.pinboardMd, T4_BOT_PINBOARD_MAX_BYTES);
    }
    const normalizedAssignedIds =
      input.assignedProjectIds !== undefined
        ? yield* assertSameRealmAssignment(input.assignedProjectIds)
        : undefined;
    const sql = yield* getSql;
    const shell = yield* store
      .getThreadShell(input.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

    const updated = yield* lock.withLock(
      input.threadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const existing = yield* loadBotRow(sql, input.threadId);
            if (existing === null) {
              if ((input.expectedCharterRev ?? 0) > 0 || (input.expectedPinboardRev ?? 0) > 0) {
                return yield* invalidRequest("Bot no longer exists.");
              }
              const projectId = input.projectId ?? normalizedAssignedIds?.[0] ?? shell?.projectId;
              if (projectId === undefined) {
                return yield* new T4BotError({
                  code: "thread_not_found",
                  message: `Thread '${input.threadId}' was not found; pass projectId or create the thread first.`,
                });
              }
              const assignedIds = normalizedAssignedIds ?? [projectId];
              const assignedJson = yield* encodeProjectIdArray(assignedIds).pipe(
                Effect.mapError(() => storageFailure()),
              );
              const peerEnvIds = [...new Set(input.peerEnvironmentIds ?? [])];
              const peerEnvJson = yield* encodeEnvironmentIdArray(peerEnvIds).pipe(
                Effect.mapError(() => storageFailure()),
              );
              const name =
                (input.name ?? shell?.title ?? "Proactive Bot").trim() || "Proactive Bot";
              let slug: string;
              if (input.slug !== undefined) {
                const collision = yield* sql<{ readonly thread_id: string }>`
                  SELECT thread_id FROM t4_bots WHERE slug = ${input.slug} LIMIT 1
                `.pipe(Effect.mapError(() => storageFailure()));
                if (collision.length > 0) {
                  return yield* invalidRequest(
                    `Bot handle "@${input.slug}" is already in use on this machine.`,
                  );
                }
                slug = input.slug;
              } else {
                const existingSlugs = yield* sql<{ readonly slug: string }>`
                  SELECT slug FROM t4_bots
                `.pipe(Effect.mapError(() => storageFailure()));
                const taken = new Set(existingSlugs.map((entry) => entry.slug));
                slug = allocateUniqueBotSlug(deriveDefaultBotSlug(name, input.threadId), taken);
              }
              const roleSubtitle = (input.roleSubtitle ?? "").trim();
              const avatarText =
                input.avatarText === undefined || input.avatarText === null
                  ? null
                  : input.avatarText.trim() || null;
              const avatarColor = normalizeAvatarColor(input.avatarColor, name);
              const avatarSpec =
                input.avatar === undefined || input.avatar === null
                  ? null
                  : yield* encodeBotAvatar(input.avatar).pipe(
                      Effect.mapError(() => storageFailure()),
                    );
              const wantsEnabled = input.enabled !== false;
              const isArchived = shell?.archivedAt !== null && shell?.archivedAt !== undefined;
              const enabled = wantsEnabled && !isArchived ? 1 : 0;
              const archivedPaused = wantsEnabled && isArchived ? 1 : 0;
              const autonomyLevel = input.autonomyLevel ?? "bounded";
              const charterMd = input.charterMd ?? "";
              const pinboardMd = input.pinboardMd ?? "";
              const maxWakesPerHour = input.maxWakesPerHour ?? T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR;
              yield* sql`INSERT INTO t4_bots (
                thread_id, project_id, assigned_project_ids_json, peer_environment_ids_json, slug, name, short_name,
                role_subtitle, avatar_text, avatar_color, avatar_spec, enabled, archived_paused, autonomy_level,
                charter_md, pinboard_md, pinboard_history_json, max_wakes_per_hour,
                charter_rev, pinboard_rev, created_at, updated_at
              ) VALUES (
                ${input.threadId}, ${projectId}, ${assignedJson}, ${peerEnvJson}, ${slug}, ${name}, ${input.shortName?.trim() || null},
                ${roleSubtitle}, ${avatarText}, ${avatarColor}, ${avatarSpec}, ${enabled}, ${archivedPaused}, ${autonomyLevel},
                ${charterMd}, ${pinboardMd}, '[]', ${maxWakesPerHour},
                1, 1, ${nowIso}, ${nowIso}
              )`;
              const created = yield* loadBotRow(sql, input.threadId);
              return created!;
            }

            if (
              input.expectedCharterRev !== undefined &&
              input.expectedCharterRev !== existing.charter_rev
            ) {
              return yield* invalidRequest(
                `Charter changed concurrently (expected revision ${input.expectedCharterRev}, actual ${existing.charter_rev}).`,
                {
                  expectedRevision: input.expectedCharterRev,
                  actualRevision: existing.charter_rev,
                },
              );
            }
            if (
              input.expectedPinboardRev !== undefined &&
              input.expectedPinboardRev !== existing.pinboard_rev
            ) {
              return yield* invalidRequest(
                `PinBoard changed concurrently (expected revision ${input.expectedPinboardRev}, actual ${existing.pinboard_rev}).`,
                {
                  expectedRevision: input.expectedPinboardRev,
                  actualRevision: existing.pinboard_rev,
                },
              );
            }

            const existingAssignedIds = decodeAssignedProjectIds(
              existing.assigned_project_ids_json,
            );
            const nextAssignedIds = normalizedAssignedIds ?? existingAssignedIds;
            const assignedJson = yield* encodeProjectIdArray(nextAssignedIds).pipe(
              Effect.mapError(() => storageFailure()),
            );
            const existingPeerEnvIds = decodePeerEnvironmentIds(existing.peer_environment_ids_json);
            const nextPeerEnvIds =
              input.peerEnvironmentIds === undefined
                ? existingPeerEnvIds
                : [...new Set(input.peerEnvironmentIds)];
            const peerEnvJson = yield* encodeEnvironmentIdArray(nextPeerEnvIds).pipe(
              Effect.mapError(() => storageFailure()),
            );
            const peerEnvChanged =
              input.peerEnvironmentIds !== undefined &&
              (nextPeerEnvIds.length !== existingPeerEnvIds.length ||
                nextPeerEnvIds.some((id, idx) => id !== existingPeerEnvIds[idx]));
            const scopeChanged =
              (normalizedAssignedIds !== undefined &&
                (normalizedAssignedIds.length !== existingAssignedIds.length ||
                  normalizedAssignedIds.some((id, idx) => id !== existingAssignedIds[idx]))) ||
              peerEnvChanged;
            const roleChanged =
              input.roleSubtitle !== undefined &&
              input.roleSubtitle.trim() !== existing.role_subtitle;
            const charterChanged =
              (input.charterMd !== undefined && input.charterMd !== existing.charter_md) ||
              scopeChanged ||
              roleChanged;
            const pinboardChanged =
              input.pinboardMd !== undefined && input.pinboardMd !== existing.pinboard_md;
            const nextCharterRev = charterChanged ? existing.charter_rev + 1 : existing.charter_rev;
            const nextPinboardRev = pinboardChanged
              ? existing.pinboard_rev + 1
              : existing.pinboard_rev;

            let nextHistoryJson = existing.pinboard_history_json;
            if (pinboardChanged) {
              const history = [
                ...Option.getOrElse(
                  decodePinboardHistory(existing.pinboard_history_json),
                  () => [],
                ),
                {
                  rev: existing.pinboard_rev,
                  pinboardMd: existing.pinboard_md,
                  updatedBy: "user" as const,
                  reason: "Edited by user",
                  updatedAt: existing.updated_at,
                },
              ].slice(-T4_BOT_PINBOARD_HISTORY_LIMIT);
              nextHistoryJson = yield* encodePinboardHistory(history).pipe(
                Effect.mapError(() => storageFailure()),
              );
            }

            let nextSlug = isValidBotSlug(existing.slug)
              ? existing.slug
              : deriveDefaultBotSlug(existing.name, existing.thread_id);
            if (input.slug !== undefined && input.slug !== existing.slug) {
              const collision = yield* sql<{ readonly thread_id: string }>`
                SELECT thread_id FROM t4_bots
                WHERE slug = ${input.slug} AND thread_id <> ${input.threadId}
                LIMIT 1
              `.pipe(Effect.mapError(() => storageFailure()));
              if (collision.length > 0) {
                return yield* invalidRequest(
                  `Bot handle "@${input.slug}" is already in use on this machine.`,
                );
              }
              nextSlug = input.slug;
            }
            const nextProjectId =
              input.projectId ??
              (normalizedAssignedIds === undefined
                ? existing.project_id
                : (nextAssignedIds[0] ?? shell?.projectId ?? existing.project_id));
            const nextName = input.name ?? existing.name;
            const nextRoleSubtitle =
              input.roleSubtitle === undefined ? existing.role_subtitle : input.roleSubtitle.trim();
            const nextAvatarText =
              input.avatarText === undefined
                ? existing.avatar_text
                : input.avatarText === null
                  ? null
                  : input.avatarText.trim() || null;
            const nextAvatarColor =
              input.avatarColor === undefined
                ? normalizeAvatarColor(existing.avatar_color, nextName)
                : input.avatarColor;
            const nextAvatarSpec =
              input.avatar === undefined
                ? existing.avatar_spec
                : input.avatar === null
                  ? null
                  : yield* encodeBotAvatar(input.avatar).pipe(
                      Effect.mapError(() => storageFailure()),
                    );
            const isArchived = shell?.archivedAt !== null && shell?.archivedAt !== undefined;
            const desiredEnabled =
              input.enabled === undefined
                ? existing.enabled === 1 || existing.archived_paused === 1
                : input.enabled;
            if (scopeChanged || nextProjectId !== existing.project_id) {
              yield* sql`UPDATE t4_bot_inbox SET resolution_status='superseded',updated_at=${nowIso}
                WHERE bot_thread_id=${input.threadId} AND resolution_status='open'
                AND id IN (SELECT 'health_'||incident_id FROM t4_bot_follow_ups WHERE bot_thread_id=${input.threadId})`;
              yield* sql`DELETE FROM t4_bot_follow_ups WHERE bot_thread_id=${input.threadId}`;
            }
            const nextEnabled = desiredEnabled && !isArchived ? 1 : 0;
            const nextArchivedPaused = desiredEnabled && isArchived ? 1 : 0;
            const nextAutonomy = input.autonomyLevel ?? existing.autonomy_level;
            const nextCharter = input.charterMd ?? existing.charter_md;
            const nextPinboard = input.pinboardMd ?? existing.pinboard_md;
            const nextMaxWakes = input.maxWakesPerHour ?? existing.max_wakes_per_hour;

            yield* sql`UPDATE t4_bots SET
              project_id = ${nextProjectId},
              assigned_project_ids_json = ${assignedJson},
              peer_environment_ids_json = ${peerEnvJson},
              slug = ${nextSlug},
              name = ${nextName},
              short_name = ${input.shortName === undefined ? existing.short_name : input.shortName?.trim() || null},
              role_subtitle = ${nextRoleSubtitle},
              avatar_text = ${nextAvatarText},
              avatar_color = ${nextAvatarColor},
              avatar_spec = ${nextAvatarSpec},
              enabled = ${nextEnabled},
              paused_until = CASE WHEN ${desiredEnabled ? 1 : 0} = 1 THEN NULL ELSE paused_until END,
              archived_paused = ${nextArchivedPaused},
              autonomy_level = ${nextAutonomy},
              charter_md = ${nextCharter},
              pinboard_md = ${nextPinboard},
              pinboard_history_json = ${nextHistoryJson},
              max_wakes_per_hour = ${nextMaxWakes},
              charter_rev = ${nextCharterRev},
              pinboard_rev = ${nextPinboardRev},
              updated_at = ${nowIso}
            WHERE thread_id = ${input.threadId}`;

            const reloaded = yield* loadBotRow(sql, input.threadId);
            return reloaded!;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    yield* bus.notify;
    return { bot: mapBotRow(updated, nowMs) } satisfies T4BotUpsertResult;
  });

  const demoteBot = Effect.fn("BotService.demoteBot")(function* (input: T4BotDemoteInput) {
    const sql = yield* getSql;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const outcome = yield* lock.withLock(
      input.threadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const existing = yield* loadBotRow(sql, input.threadId);
            if (existing === null) {
              return { demoted: false, removed: false } satisfies T4BotDemoteResult;
            }
            if (input.remove === true) {
              yield* sql`DELETE FROM t4_bots WHERE thread_id = ${input.threadId}`;
              return { demoted: true, removed: true } satisfies T4BotDemoteResult;
            }
            yield* sql`UPDATE t4_bots SET enabled = 0, archived_paused = 0, paused_until = NULL, updated_at = ${nowIso} WHERE thread_id = ${input.threadId}`;
            yield* sql`UPDATE t4_bot_sentinels SET state = 'cancelled', next_due_at = NULL, updated_at = ${nowIso}
              WHERE bot_thread_id = ${input.threadId} AND kind = 'alarm' AND state = 'active'`;
            return { demoted: true, removed: false } satisfies T4BotDemoteResult;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );
    if (outcome.demoted) yield* bus.notify;
    return outcome;
  });

  const setThreadArchiveState = Effect.fn("BotService.setThreadArchiveState")(function* (input: {
    readonly threadId: ThreadId;
    readonly archived: boolean;
  }) {
    const sql = yield* getSql;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const changed = yield* lock.withLock(
      input.threadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const existing = yield* loadBotRow(sql, input.threadId);
            if (existing === null) return false;
            if (input.archived) {
              if (existing.enabled !== 1) {
                if (!existing.paused_until) return false;
                yield* sql`UPDATE t4_bots SET paused_until=NULL, updated_at=${nowIso} WHERE thread_id=${input.threadId}`;
                return true;
              }
              yield* sql`UPDATE t4_bots SET
                enabled = 0,
                archived_paused = 1,
                updated_at = ${nowIso}
              WHERE thread_id = ${input.threadId}`;
              return true;
            }
            if (existing.archived_paused !== 1) return false;
            yield* sql`UPDATE t4_bots SET
              enabled = 1,
              archived_paused = 0,
              updated_at = ${nowIso}
            WHERE thread_id = ${input.threadId}`;
            return true;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );
    if (changed) yield* bus.notify;
  });

  const reconcileArchivedBots = Effect.fn("BotService.reconcileArchivedBots")(function* () {
    const sql = yield* getSql;
    const candidates = yield* sql<{
      readonly thread_id: ThreadId;
      readonly enabled: number;
      readonly archived_paused: number;
    }>`SELECT thread_id, enabled, archived_paused FROM t4_bots WHERE enabled = 1 OR archived_paused = 1 OR paused_until IS NOT NULL`.pipe(
      Effect.mapError(() => storageFailure()),
    );
    for (const row of candidates) {
      const shell = yield* store
        .getThreadShell(row.thread_id)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell === null) continue;
      if (shell.deletedAt !== null) {
        yield* demoteBot({ threadId: row.thread_id, remove: true }).pipe(Effect.ignore);
      } else if (shell.archivedAt !== null) {
        yield* setThreadArchiveState({ threadId: row.thread_id, archived: true }).pipe(
          Effect.ignore,
        );
      } else if (shell.archivedAt === null && row.archived_paused === 1) {
        yield* setThreadArchiveState({ threadId: row.thread_id, archived: false }).pipe(
          Effect.ignore,
        );
      }
    }
  });

  const undoPinboard = Effect.fn("BotService.undoPinboard")(function* (
    input: T4BotUndoPinboardInput,
  ) {
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

    const updated = yield* lock.withLock(
      input.threadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const existing = yield* loadBotRow(sql, input.threadId);
            if (existing === null) {
              return yield* new T4BotError({
                code: "thread_not_found",
                message: `Bot '${input.threadId}' was not found.`,
              });
            }
            if (
              input.expectedPinboardRev !== undefined &&
              input.expectedPinboardRev !== existing.pinboard_rev
            ) {
              return yield* invalidRequest(
                `PinBoard changed concurrently (expected revision ${input.expectedPinboardRev}, actual ${existing.pinboard_rev}).`,
                {
                  expectedRevision: input.expectedPinboardRev,
                  actualRevision: existing.pinboard_rev,
                },
              );
            }
            const history = [
              ...Option.getOrElse(decodePinboardHistory(existing.pinboard_history_json), () => []),
            ];
            if (history.length === 0) {
              return yield* invalidRequest("No previous PinBoard revisions are available to undo.");
            }
            const targetIndex =
              input.targetRevision === undefined
                ? history.length - 1
                : history.findLastIndex((entry) => entry.rev === input.targetRevision);
            if (targetIndex === -1) {
              return yield* invalidRequest(
                `PinBoard revision ${input.targetRevision} is no longer in the undo history.`,
              );
            }
            const target = history[targetIndex]!;
            const remainingHistory = [
              ...history.slice(0, targetIndex),
              {
                rev: existing.pinboard_rev,
                pinboardMd: existing.pinboard_md,
                updatedBy: "user" as const,
                reason: `Reverted to revision ${target.rev}`,
                updatedAt: existing.updated_at,
              },
            ].slice(-T4_BOT_PINBOARD_HISTORY_LIMIT);
            const nextHistoryJson = yield* encodePinboardHistory(remainingHistory).pipe(
              Effect.mapError(() => storageFailure()),
            );
            const nextRev = existing.pinboard_rev + 1;
            yield* sql`UPDATE t4_bots SET
              pinboard_md = ${target.pinboardMd},
              pinboard_history_json = ${nextHistoryJson},
              pinboard_rev = ${nextRev},
              updated_at = ${nowIso}
            WHERE thread_id = ${input.threadId}`;
            return (yield* loadBotRow(sql, input.threadId))!;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    yield* bus.notify;
    return { bot: mapBotRow(updated, nowMs) } satisfies T4BotUndoPinboardResult;
  });

  const schedule = Effect.fn("BotService.schedule")(function* (input: T4BotScheduleInput) {
    const sql = yield* getSql;
    const now = yield* Clock.currentTimeMillis;
    const at = DateTime.formatIso(DateTime.makeUnsafe(now));
    const deadline = input.until === null ? null : Date.parse(input.until);
    if (deadline !== null && (!Number.isFinite(deadline) || deadline <= now))
      return yield* invalidRequest("Choose a future time.");
    const until = deadline === null ? null : DateTime.formatIso(DateTime.makeUnsafe(deadline));
    if (input.kind === "pause") {
      yield* lock.withLock(
        input.threadId,
        Effect.gen(function* () {
          const shell = yield* store
            .getThreadShell(input.threadId)
            .pipe(Effect.mapError(mapBotStorageError));
          if (!shell || shell.deletedAt || shell.archivedAt)
            return yield* invalidRequest("This session is unavailable.");
          const changed =
            yield* sql`UPDATE t4_bots SET enabled=${until === null ? 1 : 0},paused_until=${until},updated_at=${at}
          WHERE thread_id=${input.threadId} AND archived_paused=0
          AND (enabled=1 OR paused_until IS NOT NULL) RETURNING thread_id`.pipe(
              Effect.mapError(mapBotStorageError),
            );
          if (!changed.length) return yield* invalidRequest("The bot is no longer on duty.");
        }),
      );
    } else {
      const changed = yield* sql`UPDATE t4_bot_inbox SET snoozed_until=${until}, updated_at=${at}
        WHERE id=${input.inboxId} AND resolution_status='open'
        AND (level NOT IN ('decision','question') OR ${until} IS NULL OR julianday(${until})<julianday(created_at,'+7 days'))
        RETURNING id`.pipe(Effect.mapError(mapBotStorageError));
      if (!changed.length)
        return yield* invalidRequest("The decision has expired or was already handled.");
    }
    yield* bus.notify;
  });

  const runCheck = Effect.fn("BotService.runCheck")(function* (
    bot: BotRow,
    row: SentinelRow,
  ): Effect.fn.Return<CheckResult> {
    if (Option.isNone(processRunner) || !row.gate_command)
      return { outcome: "failed", output: "Check command unavailable.", nextCursor: "" };
    const shell = yield* store
      .getThreadShell(row.bot_thread_id)
      .pipe(Effect.orElseSucceed(() => null));
    const projectOpt = Option.isSome(projectStore)
      ? yield* projectStore.value
          .get(bot.project_id)
          .pipe(Effect.orElseSucceed(() => Option.none()))
      : Option.none();
    const cwd =
      shell?.worktreePath ?? Option.getOrUndefined(projectOpt)?.workspaceRoot ?? NodeOS.homedir();
    const shellBin = (yield* HostProcess.isWindows) ? "cmd.exe" : "/bin/sh";

    const runExit = yield* processRunner.value
      .run({
        command: shellBin,
        args: [row.gate_command],
        shell: true,
        cwd,
        timeout: PROBE_TIMEOUT,
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: 4096,
        outputMode: "truncate",
      })
      .pipe(Effect.result);

    if (Result.isFailure(runExit) || runExit.success.timedOut || runExit.success.code !== 0) {
      const errDetail = Result.isFailure(runExit)
        ? runExit.failure.message
        : runExit.success.timedOut
          ? `Probe timed out after ${PROBE_TIMEOUT}.`
          : runExit.success.stderr.trim() || `Probe exited with code ${runExit.success.code}.`;
      return { outcome: "failed", output: errDetail, nextCursor: "" };
    }
    const rawStdout = runExit.success.stdout.trim();
    const forceSilent = rawStdout.startsWith("SILENT:");
    const forceWake = !forceSilent && rawStdout.startsWith("WAKE:");
    const nextCursor = forceSilent
      ? rawStdout.slice("SILENT:".length).trim()
      : forceWake
        ? rawStdout.slice("WAKE:".length).trim()
        : rawStdout;
    const silent =
      forceSilent ||
      !nextCursor ||
      nextCursor === row.cursor_value ||
      (!forceWake && row.cursor_value === null);
    return { outcome: silent ? "silent" : "wake", output: rawStdout, nextCursor };
  });

  const testCheck = Effect.fn("BotService.testCheck")(function* (input: T4BotTestCheckInput) {
    const sql = yield* getSql;
    const [row] =
      yield* sql<SentinelRow>`SELECT * FROM t4_bot_sentinels WHERE id=${input.sentinelId}
      AND bot_thread_id=${input.botThreadId} AND kind='scheduled_gate' AND updated_at=${input.expectedUpdatedAt}`.pipe(
        Effect.mapError(mapBotStorageError),
      );
    const bot = yield* loadBotRow(sql, input.botThreadId).pipe(Effect.mapError(mapBotStorageError));
    if (!bot || !row || !row.gate_command)
      return yield* invalidRequest("Check changed. Refresh before running.");
    const { outcome, output } = yield* runCheck(bot, row);
    return { outcome, output };
  });

  const upsertSentinel = Effect.fn("BotService.upsertSentinel")(function* (
    input: T4BotSentinelUpsertInput,
  ) {
    if (input.cursorValue != null) {
      yield* validateMarkdownBudget(
        "cursorValue",
        input.cursorValue,
        T4_BOT_SENTINEL_CURSOR_MAX_BYTES,
      );
    }
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const newId = T4BotSentinelId.make(`sentinel_${yield* random.uuidV4()}`);

    const saved = yield* lock.withLock(
      input.botThreadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* loadBotRow(sql, input.botThreadId);
            if (bot === null) {
              return yield* new T4BotError({
                code: "thread_not_found",
                message: `Bot '${input.botThreadId}' was not found.`,
              });
            }
            const [existing] = yield* sql<SentinelRow>`
              SELECT * FROM t4_bot_sentinels
              WHERE bot_thread_id = ${input.botThreadId}
                AND kind = ${input.kind}
                AND sentinel_key = ${input.sentinelKey}`;

            const nextState = input.state ?? existing?.state ?? "active";
            const nextTrust = input.trustLevel ?? existing?.trust_level ?? "trusted";
            const nextTaskId =
              input.scheduledTaskId === undefined
                ? (existing?.scheduled_task_id ?? null)
                : input.scheduledTaskId;
            const nextGateCmd =
              input.gateCommand === undefined
                ? (existing?.gate_command ?? null)
                : input.gateCommand;
            const nextInterval =
              input.intervalSeconds === undefined
                ? (existing?.interval_seconds ?? null)
                : input.intervalSeconds;
            const nextCursor =
              input.cursorValue === undefined
                ? (existing?.cursor_value ?? null)
                : input.cursorValue;
            const nextReason =
              input.alarmReason === undefined
                ? (existing?.alarm_reason ?? null)
                : input.alarmReason;
            const computedDueAt =
              input.nextDueAt !== undefined
                ? input.nextDueAt
                : nextState !== "active"
                  ? null
                  : existing?.next_due_at !== undefined && existing.next_due_at !== null
                    ? existing.next_due_at
                    : nextGateCmd !== null && nextInterval !== null
                      ? DateTime.formatIso(DateTime.makeUnsafe(nowMs + nextInterval * 1_000))
                      : null;

            if (!existing) {
              yield* sql`INSERT INTO t4_bot_sentinels (
                id, bot_thread_id, kind, sentinel_key, scheduled_task_id,
                trust_level, state, gate_command, interval_seconds, cursor_value,
                next_due_at, alarm_reason, created_at, updated_at
              ) VALUES (
                ${newId}, ${input.botThreadId}, ${input.kind}, ${input.sentinelKey}, ${nextTaskId},
                ${nextTrust}, ${nextState}, ${nextGateCmd}, ${nextInterval}, ${nextCursor},
                ${computedDueAt}, ${nextReason}, ${nowIso}, ${nowIso}
              )`;
            } else {
              yield* sql`UPDATE t4_bot_sentinels SET
                scheduled_task_id = ${nextTaskId},
                trust_level = ${nextTrust},
                state = ${nextState},
                gate_command = ${nextGateCmd},
                interval_seconds = ${nextInterval},
                cursor_value = ${nextCursor},
                next_due_at = ${computedDueAt},
                alarm_reason = ${nextReason},
                updated_at = ${nowIso}
              WHERE id = ${existing.id}`;
            }

            const [reloaded] = yield* sql<SentinelRow>`
              SELECT * FROM t4_bot_sentinels
              WHERE bot_thread_id = ${input.botThreadId}
                AND kind = ${input.kind}
                AND sentinel_key = ${input.sentinelKey}`;
            return reloaded!;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    yield* bus.notify;
    return { sentinel: mapSentinelRow(saved) } satisfies T4BotSentinelUpsertResult;
  });

  const removeSentinel = Effect.fn("BotService.removeSentinel")(function* (
    input: T4BotSentinelRemoveInput,
  ) {
    const sql = yield* getSql;
    const deleted = yield* lock.withLock(
      input.botThreadId,
      sql<{ id: T4BotSentinelId }>`
        DELETE FROM t4_bot_sentinels
        WHERE id = ${input.sentinelId} AND bot_thread_id = ${input.botThreadId}
        RETURNING id`.pipe(Effect.mapError(() => storageFailure())),
    );
    if (deleted.length > 0) yield* bus.notify;
    return { removed: deleted.length > 0 } satisfies T4BotSentinelRemoveResult;
  });

  const verifySnapshotFingerprint = Effect.fn("BotService.verifySnapshotFingerprint")(function* (
    sql: SqlClient.SqlClient,
    botThreadId: ThreadId,
    projectId: ProjectId,
    fingerprint: string | null,
  ): Effect.fn.Return<{
    readonly status: T4BotSnapshotStatus;
    readonly current: string | null;
  }> {
    if (fingerprint === null || fingerprint.trim() === "") {
      return { status: "unverified", current: null };
    }
    const trimmed = fingerprint.trim();
    if (trimmed.startsWith("sentinel:")) {
      const rest = trimmed.slice("sentinel:".length);
      const eq = rest.indexOf("=");
      if (eq > 0) {
        const key = rest.slice(0, eq).trim();
        const expected = rest.slice(eq + 1);
        const rows = yield* sql<{ readonly cursor_value: string | null }>`
          SELECT cursor_value FROM t4_bot_sentinels
          WHERE bot_thread_id = ${botThreadId} AND sentinel_key = ${key}
          ORDER BY updated_at DESC LIMIT 1`.pipe(Effect.orElseSucceed(() => []));
        if (rows.length === 0) return { status: "unverified", current: null };
        const actualVal = rows[0]!.cursor_value ?? "";
        const current = `sentinel:${key}=${actualVal}`;
        return {
          status: actualVal === expected ? "matched" : "drifted",
          current,
        };
      }
    }

    // Git snapshot fingerprint: `<branch>@<sha>`, `git:<sha>`, or bare `<sha>`.
    const gitMatch = /^(?:git:|([^@\s]+)@)?([0-9a-f]{7,40})$/iu.exec(trimmed);
    if (!gitMatch || Option.isNone(processRunner)) {
      return { status: "unverified", current: null };
    }
    const expectedBranch = gitMatch[1];
    const expectedSha = gitMatch[2]!.toLowerCase();

    const shell = yield* store.getThreadShell(botThreadId).pipe(Effect.orElseSucceed(() => null));
    const projectOpt = Option.isSome(projectStore)
      ? yield* projectStore.value.get(projectId).pipe(Effect.orElseSucceed(() => Option.none()))
      : Option.none();
    const cwd = shell?.worktreePath ?? Option.getOrUndefined(projectOpt)?.workspaceRoot;
    if (!cwd) return { status: "unverified", current: null };

    const headExit = yield* processRunner.value
      .run({
        command: "git",
        args: ["rev-parse", "--abbrev-ref", "HEAD", "HEAD"],
        cwd,
        timeout: "5 seconds",
        timeoutBehavior: "timedOutResult",
        maxOutputBytes: 512,
        outputMode: "truncate",
      })
      .pipe(Effect.result);
    if (Result.isFailure(headExit) || headExit.success.timedOut || headExit.success.code !== 0) {
      return { status: "unverified", current: null };
    }
    const lines = headExit.success.stdout
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length < 2) return { status: "unverified", current: null };
    const actualBranch = lines[0]!;
    const actualSha = lines[1]!.toLowerCase();
    const shortSha = actualSha.slice(0, Math.max(7, Math.min(expectedSha.length, 12)));
    const current = expectedBranch ? `${actualBranch}@${shortSha}` : shortSha;
    const shaMatches = actualSha.startsWith(expectedSha) || expectedSha.startsWith(actualSha);
    const branchMatches = expectedBranch === undefined || actualBranch === expectedBranch;
    return {
      status: shaMatches && branchMatches ? "matched" : "drifted",
      current,
    };
  });

  const deliverAnsweredInboxResume = Effect.fn("BotService.deliverAnsweredInboxResume")(function* (
    inboxId: T4BotInboxId,
  ) {
    const sql = yield* getSql;
    const [row] = yield* sql<InboxRow>`
        SELECT * FROM t4_bot_inbox WHERE id = ${inboxId}
      `.pipe(Effect.mapError(() => storageFailure()));
    if (!row || row.resolution_status !== "answered" || row.resume_status !== "pending") {
      return { wokeBot: false };
    }

    const targetResumeThreadId =
      row.resume_thread_id !== null ? ThreadId.make(row.resume_thread_id) : row.bot_thread_id;
    const taskId = row.thread_task_id !== null ? T4ThreadTaskId.make(row.thread_task_id) : null;
    const taskRound = row.thread_task_round;
    const answerCommandId = CommandId.make(
      row.resume_command_id ?? `server:t4-bot-inbox-answer:${row.id}`,
    );
    const answerMessageId = MessageId.make(
      row.resume_message_id ?? `message:t4-bot-inbox-answer:${row.id}`,
    );

    const markResumeTerminal = Effect.fn("BotService.markResumeTerminal")(function* (
      status: "dispatched" | "failed",
      error: string | null,
    ) {
      const updatedAt = DateTime.formatIso(yield* DateTime.now);
      yield* sql`UPDATE t4_bot_inbox SET
          resume_status = ${status},
          resume_error = ${error},
          resume_command_id = ${answerCommandId},
          resume_message_id = ${answerMessageId},
          updated_at = ${updatedAt}
        WHERE id = ${row.id} AND resume_status = 'pending'`.pipe(Effect.ignore);
    });

    if (Option.isNone(orch)) {
      return { wokeBot: false };
    }

    const shell = yield* store
      .getThreadShell(targetResumeThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
      yield* markResumeTerminal("failed", "target_unavailable");
      if (Option.isSome(threadTaskReactor)) {
        if (taskId !== null) {
          yield* threadTaskReactor.value.reconcileTask(taskId).pipe(Effect.ignore);
        } else {
          yield* threadTaskReactor.value.reconcileTarget(targetResumeThreadId);
        }
      }
      return { wokeBot: false };
    }

    const snapshotCheck = yield* verifySnapshotFingerprint(
      sql,
      row.bot_thread_id,
      row.project_id,
      row.snapshot_fingerprint,
    );
    const mapped = mapInboxRow(row);
    const selectedOptionId = mapped.selectedOptionId;
    const answerNote = mapped.answerNote;
    const chosenOption =
      selectedOptionId === null
        ? undefined
        : mapped.options.find((opt) => opt.id === selectedOptionId);
    const snapshotLine =
      row.snapshot_fingerprint === null
        ? "Snapshot: none recorded."
        : snapshotCheck.status === "matched"
          ? `Snapshot: SNAPSHOT_MATCHED (${row.snapshot_fingerprint} == ${snapshotCheck.current}). Safe to execute the approved action.`
          : snapshotCheck.status === "drifted"
            ? `Snapshot: SNAPSHOT_DRIFT_DETECTED (card recorded '${row.snapshot_fingerprint}', current state is '${snapshotCheck.current}'). Re-verify the diff/state before applying destructive or irreversible steps!`
            : `Snapshot: SNAPSHOT_UNVERIFIED (recorded '${row.snapshot_fingerprint}'). Verify current state before acting.`;

    const payload = [
      `<t4_bot_inbox_response id="${row.id}" level="${row.level}" snapshot_status="${snapshotCheck.status}">`,
      `Card title: ${row.title}`,
      ...(chosenOption
        ? [`Selected option: ${chosenOption.label} (id: ${chosenOption.id})`]
        : selectedOptionId
          ? [`Selected option id: ${selectedOptionId}`]
          : ["User acknowledged the card."]),
      ...(answerNote ? [`User note: ${answerNote}`] : []),
      snapshotLine,
      `</t4_bot_inbox_response>`,
    ].join("\n");

    const notification: OrchestrationV2Notification = {
      source: { kind: "system" },
      outcome: "updated",
      summary: `User answered Bot card "${row.title}".`,
      ...(row.origin_run_id !== null ? { sourceRunId: row.origin_run_id as RunId } : {}),
    };

    // Resolve exact outputSchema from the owning task round or origin run; never guess from thread history.
    let inheritedOutputSchema: Record<string, Schema.Json> | undefined;
    if (taskId !== null && taskRound !== null) {
      const [roundRow] = yield* sql<{ readonly output_schema_json: string | null }>`
          SELECT output_schema_json FROM t4_thread_task_rounds
          WHERE task_id = ${taskId} AND round = ${taskRound}
          LIMIT 1
        `.pipe(Effect.orElseSucceed(() => []));
      if (roundRow?.output_schema_json) {
        inheritedOutputSchema = Option.getOrUndefined(
          decodeOutputSchema(roundRow.output_schema_json),
        );
      }
    } else if (row.origin_run_id !== null) {
      const runRecords = yield* store
        .getThreadRecords(targetResumeThreadId, ["runs"], {
          runIds: [row.origin_run_id as RunId],
        })
        .pipe(Effect.orElseSucceed(() => ({ runs: [] })));
      const originRun = runRecords.runs[0];
      if (originRun && originRun.output === undefined) {
        inheritedOutputSchema = originRun.outputSchema;
      }
    }

    const dispatchExit = yield* orch.value
      .dispatch({
        type: "message.dispatch",
        threadId: targetResumeThreadId,
        commandId: answerCommandId,
        messageId: answerMessageId,
        dispatchMode: { type: "queue_after_active" },
        text: payload,
        attachments: [],
        ...(inheritedOutputSchema === undefined ? {} : { outputSchema: inheritedOutputSchema }),
        createdBy: "agent",
        creationSource: "server",
        notification,
      })
      .pipe(Effect.provideService(DispatchModeLimit, undefined), Effect.result);

    if (dispatchExit._tag === "Failure") {
      const failure = dispatchExit.failure;
      const detail =
        "message" in failure && typeof failure.message === "string"
          ? failure.message
          : failure._tag;
      const isPermanent =
        failure._tag === "OrchestratorThreadAboveModeLimitError" ||
        failure._tag === "OrchestratorRuntimeModeAboveCeilingError" ||
        failure._tag === "OrchestratorThreadMovedError" ||
        failure._tag === "OrchestratorCommandIdConflictError" ||
        permanentInboxResumeFailure.test(detail);
      if (isPermanent) {
        yield* markResumeTerminal("failed", detail.slice(0, 500));
        if (Option.isSome(threadTaskReactor)) {
          if (taskId !== null) {
            yield* threadTaskReactor.value.reconcileTask(taskId).pipe(Effect.ignore);
          } else {
            yield* threadTaskReactor.value.reconcileTarget(targetResumeThreadId);
          }
        }
      } else {
        const updatedAt = DateTime.formatIso(yield* DateTime.now);
        yield* sql`UPDATE t4_bot_inbox SET
            resume_error = ${detail.slice(0, 500)},
            updated_at = ${updatedAt}
          WHERE id = ${row.id} AND resume_status = 'pending'`.pipe(Effect.ignore);
      }
      return { wokeBot: false };
    }

    let reboundOk = true;
    if (Option.isSome(threadTaskReactor)) {
      reboundOk = yield* threadTaskReactor.value.rebindTargetOnInboxResume({
        targetThreadId: targetResumeThreadId,
        threadTaskId: taskId,
        threadTaskRound: taskRound,
        commandId: answerCommandId,
        messageId: answerMessageId,
      });
    }
    if (reboundOk) {
      yield* markResumeTerminal("dispatched", null);
    }
    return { wokeBot: true };
  });

  const respondInbox = Effect.fn("BotService.respondInbox")(function* (
    input: T4BotInboxRespondInput,
  ) {
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

    const [initial] = yield* sql<InboxRow>`
      SELECT * FROM t4_bot_inbox WHERE id = ${input.inboxId}`.pipe(
      Effect.mapError(() => storageFailure()),
    );
    if (!initial) {
      return yield* new T4BotError({
        code: "task_not_found",
        message: `Bot inbox item '${input.inboxId}' was not found.`,
      });
    }

    const mappedInitial = mapInboxRow(initial);
    const selectedOptionId = input.selectedOptionId ?? null;
    const answerNote = input.answerNote ?? null;

    if (
      mappedInitial.resolutionStatus === "answered" &&
      mappedInitial.selectedOptionId === selectedOptionId &&
      (mappedInitial.answerNote ?? null) === answerNote
    ) {
      const recovered =
        initial.resume_status === "pending"
          ? yield* deliverAnsweredInboxResume(initial.id)
          : { wokeBot: false };
      return {
        item: mappedInitial,
        wokeBot: recovered.wokeBot,
        snapshotStatus: "unverified",
        currentSnapshotFingerprint: null,
      } satisfies T4BotInboxRespondResult;
    }
    if (mappedInitial.resolutionStatus !== "open") {
      return yield* invalidRequest(
        `Inbox item '${input.inboxId}' is already ${mappedInitial.resolutionStatus}.`,
      );
    }

    const chosenOption =
      selectedOptionId === null
        ? undefined
        : mappedInitial.options.find((opt) => opt.id === selectedOptionId);
    if (selectedOptionId !== null && mappedInitial.options.length > 0 && !chosenOption) {
      return yield* invalidRequest(
        `Option '${selectedOptionId}' is not among the valid options for inbox item '${input.inboxId}'.`,
      );
    }

    const snapshotCheck = yield* verifySnapshotFingerprint(
      sql,
      initial.bot_thread_id,
      initial.project_id,
      initial.snapshot_fingerprint,
    );

    if (
      initial.snapshot_fingerprint !== null &&
      snapshotCheck.status === "drifted" &&
      selectedOptionId !== null &&
      input.acknowledgeDrift !== true
    ) {
      return {
        item: mappedInitial,
        wokeBot: false,
        snapshotStatus: "drifted",
        currentSnapshotFingerprint: snapshotCheck.current,
        requiresDriftConfirmation: true,
      } satisfies T4BotInboxRespondResult;
    }

    const shouldWake =
      input.wakeBot ??
      (mappedInitial.level === "decision" ||
        mappedInitial.level === "question" ||
        selectedOptionId !== null ||
        answerNote !== null);
    const targetResumeThreadId =
      initial.resume_thread_id !== null
        ? ThreadId.make(initial.resume_thread_id)
        : initial.bot_thread_id;
    const answerCommandId = CommandId.make(`server:t4-bot-inbox-answer:${initial.id}`);
    const answerMessageId = MessageId.make(`message:t4-bot-inbox-answer:${initial.id}`);

    const updatedRow = yield* lock.withLock(
      initial.bot_thread_id,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const deliveredAt = initial.delivered_at ?? nowIso;
            const rows = yield* sql<InboxRow>`UPDATE t4_bot_inbox SET
              resolution_status = 'answered',
              selected_option_id = ${selectedOptionId},
              answer_note = ${answerNote},
              answered_at = ${nowIso},
              delivery_status = 'delivered',
              delivered_at = ${deliveredAt},
              delivery_error = NULL,
              next_delivery_at = NULL,
              snoozed_until = NULL,
              resume_status = ${shouldWake ? "pending" : "skipped"},
              resume_error = NULL,
              resume_command_id = ${shouldWake ? answerCommandId : null},
              resume_message_id = ${shouldWake ? answerMessageId : null},
              updated_at = ${nowIso}
            WHERE id = ${input.inboxId} AND resolution_status = 'open'
            RETURNING *`;
            if (rows.length === 0) {
              return yield* invalidRequest(
                `Inbox item '${input.inboxId}' was resolved concurrently.`,
              );
            }
            return rows[0]!;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    yield* bus.notify;

    let wokeBot = false;
    if (shouldWake) {
      wokeBot = (yield* deliverAnsweredInboxResume(initial.id)).wokeBot;
    } else if (Option.isSome(threadTaskReactor)) {
      if (initial.thread_task_id !== null) {
        yield* threadTaskReactor.value
          .reconcileTask(T4ThreadTaskId.make(initial.thread_task_id))
          .pipe(Effect.ignore);
      } else {
        yield* threadTaskReactor.value.reconcileTarget(targetResumeThreadId);
      }
    }

    return {
      item: mapInboxRow(updatedRow),
      wokeBot,
      snapshotStatus: snapshotCheck.status,
      currentSnapshotFingerprint: snapshotCheck.current,
    } satisfies T4BotInboxRespondResult;
  });

  const recoverPendingInboxResumes = Effect.fn("BotService.recoverPendingInboxResumes")(
    function* () {
      const sql = yield* getSql;
      const rows = yield* sql<{ readonly id: T4BotInboxId }>`
        SELECT id FROM t4_bot_inbox
        WHERE resolution_status = 'answered'
          AND resume_status = 'pending'
        ORDER BY updated_at ASC
        LIMIT 20
      `.pipe(Effect.orElseSucceed(() => []));
      for (const row of rows) {
        yield* deliverAnsweredInboxResume(row.id).pipe(Effect.ignore);
      }
    },
    Effect.ignore,
  );

  const expireStaleInboxCards = Effect.fn("BotService.expireStaleInboxCards")(function* () {
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const cutoffIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - SEVEN_DAYS_MS));
    const expired = yield* sql<{
      readonly id: T4BotInboxId;
      readonly bot_thread_id: ThreadId;
      readonly resume_thread_id: string | null;
      readonly thread_task_id: string | null;
    }>`
      UPDATE t4_bot_inbox SET
        resolution_status = 'expired',
        next_delivery_at = NULL,
        updated_at = ${nowIso}
      WHERE resolution_status = 'open'
        AND level IN ('decision', 'question')
        AND created_at < ${cutoffIso}
      RETURNING id, bot_thread_id, resume_thread_id, thread_task_id
    `.pipe(Effect.orElseSucceed(() => []));
    if (expired.length === 0) return;
    yield* bus.notify;
    if (Option.isSome(threadTaskReactor)) {
      const taskIds = new Set<T4ThreadTaskId>();
      const fallbackTargets = new Set<ThreadId>();
      for (const row of expired) {
        if (row.thread_task_id !== null) {
          taskIds.add(T4ThreadTaskId.make(row.thread_task_id));
        } else {
          fallbackTargets.add(
            row.resume_thread_id !== null ? ThreadId.make(row.resume_thread_id) : row.bot_thread_id,
          );
        }
      }
      for (const taskId of taskIds) {
        yield* threadTaskReactor.value.reconcileTask(taskId).pipe(Effect.ignore);
      }
      for (const targetThreadId of fallbackTargets) {
        yield* threadTaskReactor.value.reconcileTarget(targetThreadId);
      }
    }
  }, Effect.ignore);

  const ackInboxDelivery = Effect.fn("BotService.ackInboxDelivery")(function* (
    input: T4BotInboxAckDeliveryInput,
  ) {
    if (input.inboxIds.length === 0) {
      return { acknowledgedCount: 0 } satisfies T4BotInboxAckDeliveryResult;
    }
    const sql = yield* getSql;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const updated = yield* sql<{ id: T4BotInboxId }>`
      UPDATE t4_bot_inbox SET
        delivery_status = 'delivered',
        delivered_at = COALESCE(delivered_at, ${nowIso}),
        delivery_error = NULL,
        next_delivery_at = NULL,
        updated_at = ${nowIso}
      WHERE id IN ${sql.in(input.inboxIds)}
        AND delivery_status IN ('pending', 'failed_retrying')
      RETURNING id`.pipe(Effect.mapError(() => storageFailure()));
    if (updated.length > 0) yield* bus.notify;
    return { acknowledgedCount: updated.length } satisfies T4BotInboxAckDeliveryResult;
  });

  const updatePinboardAsBot = Effect.fn("BotService.updatePinboardAsBot")(function* (
    callerThreadId: ThreadId,
    activeRunId: RunId | null,
    input: T4BotPinUpdateInput,
  ) {
    if (yield* isUntrustedCaller({ threadId: callerThreadId, activeRunId })) {
      return yield* new T4BotError({
        code: "capability_denied",
        message: untrustedIngressDenied("t4_bot_pin_update").message,
      });
    }
    yield* validateMarkdownBudget("pinboardMd", input.pinboardMd, T4_BOT_PINBOARD_MAX_BYTES);
    const sql = yield* getSql;
    const nowIso = DateTime.formatIso(yield* DateTime.now);
    const { botThreadId, resumeThreadId } = yield* resolveBotOwnerForCaller(sql, callerThreadId);

    const activeProviderThreadId =
      activeRunId === null
        ? null
        : yield* store.getThreadRecords(callerThreadId, ["runs"], { runIds: [activeRunId] }).pipe(
            Effect.map((r) => r.runs[0]?.providerThreadId ?? null),
            Effect.orElseSucceed(() => null),
          );

    const result = yield* lock.withLock(
      botThreadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* loadActiveBotRow(sql, botThreadId);
            if (bot.pinboard_rev !== input.expectedRevision) {
              return yield* invalidRequest(
                `PinBoard revision conflict: expected ${input.expectedRevision}, actual ${bot.pinboard_rev}. Read the latest PinBoard state before retrying.`,
                {
                  expectedRevision: input.expectedRevision,
                  actualRevision: bot.pinboard_rev,
                },
              );
            }
            if (bot.pinboard_md === input.pinboardMd) {
              return {
                threadId: botThreadId,
                pinboardRev: bot.pinboard_rev,
                pinboardMd: bot.pinboard_md,
                updatedAt: bot.updated_at,
              } satisfies T4BotPinUpdateResult;
            }

            const history = [
              ...Option.getOrElse(decodePinboardHistory(bot.pinboard_history_json), () => []),
              {
                rev: bot.pinboard_rev,
                pinboardMd: bot.pinboard_md,
                updatedBy: "bot" as const,
                reason: input.reason ?? null,
                updatedAt: bot.updated_at,
              },
            ].slice(-T4_BOT_PINBOARD_HISTORY_LIMIT);
            const nextHistoryJson = yield* encodePinboardHistory(history).pipe(
              Effect.mapError(() => storageFailure()),
            );
            const nextRev = bot.pinboard_rev + 1;
            const sameDeliveredSession =
              resumeThreadId === null &&
              activeProviderThreadId !== null &&
              bot.delivered_provider_thread_id === activeProviderThreadId &&
              bot.delivered_charter_rev === bot.charter_rev;
            const nextDeliveredPinRev = sameDeliveredSession ? nextRev : bot.delivered_pinboard_rev;

            yield* sql`UPDATE t4_bots SET
              pinboard_md = ${input.pinboardMd},
              pinboard_history_json = ${nextHistoryJson},
              pinboard_rev = ${nextRev},
              delivered_pinboard_rev = ${nextDeliveredPinRev},
              updated_at = ${nowIso}
            WHERE thread_id = ${botThreadId}`;

            return {
              threadId: botThreadId,
              pinboardRev: nextRev,
              pinboardMd: input.pinboardMd,
              updatedAt: nowIso,
            } satisfies T4BotPinUpdateResult;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    yield* bus.notify;
    return result;
  });

  const setAlarmAsBot = Effect.fn("BotService.setAlarmAsBot")(function* (
    callerThreadId: ThreadId,
    activeRunId: RunId | null,
    input: T4BotSetAlarmInput,
  ) {
    if (input.cursorValue !== undefined) {
      yield* validateMarkdownBudget(
        "cursorValue",
        input.cursorValue,
        T4_BOT_SENTINEL_CURSOR_MAX_BYTES,
      );
    }
    const callerUntrusted = yield* isUntrustedCaller({
      threadId: callerThreadId,
      activeRunId,
    });
    const effectiveTrustLevel: T4BotTrustLevel = callerUntrusted ? "untrusted_external" : "trusted";
    const alarmKey = input.alarmKey ?? "default";
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const newId = T4BotSentinelId.make(`sentinel_${yield* random.uuidV4()}`);

    if (input.cancel !== true) {
      if (input.delaySeconds === undefined && input.dueAt === undefined) {
        return yield* invalidRequest(
          "Pass delaySeconds or dueAt when scheduling an alarm (or cancel=true to cancel).",
        );
      }
      if (!input.reason) {
        return yield* invalidRequest("Pass reason explaining what this alarm should recheck.");
      }
    }

    const nextDueAt =
      input.cancel === true
        ? null
        : input.dueAt !== undefined
          ? input.dueAt
          : DateTime.formatIso(DateTime.makeUnsafe(nowMs + input.delaySeconds! * 1_000));

    const saved = yield* lock.withLock(
      callerThreadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* loadActiveBotRow(sql, callerThreadId);
            const [existing] = yield* sql<SentinelRow>`
              SELECT * FROM t4_bot_sentinels
              WHERE bot_thread_id = ${callerThreadId}
                AND kind = 'alarm'
                AND sentinel_key = ${alarmKey}`;

            if (callerUntrusted && existing && existing.trust_level === "trusted") {
              return yield* new T4BotError({
                code: "capability_denied",
                message:
                  "Untrusted Ingress Guard: an external untrusted wake cannot modify or cancel a trusted alarm.",
              });
            }

            if (input.cancel === true) {
              if (!existing) {
                yield* sql`INSERT INTO t4_bot_sentinels (
                  id, bot_thread_id, kind, sentinel_key, trust_level, state,
                  next_due_at, alarm_reason, created_at, updated_at
                ) VALUES (
                  ${newId}, ${callerThreadId}, 'alarm', ${alarmKey}, ${effectiveTrustLevel}, 'cancelled',
                  NULL, ${input.reason ?? null}, ${nowIso}, ${nowIso}
                )`;
              } else {
                yield* sql`UPDATE t4_bot_sentinels SET
                  state = 'cancelled',
                  next_due_at = NULL,
                  updated_at = ${nowIso}
                WHERE id = ${existing.id}`;
              }
            } else {
              if (!existing || existing.state !== "active") {
                const [activeCount] = yield* sql<{ readonly n: number }>`
                  SELECT COUNT(*) AS n FROM t4_bot_sentinels
                  WHERE bot_thread_id = ${callerThreadId}
                    AND kind = 'alarm'
                    AND state = 'active'
                    AND sentinel_key != ${alarmKey}`;
                if ((activeCount?.n ?? 0) >= T4_BOT_MAX_ACTIVE_ALARMS) {
                  return yield* invalidRequest(
                    `Bot already has ${T4_BOT_MAX_ACTIVE_ALARMS} distinct active alarms. Reuse an existing alarmKey or cancel a stale alarm first.`,
                  );
                }
              }
              if (!existing) {
                yield* sql`INSERT INTO t4_bot_sentinels (
                  id, bot_thread_id, kind, sentinel_key, trust_level, state,
                  cursor_value, next_due_at, alarm_reason, created_at, updated_at
                ) VALUES (
                  ${newId}, ${callerThreadId}, 'alarm', ${alarmKey}, ${effectiveTrustLevel}, 'active',
                  ${input.cursorValue ?? null}, ${nextDueAt}, ${input.reason!}, ${nowIso}, ${nowIso}
                )`;
              } else {
                const nextCursor =
                  input.cursorValue !== undefined
                    ? input.cursorValue
                    : existing.trust_level === effectiveTrustLevel
                      ? existing.cursor_value
                      : null;
                yield* sql`UPDATE t4_bot_sentinels SET
                  trust_level = ${effectiveTrustLevel},
                  state = 'active',
                  cursor_value = ${nextCursor},
                  next_due_at = ${nextDueAt},
                  alarm_reason = ${input.reason!},
                  consecutive_failures = 0,
                  last_error = NULL,
                  updated_at = ${nowIso}
                WHERE id = ${existing.id}`;
              }
            }

            const [reloaded] = yield* sql<SentinelRow>`
              SELECT * FROM t4_bot_sentinels
              WHERE bot_thread_id = ${callerThreadId}
                AND kind = 'alarm'
                AND sentinel_key = ${alarmKey}`;
            return reloaded!;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    let note: string | undefined;
    if (input.cancel !== true) {
      const shell = yield* store
        .getThreadShell(callerThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      const hasRunningSubagents = (shell?.runningSubagentCount ?? 0) > 0;
      const activeWatches = hasRunningSubagents
        ? [{ ok: 1 }]
        : yield* sql<{ readonly ok: number }>`
            SELECT 1 AS ok WHERE EXISTS (
              SELECT 1 FROM t4_thread_tasks
              WHERE subscriber_thread_id = ${callerThreadId}
                AND state IN ('dispatching', 'working', 'blocked')
            ) OR EXISTS (
              SELECT 1 FROM t4_external_watches
              WHERE subscriber_thread_id = ${callerThreadId}
                AND state = 'active'
            ) LIMIT 1`.pipe(Effect.orElseSucceed(() => []));
      if (activeWatches.length > 0) {
        note =
          "Active delegated, peer, or CI tasks on this Bot already wake you automatically when they finish or block. Do not use alarms to poll task progress or broadcast periodic status; cancel this alarm unless it enforces a distinct time-based deadline.";
      }
    }

    yield* bus.notify;
    return {
      sentinel: mapSentinelRow(saved),
      ...(note !== undefined ? { note } : {}),
    } satisfies T4BotSetAlarmResult;
  });

  const submitInboxAsBot = Effect.fn("BotService.submitInboxAsBot")(function* (
    callerThreadId: ThreadId,
    activeRunId: RunId | null,
    input: T4BotSubmitInboxInput,
  ) {
    yield* validateMarkdownBudget("summaryMd", input.summaryMd, T4_BOT_INBOX_SUMMARY_MAX_BYTES);
    const options = input.options ?? [];
    if (input.level === "decision" && (options.length < 2 || options.length > 4)) {
      return yield* invalidRequest(
        'Decision cards (`level: "decision"`) require 2 to 4 explicit options.',
      );
    }
    if (options.length > 4) {
      return yield* invalidRequest("Inbox cards accept at most 4 options.");
    }
    const optionIds = new Set(options.map((opt) => opt.id));
    if (optionIds.size !== options.length) {
      return yield* invalidRequest("Inbox option ids must be distinct.");
    }

    const untrustedOrigin = yield* isUntrustedCaller({
      threadId: callerThreadId,
      activeRunId,
    });
    const sql = yield* getSql;
    const { botThreadId, resumeThreadId } = yield* resolveBotOwnerForCaller(sql, callerThreadId);
    const ownership = yield* resolveOwningThreadTaskRound({
      sql,
      targetThreadId: callerThreadId,
      isIsolatedTaskThread: resumeThreadId !== null,
      activeRunId,
    });
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const inboxId = T4BotInboxId.make(`inbox_${yield* random.uuidV4()}`);
    const optionsJson = yield* encodeInboxOptions(options).pipe(
      Effect.mapError(() => storageFailure()),
    );
    const snapshotFp = input.snapshotFingerprint ?? null;
    const dedupeKey = input.dedupeKey ?? null;
    const requiresPush = input.level !== "digest";

    const persisted = yield* lock.withLock(
      botThreadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* loadActiveBotRow(sql, botThreadId);
            let supersededCount = 0;
            if (dedupeKey !== null) {
              const openMatches = yield* sql<InboxRow>`
                SELECT * FROM t4_bot_inbox
                WHERE bot_thread_id = ${botThreadId}
                  AND dedupe_key = ${dedupeKey}
                  AND resolution_status = 'open'
                  AND COALESCE(resume_thread_id, '') = ${resumeThreadId ?? ""}
                  AND COALESCE(thread_task_id, '') = ${ownership.threadTaskId ?? ""}
                  AND COALESCE(thread_task_round, -1) = ${ownership.threadTaskRound ?? -1}
                ORDER BY created_at DESC`;
              const latestOpen = openMatches[0];
              if (
                latestOpen &&
                latestOpen.level === input.level &&
                latestOpen.title === input.title &&
                latestOpen.summary_md === input.summaryMd &&
                latestOpen.snapshot_fingerprint === snapshotFp &&
                latestOpen.options_json === optionsJson
              ) {
                return {
                  row: latestOpen,
                  botName: bot.name,
                  supersededCount: 0,
                  alreadyExisted: true,
                };
              }
              if (openMatches.length > 0) {
                yield* sql`UPDATE t4_bot_inbox SET
                  resolution_status = 'superseded',
                  next_delivery_at = NULL,
                  updated_at = ${nowIso}
                WHERE bot_thread_id = ${botThreadId}
                  AND dedupe_key = ${dedupeKey}
                  AND resolution_status = 'open'
                  AND COALESCE(resume_thread_id, '') = ${resumeThreadId ?? ""}
                  AND COALESCE(thread_task_id, '') = ${ownership.threadTaskId ?? ""}
                  AND COALESCE(thread_task_round, -1) = ${ownership.threadTaskRound ?? -1}`;
                supersededCount = openMatches.length;
              }
            }

            const initialDeliveryStatus = requiresPush ? "pending" : "delivered";
            const initialDeliveredAt = requiresPush ? null : nowIso;
            const initialNextDelivery = requiresPush ? nowIso : null;

            yield* sql`INSERT INTO t4_bot_inbox (
              id, bot_thread_id, resume_thread_id, origin_run_id, thread_task_id, thread_task_round,
              project_id, level, title, summary_md, options_json,
              snapshot_fingerprint, dedupe_key, untrusted_origin,
              delivery_status, delivery_attempts, next_delivery_at, delivered_at,
              resolution_status, resume_status, created_at, updated_at
            ) VALUES (
              ${inboxId}, ${botThreadId}, ${resumeThreadId}, ${ownership.originRunId},
              ${ownership.threadTaskId}, ${ownership.threadTaskRound},
              ${bot.project_id}, ${input.level},
              ${input.title}, ${input.summaryMd}, ${optionsJson},
              ${snapshotFp}, ${dedupeKey}, ${untrustedOrigin ? 1 : 0},
              ${initialDeliveryStatus}, 0, ${initialNextDelivery}, ${initialDeliveredAt},
              'open', 'none', ${nowIso}, ${nowIso}
            )`;

            const [inserted] = yield* sql<InboxRow>`
              SELECT * FROM t4_bot_inbox WHERE id = ${inboxId}`;
            return {
              row: inserted!,
              botName: bot.name,
              assignedProjectIds: decodeAssignedProjectIds(bot.assigned_project_ids_json),
              supersededCount,
              alreadyExisted: false,
            };
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    let finalItem = mapInboxRow(persisted.row);
    if (!persisted.alreadyExisted && requiresPush) {
      const outcome = yield* delivery.deliver(
        finalItem,
        persisted.botName,
        persisted.assignedProjectIds,
      );
      const afterMs = yield* Clock.currentTimeMillis;
      const afterIso = DateTime.formatIso(DateTime.makeUnsafe(afterMs));
      const updatedRows = yield* (
        outcome.delivered
          ? sql<InboxRow>`UPDATE t4_bot_inbox SET
              delivery_status = 'delivered',
              delivery_attempts = delivery_attempts + 1,
              delivery_error = NULL,
              next_delivery_at = NULL,
              delivered_at = ${afterIso},
              updated_at = ${afterIso}
            WHERE id = ${finalItem.id} AND delivery_status = 'pending'
            RETURNING *`
          : sql<InboxRow>`UPDATE t4_bot_inbox SET
              delivery_status = 'failed_retrying',
              delivery_attempts = delivery_attempts + 1,
              delivery_error = ${outcome.error ?? "Delivery receipt not confirmed."},
              next_delivery_at = ${nextInboxRetryAt(afterMs, 1)},
              updated_at = ${afterIso}
            WHERE id = ${finalItem.id} AND delivery_status = 'pending'
            RETURNING *`
      ).pipe(Effect.mapError(() => storageFailure()));
      if (updatedRows[0]) finalItem = mapInboxRow(updatedRows[0]);
    }

    yield* bus.notify;
    return {
      item: finalItem,
      supersededCount: persisted.supersededCount,
    } satisfies T4BotSubmitInboxResult;
  });

  const sentinelStatusAsBot = Effect.fn("BotService.sentinelStatusAsBot")(function* (
    callerThreadId: ThreadId,
    activeRunId: RunId | null,
    input: T4BotSentinelStatusInput,
  ) {
    const wantsMutation = input.cursorValue !== undefined || input.activeIncidentKey !== undefined;
    if (wantsMutation) {
      if (yield* isUntrustedCaller({ threadId: callerThreadId, activeRunId })) {
        return yield* new T4BotError({
          code: "capability_denied",
          message: untrustedIngressDenied("t4_bot_sentinel_status").message,
        });
      }
      if (!input.sentinelKey) {
        return yield* invalidRequest(
          "Pass sentinelKey when updating cursorValue or activeIncidentKey.",
        );
      }
      if (input.cursorValue != null) {
        yield* validateMarkdownBudget(
          "cursorValue",
          input.cursorValue,
          T4_BOT_SENTINEL_CURSOR_MAX_BYTES,
        );
      }
    }

    const sql = yield* getSql;
    const { botThreadId } = yield* resolveBotOwnerForCaller(sql, callerThreadId);
    if (wantsMutation && botThreadId !== callerThreadId) {
      return yield* invalidRequest("Only the Bot's main thread can change a sentinel cursor.");
    }
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const fallbackId = T4BotSentinelId.make(`sentinel_${yield* random.uuidV4()}`);

    const result = yield* lock.withLock(
      botThreadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* loadActiveBotRow(sql, botThreadId);
            if (wantsMutation && input.sentinelKey !== undefined) {
              const existing = yield* sql<SentinelRow>`
                SELECT * FROM t4_bot_sentinels
                WHERE bot_thread_id = ${botThreadId}
                  AND sentinel_key = ${input.sentinelKey}
                ORDER BY updated_at DESC`;
              if (existing.length === 0) {
                yield* sql`INSERT INTO t4_bot_sentinels (
                  id, bot_thread_id, kind, sentinel_key, trust_level, state,
                  cursor_value, active_incident_key, last_checked_at, created_at, updated_at
                ) VALUES (
                  ${fallbackId}, ${botThreadId}, 'scheduled_gate', ${input.sentinelKey},
                  'trusted', 'active',
                  ${input.cursorValue ?? null}, ${input.activeIncidentKey ?? null},
                  ${nowIso}, ${nowIso}, ${nowIso}
                )`;
              } else {
                const target = existing[0]!;
                const nextCursor =
                  input.cursorValue === undefined ? target.cursor_value : input.cursorValue;
                const nextIncident =
                  input.activeIncidentKey === undefined
                    ? target.active_incident_key
                    : input.activeIncidentKey;
                yield* sql`UPDATE t4_bot_sentinels SET
                  cursor_value = ${nextCursor},
                  active_incident_key = ${nextIncident},
                  updated_at = ${nowIso}
                WHERE id = ${target.id}`;
              }
            }

            const rows =
              input.sentinelKey === undefined
                ? yield* sql<SentinelRow>`
                    SELECT * FROM t4_bot_sentinels
                    WHERE bot_thread_id = ${botThreadId}
                    ORDER BY updated_at DESC`
                : yield* sql<SentinelRow>`
                    SELECT * FROM t4_bot_sentinels
                    WHERE bot_thread_id = ${botThreadId}
                      AND sentinel_key = ${input.sentinelKey}
                    ORDER BY updated_at DESC`;

            return {
              bot,
              rows,
            };
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    if (wantsMutation) yield* bus.notify;
    const mappedBot = mapBotRow(result.bot, nowMs);
    const activity = yield* readActivity(nowMs, botThreadId);
    const followUps = yield* sql<T4BotFollowUp>`
      SELECT source_key AS sourceKey, project_id AS projectId,bot_thread_id AS ownerThreadId,
        subject_thread_id AS subjectThreadId, due_at AS dueAt,next_review_at AS nextReviewAt,issue,
        evidence_at AS evidenceAt,queued,failures,checked_at AS checkedAt
      FROM t4_bot_follow_ups WHERE bot_thread_id=${botThreadId} AND closed_at IS NULL
      ORDER BY issue IS NULL, next_review_at, source_key LIMIT 40`.pipe(
      Effect.mapError(mapBotStorageError),
    );
    return {
      bot: {
        threadId: mappedBot.threadId,
        name: mappedBot.name,
        enabled: mappedBot.enabled,
        autonomyLevel: mappedBot.autonomyLevel,
        charterRev: mappedBot.charterRev,
        pinboardRev: mappedBot.pinboardRev,
        maxWakesPerHour: mappedBot.maxWakesPerHour,
        wakesLastHour: mappedBot.wakesLastHour,
        activity: activity.get(botThreadId)?.map((day) => ({ ...day, highlight: null })) ?? [],
      },
      sentinels: result.rows.map(mapSentinelRow),
      followUps,
    } satisfies T4BotSentinelStatusResult;
  });

  const recordNoUpdateAsBot = Effect.fn("BotService.recordNoUpdateAsBot")(function* (
    callerThreadId: ThreadId,
    activeRunId: RunId | null,
    input: T4BotNoUpdateInput,
  ) {
    const normalizedSummary = input.summary.replace(/\s+/gu, " ").trim().slice(0, 240);
    if (!normalizedSummary) {
      return yield* invalidRequest("Pass a non-empty summary for t4_bot_no_update.");
    }
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const freshId = T4BotQuietCheckId.make(`qchk_${yield* random.uuidV4()}`);

    const shell = yield* store
      .getThreadShell(callerThreadId)
      .pipe(Effect.orElseSucceed(() => null));
    const resolvedRunId = activeRunId ?? shell?.activeRunId ?? null;
    if (resolvedRunId === null) {
      return yield* invalidRequest("t4_bot_no_update requires an automated wake.");
    }
    const runRecords = yield* store
      .getThreadRecords(callerThreadId, ["runs", "turnItems", "messages"], {
        runIds: [resolvedRunId],
        turnItemRunIds: [resolvedRunId],
        messageRunIds: [resolvedRunId],
      })
      .pipe(Effect.orElseSucceed(() => ({ runs: [], turnItems: [], messages: [] })));
    const run = runRecords.runs[0];
    const promptMsg = runRecords.messages.find((msg) => msg.id === run?.userMessageId);
    if (
      !run ||
      !promptMsg ||
      run.output !== undefined ||
      runRecords.messages.some(
        (msg) =>
          msg.attachments.length > 0 ||
          (msg.id !== promptMsg.id && (msg.role === "user" || msg.createdBy === "user")),
      )
    ) {
      return yield* invalidRequest(
        "Cannot silence a missing wake, a user follow-up, attachments or structured output.",
      );
    }
    const userMessageId = promptMsg.id;
    let isSentinelWake = isBotCheck(promptMsg);
    if (!isSentinelWake && promptMsg.scheduledTaskId !== undefined) {
      const linked = yield* sql<{ readonly ok: number }>`
        SELECT 1 AS ok FROM t4_bot_sentinels
        WHERE bot_thread_id = ${callerThreadId}
          AND scheduled_task_id = ${promptMsg.scheduledTaskId}
        LIMIT 1`.pipe(Effect.orElseSucceed(() => []));
      isSentinelWake = linked.length > 0;
    }

    if (!isSentinelWake && !isSuccessfulBotTaskReturn(promptMsg, runRecords.turnItems)) {
      return yield* invalidRequest(
        "t4_bot_no_update only accepts a sentinel, alarm or successful task return. Answer user requests directly.",
      );
    }

    const callerUntrusted = yield* isUntrustedCaller({
      threadId: callerThreadId,
      activeRunId: resolvedRunId,
    });
    if (runRecords.turnItems.some((item) => blocksQuietBotReply(item, callerUntrusted))) {
      return yield* invalidRequest(
        "Cannot conclude silently via t4_bot_no_update in a run that encountered an error, failed command, submitted an inbox card, dispatched/delegated work, or scheduled an untrusted alarm.",
      );
    }

    const match = isSentinelWake ? WAKE_KEY_TAG_RE.exec(promptMsg.text) : null;
    const inferredSentinelKey = match?.[1]
      ? match[1]
          .replaceAll("&quot;", '"')
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&amp;", "&")
      : null;
    const sentinelKey = isSentinelWake ? input.sentinelKey?.trim() || inferredSentinelKey : null;

    const saved = yield* lock.withLock(
      callerThreadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            yield* loadActiveBotRow(sql, callerThreadId);
            const existingRows = yield* sql<QuietCheckRow>`
              SELECT * FROM t4_bot_quiet_checks
              WHERE bot_thread_id = ${callerThreadId}
                AND run_id = ${resolvedRunId}
              LIMIT 1`;
            const existing = existingRows[0];
            if (existing) {
              yield* sql`UPDATE t4_bot_quiet_checks SET
                summary = ${normalizedSummary},
                sentinel_key = ${sentinelKey ?? existing.sentinel_key},
                user_message_id = ${userMessageId}
              WHERE id = ${existing.id}`;
              const [updated] = yield* sql<QuietCheckRow>`
                SELECT * FROM t4_bot_quiet_checks WHERE id = ${existing.id}`;
              return updated!;
            }

            yield* sql`INSERT INTO t4_bot_quiet_checks (
              id, bot_thread_id, run_id, user_message_id, sentinel_key, summary, created_at
            ) VALUES (
              ${freshId}, ${callerThreadId}, ${resolvedRunId}, ${userMessageId},
              ${sentinelKey}, ${normalizedSummary}, ${nowIso}
            )`;
            yield* sql`DELETE FROM t4_bot_quiet_checks
              WHERE bot_thread_id = ${callerThreadId}
                AND id NOT IN (
                  SELECT id FROM t4_bot_quiet_checks
                  WHERE bot_thread_id = ${callerThreadId}
                  ORDER BY created_at DESC, id DESC
                  LIMIT ${T4_BOT_QUIET_CHECKS_HISTORY_LIMIT}
                )`;
            const [inserted] = yield* sql<QuietCheckRow>`
              SELECT * FROM t4_bot_quiet_checks WHERE id = ${freshId}`;
            return inserted!;
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );

    yield* bus.notify;
    return {
      quietCheck: mapQuietCheckRow(saved),
      next: "Quiet check recorded and run marked for silent folding. End your turn immediately with no further tool calls and no user-facing chat message.",
    } satisfies T4BotNoUpdateResult;
  });

  const isOnDutyBot = Effect.fn("BotService.isOnDutyBot")(function* (threadId: ThreadId) {
    const sqlOpt = yield* Effect.option(getSql);
    if (Option.isNone(sqlOpt)) return false;
    const rows = yield* sqlOpt.value<{ readonly ok: number }>`
      SELECT 1 AS ok FROM t4_bots WHERE thread_id = ${threadId} AND enabled = 1 LIMIT 1`.pipe(
      Effect.orElseSucceed(() => []),
    );
    return rows.length > 0;
  });

  const prepareBotTurn = Effect.fn("BotService.prepareBotTurn")(function* (input: {
    readonly threadId: ThreadId;
    readonly userMessageId: MessageId;
    readonly providerThreadId: ProviderThreadId;
    readonly nativeThreadId: string | undefined;
    readonly forceRedeliver: boolean;
    readonly isCompactionTurn?: boolean | undefined;
  }): Effect.fn.Return<PreparedBotTurn> {
    const noop: PreparedBotTurn = {
      contextText: "",
      clampRuntimeModeToApprovalRequired: false,
      untrustedIngress: false,
      markDelivered: () => Effect.void,
    };
    const sqlOpt = yield* Effect.option(getSql);
    if (Option.isNone(sqlOpt)) return noop;
    const sql = sqlOpt.value;

    const loadScopeProjects = Effect.fn("BotService.loadScopeProjects")(function* (
      assignedIds: ReadonlyArray<ProjectId>,
    ) {
      if (Option.isNone(projectStore)) return undefined;
      return (yield* Effect.forEach(
        assignedIds,
        (projectId) =>
          projectStore.value.get(projectId).pipe(Effect.orElseSucceed(() => Option.none())),
        { concurrency: 4 },
      )).flatMap((opt) =>
        Option.isSome(opt)
          ? [{ title: opt.value.title, workspaceRoot: opt.value.workspaceRoot }]
          : [],
      );
    });

    // Check both this thread and any ancestor Bot thread (for consult and delegated subagent clamping).
    const ownBot = yield* loadBotRow(sql, input.threadId).pipe(Effect.orElseSucceed(() => null));
    if (ownBot === null) {
      const shell = yield* store
        .getThreadShell(input.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell !== null && shell.tags?.includes(T4_BOT_CONSULT_THREAD_TAG)) {
        const parentBot =
          shell.lineage.relationshipToParent === "subagent" && shell.lineage.parentThreadId !== null
            ? yield* loadBotRow(sql, shell.lineage.parentThreadId).pipe(
                Effect.orElseSucceed(() => null),
              )
            : null;
        if (input.isCompactionTurn === true || parentBot === null || parentBot.enabled !== 1) {
          return {
            contextText: input.isCompactionTurn === true ? "" : formatT4BotConsultGuard(),
            clampRuntimeModeToApprovalRequired: true,
            forceReadOnlySandbox: true,
            untrustedIngress: false,
            markDelivered: () => Effect.void,
          };
        }
        const assignedIds = decodeAssignedProjectIds(parentBot.assigned_project_ids_json);
        const peerEnvironmentIds = decodePeerEnvironmentIds(parentBot.peer_environment_ids_json);
        const scopeProjects = yield* loadScopeProjects(assignedIds);
        const contextText = formatT4BotDutyInstructions({
          slug: isValidBotSlug(parentBot.slug)
            ? parentBot.slug
            : deriveDefaultBotSlug(parentBot.name, parentBot.thread_id),
          name: parentBot.name,
          ...(parentBot.role_subtitle ? { roleSubtitle: parentBot.role_subtitle } : {}),
          autonomyLevel: parentBot.autonomy_level,
          charterRev: parentBot.charter_rev,
          charterMd: parentBot.charter_md,
          pinboardRev: parentBot.pinboard_rev,
          pinboardMd: parentBot.pinboard_md,
          ...(assignedIds.length === 0
            ? { scopeProjects: [] }
            : scopeProjects !== undefined && scopeProjects.length > 0
              ? { scopeProjects }
              : {}),
          ...(peerEnvironmentIds.length > 0 ? { peerEnvironmentIds } : {}),
          readOnlyConsult: true,
        });
        return {
          contextText,
          clampRuntimeModeToApprovalRequired: true,
          forceReadOnlySandbox: true,
          untrustedIngress: false,
          markDelivered: () => Effect.void,
        };
      }
      if (shell !== null && shell.tags?.includes(T4_BOT_TASK_THREAD_TAG)) {
        const parentBot =
          shell.lineage.relationshipToParent === "subagent" && shell.lineage.parentThreadId !== null
            ? yield* loadBotRow(sql, shell.lineage.parentThreadId).pipe(
                Effect.orElseSucceed(() => null),
              )
            : null;
        const untrustedAncestor = yield* isUntrustedCaller({
          threadId: input.threadId,
          activeRunId: null,
        });
        const clampRuntimeModeToApprovalRequired =
          untrustedAncestor || (parentBot?.enabled === 1 && parentBot.autonomy_level === "observe");
        if (input.isCompactionTurn === true) {
          taskSessionDeliveries.delete(input.providerThreadId);
          return {
            ...noop,
            clampRuntimeModeToApprovalRequired,
            forceReadOnlySandbox: false,
            untrustedIngress: untrustedAncestor,
          };
        }
        if (parentBot === null || parentBot.enabled !== 1) {
          return {
            ...noop,
            clampRuntimeModeToApprovalRequired,
            forceReadOnlySandbox: false,
            untrustedIngress: untrustedAncestor,
          };
        }
        const prev = taskSessionDeliveries.get(input.providerThreadId);
        const nativeMatches =
          input.nativeThreadId === undefined ||
          prev?.nativeThreadId === undefined ||
          prev.nativeThreadId === input.nativeThreadId;
        if (
          !input.forceRedeliver &&
          prev !== undefined &&
          nativeMatches &&
          prev.charterRev === parentBot.charter_rev &&
          prev.pinboardRev === parentBot.pinboard_rev &&
          prev.autonomyLevel === parentBot.autonomy_level
        ) {
          return {
            contextText: untrustedAncestor ? formatT4BotUntrustedTurnGuard() : "",
            clampRuntimeModeToApprovalRequired,
            forceReadOnlySandbox: false,
            untrustedIngress: untrustedAncestor,
            markDelivered: () => Effect.void,
          };
        }
        const assignedIds = decodeAssignedProjectIds(parentBot.assigned_project_ids_json);
        const peerEnvironmentIds = decodePeerEnvironmentIds(parentBot.peer_environment_ids_json);
        const scopeProjects = yield* loadScopeProjects(assignedIds);
        const contextText = formatT4BotDutyInstructions({
          slug: isValidBotSlug(parentBot.slug)
            ? parentBot.slug
            : deriveDefaultBotSlug(parentBot.name, parentBot.thread_id),
          name: parentBot.name,
          ...(parentBot.role_subtitle ? { roleSubtitle: parentBot.role_subtitle } : {}),
          autonomyLevel: parentBot.autonomy_level,
          charterRev: parentBot.charter_rev,
          charterMd: parentBot.charter_md,
          pinboardRev: parentBot.pinboard_rev,
          pinboardMd: parentBot.pinboard_md,
          ...(assignedIds.length === 0
            ? { scopeProjects: [] }
            : scopeProjects !== undefined && scopeProjects.length > 0
              ? { scopeProjects }
              : {}),
          ...(peerEnvironmentIds.length > 0 ? { peerEnvironmentIds } : {}),
          ...(untrustedAncestor ? { untrustedIngress: true } : {}),
          isolatedTask: true,
        });
        const capturedCharterRev = parentBot.charter_rev;
        const capturedPinboardRev = parentBot.pinboard_rev;
        const capturedAutonomy = parentBot.autonomy_level;
        return {
          contextText,
          clampRuntimeModeToApprovalRequired,
          forceReadOnlySandbox: false,
          untrustedIngress: untrustedAncestor,
          markDelivered: (nativeThreadId) =>
            Effect.sync(() => {
              if (
                !taskSessionDeliveries.has(input.providerThreadId) &&
                taskSessionDeliveries.size >= MAX_TASK_SESSION_DELIVERIES
              ) {
                const oldest = taskSessionDeliveries.keys().next().value;
                if (oldest !== undefined) taskSessionDeliveries.delete(oldest);
              }
              taskSessionDeliveries.set(input.providerThreadId, {
                nativeThreadId: nativeThreadId ?? input.nativeThreadId,
                charterRev: capturedCharterRev,
                pinboardRev: capturedPinboardRev,
                autonomyLevel: capturedAutonomy,
              });
            }),
        };
      }
      const untrustedAncestor = yield* isUntrustedCaller({
        threadId: input.threadId,
        activeRunId: null,
      });
      return untrustedAncestor
        ? {
            ...noop,
            clampRuntimeModeToApprovalRequired: true,
            untrustedIngress: true,
          }
        : noop;
    }

    let untrustedIngress = isMessageUntrustedOnBot(ownBot, input.userMessageId);
    if (!untrustedIngress && input.userMessageId.startsWith("message:t4-bot-wake:")) {
      const msgRecords = yield* store
        .getThreadRecords(input.threadId, ["messages"], {
          messageIds: [input.userMessageId],
        })
        .pipe(Effect.orElseSucceed(() => ({ messages: [] })));
      untrustedIngress = isMessageUntrustedOnBot(
        ownBot,
        input.userMessageId,
        msgRecords.messages[0]?.text ?? null,
      );
    }
    const clampRuntimeModeToApprovalRequired =
      untrustedIngress || (ownBot.enabled === 1 && ownBot.autonomy_level === "observe");

    if (input.isCompactionTurn === true) {
      yield* lock
        .withLock(
          input.threadId,
          sql`UPDATE t4_bots SET
            delivered_provider_thread_id = NULL,
            delivered_at = NULL
          WHERE thread_id = ${input.threadId}`,
        )
        .pipe(Effect.ignore);
      return {
        ...noop,
        clampRuntimeModeToApprovalRequired,
        untrustedIngress,
      };
    }

    if (ownBot.enabled !== 1) {
      return {
        ...noop,
        clampRuntimeModeToApprovalRequired,
        untrustedIngress,
      };
    }

    let compactedSinceDelivery = false;
    if (ownBot.delivered_provider_thread_id !== null) {
      const botShell = yield* store
        .getThreadShell(input.threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (botShell?.latestRunId != null) {
        const latestItems = yield* store
          .getThreadRecords(input.threadId, ["turnItems"], {
            turnItemRunIds: [botShell.latestRunId],
          })
          .pipe(Effect.orElseSucceed(() => ({ turnItems: [] })));
        compactedSinceDelivery = latestItems.turnItems.some(
          (item) =>
            item.type === "compaction" &&
            item.status === "completed" &&
            (ownBot.delivered_at === null ||
              DateTime.formatIso(item.updatedAt) >= ownBot.delivered_at),
        );
      }
    }

    const nativeMatches =
      input.nativeThreadId === undefined ||
      ownBot.delivered_native_thread_id === null ||
      ownBot.delivered_native_thread_id === input.nativeThreadId;
    const alreadyDelivered =
      !input.forceRedeliver &&
      !compactedSinceDelivery &&
      ownBot.delivered_provider_thread_id === input.providerThreadId &&
      nativeMatches &&
      ownBot.delivered_charter_rev === ownBot.charter_rev &&
      ownBot.delivered_pinboard_rev === ownBot.pinboard_rev &&
      ownBot.delivered_autonomy_level === ownBot.autonomy_level;

    if (alreadyDelivered) {
      let contextText = untrustedIngress ? formatT4BotUntrustedTurnGuard() : "";
      if (!untrustedIngress) {
        const msgRecords = yield* store
          .getThreadRecords(input.threadId, ["messages"], {
            messageIds: [input.userMessageId],
          })
          .pipe(Effect.orElseSucceed(() => ({ messages: [] })));
        const promptMsg = msgRecords.messages[0];
        if (promptMsg && isTaskReturn(promptMsg)) {
          contextText = formatT4BotTaskReturnWakeHint();
        }
      }
      return {
        contextText,
        clampRuntimeModeToApprovalRequired,
        untrustedIngress,
        markDelivered: () => Effect.void,
      };
    }

    const assignedIds = decodeAssignedProjectIds(ownBot.assigned_project_ids_json);
    const peerEnvironmentIds = decodePeerEnvironmentIds(ownBot.peer_environment_ids_json);
    const scopeProjects = yield* loadScopeProjects(assignedIds);

    const contextText = formatT4BotDutyInstructions({
      slug: isValidBotSlug(ownBot.slug)
        ? ownBot.slug
        : deriveDefaultBotSlug(ownBot.name, ownBot.thread_id),
      name: ownBot.name,
      ...(ownBot.role_subtitle ? { roleSubtitle: ownBot.role_subtitle } : {}),
      autonomyLevel: ownBot.autonomy_level,
      charterRev: ownBot.charter_rev,
      charterMd: ownBot.charter_md,
      pinboardRev: ownBot.pinboard_rev,
      pinboardMd: ownBot.pinboard_md,
      ...(assignedIds.length === 0
        ? { scopeProjects: [] }
        : scopeProjects !== undefined && scopeProjects.length > 0
          ? { scopeProjects }
          : {}),
      ...(peerEnvironmentIds.length > 0 ? { peerEnvironmentIds } : {}),
      ...(untrustedIngress ? { untrustedIngress: true } : {}),
    });

    const capturedCharterRev = ownBot.charter_rev;
    const capturedPinboardRev = ownBot.pinboard_rev;
    const capturedAutonomy = ownBot.autonomy_level;
    const deliveredAtIso = DateTime.formatIso(yield* DateTime.now);

    const markDelivered = (nativeThreadId: string | undefined) =>
      lock
        .withLock(
          input.threadId,
          sql`UPDATE t4_bots SET
            delivered_provider_thread_id = ${input.providerThreadId},
            delivered_native_thread_id = ${nativeThreadId ?? input.nativeThreadId ?? null},
            delivered_charter_rev = ${capturedCharterRev},
            delivered_pinboard_rev = ${capturedPinboardRev},
            delivered_autonomy_level = ${capturedAutonomy},
            delivered_at = ${deliveredAtIso}
          WHERE thread_id = ${input.threadId}`,
        )
        .pipe(Effect.ignore);

    return {
      contextText,
      clampRuntimeModeToApprovalRequired,
      untrustedIngress,
      markDelivered,
    };
  });

  const reserveWakeSlot = Effect.fn("BotService.reserveWakeSlot")(function* (input: {
    readonly botThreadId: ThreadId;
    readonly messageId: MessageId;
    readonly sentinelId: string | null;
    readonly trustLevel: T4BotTrustLevel;
    readonly expectedBot?: BotRow;
  }) {
    const sql = yield* getSql;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const sevenDaysAgoIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - SEVEN_DAYS_MS));

    return yield* lock.withLock(
      input.botThreadId,
      sql
        .withTransaction(
          Effect.gen(function* () {
            const bot = yield* loadBotRow(sql, input.botThreadId);
            if (
              bot === null ||
              bot.enabled !== 1 ||
              (input.expectedBot &&
                (bot.project_id !== input.expectedBot.project_id ||
                  bot.assigned_project_ids_json !== input.expectedBot.assigned_project_ids_json ||
                  bot.autonomy_level !== input.expectedBot.autonomy_level ||
                  bot.charter_rev !== input.expectedBot.charter_rev))
            ) {
              return {
                allowed: false as const,
                retryAtIso: DateTime.formatIso(DateTime.makeUnsafe(nowMs + HOUR_MS)),
              };
            }
            const windowWakes = [...recentWakesInWindow(bot.recent_wakes_json, nowMs)].toSorted();
            if (windowWakes.length >= bot.max_wakes_per_hour) {
              const oldestMs = Date.parse(windowWakes[0]!);
              const retryAtMs = Number.isFinite(oldestMs)
                ? oldestMs + HOUR_MS + 1_000
                : nowMs + HOUR_MS;
              return {
                allowed: false as const,
                retryAtIso: DateTime.formatIso(DateTime.makeUnsafe(retryAtMs)),
              };
            }
            const nextWakes = [...windowWakes, nowIso].slice(-MAX_STORED_WAKE_TIMESTAMPS);
            const nextWakesJson = yield* encodeStringArray(nextWakes).pipe(
              Effect.mapError(() => storageFailure()),
            );

            let nextLineageJson = bot.untrusted_lineage_json;
            if (input.trustLevel === "untrusted_external") {
              const existingLineage = Option.getOrElse(
                decodeUntrustedLineage(bot.untrusted_lineage_json),
                () => [],
              ).filter((entry) => entry.createdAt >= sevenDaysAgoIso);
              const nextLineage = [
                ...existingLineage,
                {
                  messageId: input.messageId,
                  sentinelId: input.sentinelId,
                  createdAt: nowIso,
                },
              ].slice(-MAX_UNTRUSTED_LINEAGE_ENTRIES);
              nextLineageJson = yield* encodeUntrustedLineage(nextLineage).pipe(
                Effect.mapError(() => storageFailure()),
              );
            }

            yield* sql`UPDATE t4_bots SET
              recent_wakes_json = ${nextWakesJson},
              untrusted_lineage_json = ${nextLineageJson},
              updated_at = ${nowIso}
            WHERE thread_id = ${input.botThreadId}`;

            const release = lock.withLock(
              input.botThreadId,
              sql
                .withTransaction(
                  Effect.gen(function* () {
                    const current = yield* loadBotRow(sql, input.botThreadId);
                    if (!current) return;
                    const wakes = [...recentWakesInWindow(current.recent_wakes_json, nowMs)];
                    const index = wakes.lastIndexOf(nowIso);
                    if (index < 0) return;
                    wakes.splice(index, 1);
                    const lineage = decodeUntrustedLineage(current.untrusted_lineage_json);
                    const remaining = Option.isSome(lineage)
                      ? yield* encodeUntrustedLineage(
                          lineage.value.filter(
                            (entry) =>
                              entry.messageId !== input.messageId || entry.createdAt !== nowIso,
                          ),
                        )
                      : current.untrusted_lineage_json;
                    yield* sql`UPDATE t4_bots SET recent_wakes_json=${yield* encodeStringArray(wakes)},
                  untrusted_lineage_json=${remaining} WHERE thread_id=${input.botThreadId}`;
                  }),
                )
                .pipe(Effect.mapError(mapBotStorageError)),
            );
            return { allowed: true as const, release };
          }),
        )
        .pipe(Effect.mapError(mapBotStorageError)),
    );
  });

  const recordScheduledGateCheck = Effect.fn("BotService.recordScheduledGateCheck")(
    function* (input: {
      readonly botThreadId: ThreadId;
      readonly scheduledTaskId: string;
      readonly outcome: "passed" | "skipped" | { readonly error: string };
    }) {
      const sqlOpt = yield* Effect.option(getSql);
      if (Option.isNone(sqlOpt)) return;
      const sql = sqlOpt.value;
      const nowIso = DateTime.formatIso(yield* DateTime.now);
      const bot = yield* loadBotRow(sql, input.botThreadId).pipe(Effect.orElseSucceed(() => null));
      if (bot === null) return;

      const changed = yield* lock
        .withLock(
          input.botThreadId,
          Effect.gen(function* () {
            const rows = yield* sql<SentinelRow>`
            SELECT * FROM t4_bot_sentinels
            WHERE bot_thread_id = ${input.botThreadId}
              AND scheduled_task_id = ${input.scheduledTaskId}`;
            if (rows.length === 0) return false;
            if (input.outcome === "passed" || input.outcome === "skipped") {
              yield* sql`UPDATE t4_bot_sentinels SET
              last_checked_at = ${nowIso},
              consecutive_failures = 0,
              last_error = NULL,
              updated_at = ${nowIso}
            WHERE bot_thread_id = ${input.botThreadId}
              AND scheduled_task_id = ${input.scheduledTaskId}`;
            } else {
              yield* sql`UPDATE t4_bot_sentinels SET
              last_checked_at = ${nowIso},
              consecutive_failures = consecutive_failures + 1,
              last_error = ${input.outcome.error.slice(0, 500)},
              updated_at = ${nowIso}
            WHERE bot_thread_id = ${input.botThreadId}
              AND scheduled_task_id = ${input.scheduledTaskId}`;
            }
            return true;
          }),
        )
        .pipe(Effect.orElseSucceed(() => false));
      if (changed) yield* bus.notify;
    },
  );

  const recordScheduledWake = Effect.fn("BotService.recordScheduledWake")(function* (input: {
    readonly botThreadId: ThreadId;
    readonly scheduledTaskId: string;
    readonly messageId: MessageId;
    readonly isWebhook: boolean;
  }): Effect.fn.Return<boolean> {
    const sqlOpt = yield* Effect.option(getSql);
    if (Option.isNone(sqlOpt)) return !input.isWebhook;
    const sql = sqlOpt.value;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));
    const sevenDaysAgoIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs - SEVEN_DAYS_MS));

    const outcome = yield* lock
      .withLock(
        input.botThreadId,
        sql.withTransaction(
          Effect.gen(function* () {
            const bot = yield* loadBotRow(sql, input.botThreadId);
            if (bot === null) return "not_bot" as const;
            const sentinels = yield* sql<SentinelRow>`
              SELECT * FROM t4_bot_sentinels
              WHERE bot_thread_id = ${input.botThreadId}
                AND scheduled_task_id = ${input.scheduledTaskId}`;
            const matched = sentinels[0];
            if (matched) {
              yield* sql`UPDATE t4_bot_sentinels SET
                last_checked_at = ${nowIso},
                last_triggered_at = ${nowIso},
                consecutive_failures = 0,
                last_error = NULL,
                updated_at = ${nowIso}
              WHERE id = ${matched.id}`;
            }
            // Webhooks always carry untrusted external input, even when linked to a sentinel.
            const trustLevel: T4BotTrustLevel = input.isWebhook
              ? "untrusted_external"
              : matched
                ? matched.trust_level
                : "trusted";

            const windowWakes = [
              ...recentWakesInWindow(bot.recent_wakes_json, nowMs),
              nowIso,
            ].slice(-MAX_STORED_WAKE_TIMESTAMPS);
            const nextWakesJson = yield* encodeStringArray(windowWakes);
            let nextLineageJson = bot.untrusted_lineage_json;
            if (trustLevel === "untrusted_external") {
              const existingLineage = Option.getOrElse(
                decodeUntrustedLineage(bot.untrusted_lineage_json),
                () => [],
              ).filter((entry) => entry.createdAt >= sevenDaysAgoIso);
              nextLineageJson = yield* encodeUntrustedLineage(
                [
                  ...existingLineage,
                  {
                    messageId: input.messageId,
                    sentinelId: matched?.id ?? input.scheduledTaskId,
                    createdAt: nowIso,
                  },
                ].slice(-MAX_UNTRUSTED_LINEAGE_ENTRIES),
              );
            }
            yield* sql`UPDATE t4_bots SET
              recent_wakes_json = ${nextWakesJson},
              untrusted_lineage_json = ${nextLineageJson},
              updated_at = ${nowIso}
            WHERE thread_id = ${input.botThreadId}`;
            return "recorded" as const;
          }),
        ),
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("BotService.recordScheduledWake failed", {
            botThreadId: input.botThreadId,
            scheduledTaskId: input.scheduledTaskId,
            isWebhook: input.isWebhook,
            cause,
          }).pipe(Effect.as("failed" as const)),
        ),
      );
    if (outcome === "recorded") yield* bus.notify;
    return outcome !== "failed";
  });

  const hasOpenBotInboxHold = Effect.fnUntraced(
    function* (input: {
      readonly threadId: ThreadId;
      readonly runIds: ReadonlyArray<RunId>;
      readonly sinceIso: string;
    }) {
      const sql = yield* getSql;
      const runIds = input.runIds.length > 0 ? input.runIds : [""];
      const rows = yield* sql<{ readonly id: T4BotInboxId }>`
        SELECT id FROM t4_bot_inbox
        WHERE COALESCE(resume_thread_id, bot_thread_id) = ${input.threadId}
          AND (
            (resolution_status = 'open' AND level IN ('decision', 'question'))
            OR (resolution_status = 'answered' AND resume_status = 'pending')
          )
          AND (
            (${input.runIds.length > 0 ? 1 : 0} = 1 AND origin_run_id IN ${sql.in(runIds)})
            OR (origin_run_id IS NULL AND created_at >= ${input.sinceIso})
          )
        LIMIT 1
      `;
      return rows.length > 0;
    },
    Effect.orElseSucceed(() => false),
  );

  const botStateChanges: Stream.Stream<"updated"> = Stream.unwrap(
    bus.subscribe.pipe(Effect.map(Stream.fromSubscription)),
  );

  const turnHooks = yield* BotTurnHooks.BotTurnHooks;
  yield* turnHooks.register({
    // Keep the outcome of the previous run intact when T3 skips a later slot.
    recordSkippedSlot: Effect.fn("BotService.recordSkippedSlot")(
      function* ({
        taskId,
        slot,
        next,
      }: Parameters<BotTurnHooks.BotTurnHooksImpl["recordSkippedSlot"]>[0]) {
        const sql = yield* getSql;
        yield* sql`INSERT INTO t4_bot_skipped_slots(task_id,slot,next_run_at)
        SELECT ${taskId},${slot},${next} WHERE EXISTS (SELECT 1 FROM t4_bots WHERE enabled=1)
        ON CONFLICT(task_id) DO UPDATE SET slot=excluded.slot, next_run_at=excluded.next_run_at
          WHERE excluded.slot > t4_bot_skipped_slots.slot`;
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not record missed Bot schedule", { cause }),
      ),
    ),
    isOnDutyBot,
    prepareBotTurn,
    recordScheduledGateCheck,
    recordScheduledWake,
    hasOpenBotInboxHold,
    botStateChanges,
  });

  const listDirectory = Effect.fn("BotService.listDirectory")(function* (input: {
    readonly query?: string | undefined;
    readonly includePaused?: boolean | undefined;
    readonly callerProjectId?: ProjectId | null | undefined;
    readonly inboundLinked?: boolean | undefined;
    readonly inboundNonDirectRelay?: boolean | undefined;
  }): Effect.fn.Return<ReadonlyArray<T4BotDirectoryEntry>, T4BotError> {
    const sql = yield* getSql;
    const rows =
      yield* sql<BotRow>`SELECT * FROM t4_bots ORDER BY updated_at DESC, thread_id ASC`.pipe(
        Effect.mapError(() => storageFailure()),
      );
    const descriptor = Option.isSome(serverEnvironment)
      ? yield* serverEnvironment.value.getDescriptor
      : null;
    const environmentId = descriptor?.environmentId ?? EnvironmentId.make("local");
    const environmentLabel = descriptor?.label ?? "Local";
    const callerIsCompany =
      input.callerProjectId !== undefined && input.callerProjectId !== null
        ? (yield* realmGate.projectRealm(input.callerProjectId)) === "company"
        : null;
    const normalizedQuery = input.query ? normalizeBotLookupToken(input.query) : "";

    const projectTitleCache = new Map<ProjectId, string>();
    const loadProjectTitle = Effect.fn("BotService.loadProjectTitle")(function* (
      projectId: ProjectId,
    ) {
      const cached = projectTitleCache.get(projectId);
      if (cached !== undefined) return cached;
      if (Option.isNone(projectStore)) return projectId;
      const found = yield* projectStore.value
        .get(projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const title = Option.isSome(found) ? found.value.title : projectId;
      projectTitleCache.set(projectId, title);
      return title;
    });

    const entries: T4BotDirectoryEntry[] = [];
    for (const row of rows) {
      if (row.enabled !== 1 && input.includePaused !== true) continue;
      const assignedIds = decodeAssignedProjectIds(row.assigned_project_ids_json);
      const checkedProjectIds = new Set<ProjectId>([row.project_id, ...assignedIds]);
      let botIsCompany = false;
      for (const pid of checkedProjectIds) {
        if ((yield* realmGate.projectRealm(pid)) === "company") {
          botIsCompany = true;
          break;
        }
      }
      if ((input.inboundLinked === true || input.inboundNonDirectRelay === true) && botIsCompany) {
        continue;
      }
      if (callerIsCompany !== null && botIsCompany !== callerIsCompany) continue;

      const slug = isValidBotSlug(row.slug)
        ? row.slug
        : deriveDefaultBotSlug(row.name, row.thread_id);
      let scopeSummary = "Global";
      if (assignedIds.length === 1) {
        scopeSummary = yield* loadProjectTitle(assignedIds[0]!);
      } else if (assignedIds.length > 1) {
        const firstTitle = yield* loadProjectTitle(assignedIds[0]!);
        scopeSummary = `${firstTitle} +${assignedIds.length - 1}`;
      }

      if (normalizedQuery.length > 0) {
        const haystack =
          `${slug} ${row.name} ${row.short_name ?? ""} ${row.role_subtitle ?? ""} ${scopeSummary} ${environmentLabel}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) continue;
      }

      entries.push({
        environmentId,
        environmentLabel,
        threadId: row.thread_id,
        slug,
        name: row.name,
        shortName: row.short_name,
        roleSubtitle: row.role_subtitle ?? "",
        autonomyLevel: row.autonomy_level,
        enabled: row.enabled === 1,
        pinboardRev: row.pinboard_rev,
        scopeSummary,
      });
    }
    return entries;
  });

  const resolveConsultTarget = Effect.fn("BotService.resolveConsultTarget")(function* (input: {
    readonly target: string;
    readonly callerRootThreadId?: ThreadId | null | undefined;
    readonly callerProjectId?: ProjectId | null | undefined;
    readonly inboundLinked?: boolean | undefined;
    readonly inboundNonDirectRelay?: boolean | undefined;
  }): Effect.fn.Return<Option.Option<ResolvedLocalBotConsultTarget>, T4BotError> {
    const sql = yield* getSql;
    const rows =
      yield* sql<BotRow>`SELECT * FROM t4_bots ORDER BY updated_at DESC, thread_id ASC`.pipe(
        Effect.mapError(() => storageFailure()),
      );
    const descriptor = Option.isSome(serverEnvironment)
      ? yield* serverEnvironment.value.getDescriptor
      : null;
    const environmentId = descriptor?.environmentId ?? EnvironmentId.make("local");
    const environmentLabel = descriptor?.label ?? "Local";
    const callerIsCompany =
      input.callerProjectId !== undefined && input.callerProjectId !== null
        ? (yield* realmGate.projectRealm(input.callerProjectId)) === "company"
        : null;

    type MappedTarget = ResolvedLocalBotConsultTarget & {
      readonly enabled: boolean;
      readonly botIsCompany: boolean;
    };
    const allMapped: MappedTarget[] = [];
    for (const row of rows) {
      const assignedIds = decodeAssignedProjectIds(row.assigned_project_ids_json);
      const checkedProjectIds = new Set<ProjectId>([row.project_id, ...assignedIds]);
      let botIsCompany = false;
      for (const pid of checkedProjectIds) {
        if ((yield* realmGate.projectRealm(pid)) === "company") {
          botIsCompany = true;
          break;
        }
      }
      const slug = isValidBotSlug(row.slug)
        ? row.slug
        : deriveDefaultBotSlug(row.name, row.thread_id);
      allMapped.push({
        environmentId,
        environmentLabel,
        threadId: row.thread_id,
        projectId: row.project_id,
        slug,
        name: row.name,
        roleSubtitle: row.role_subtitle ?? "",
        charterRev: row.charter_rev,
        pinboardRev: row.pinboard_rev,
        autonomyLevel: row.autonomy_level,
        enabled: row.enabled === 1,
        botIsCompany,
      });
    }

    const allowedActive = allMapped.filter(
      (candidate) =>
        candidate.enabled &&
        !(
          (input.inboundLinked === true || input.inboundNonDirectRelay === true) &&
          candidate.botIsCompany
        ) &&
        (callerIsCompany === null || candidate.botIsCompany === callerIsCompany),
    );

    const resolution = resolveBotTarget(allowedActive, input.target);
    if (resolution._tag === "ambiguous") {
      return yield* invalidRequest(
        `Ambiguous Specialist Bot target '${input.target}'. Disambiguate with @slug or threadId: ${resolution.candidates.map((c) => `@${c.slug} (${c.threadId})`).join(", ")}`,
      );
    }
    if (resolution._tag === "resolved") {
      if (
        input.callerRootThreadId != null &&
        resolution.candidate.threadId === input.callerRootThreadId
      ) {
        return yield* invalidRequest(
          `Specialist Bot @${resolution.candidate.slug} cannot consult itself.`,
        );
      }
      const { enabled: _enabled, botIsCompany: _botIsCompany, ...target } = resolution.candidate;
      return Option.some(target);
    }

    const unrestricted = resolveBotTarget(allMapped, input.target, { includePaused: true });
    if (unrestricted._tag === "resolved") {
      if (!unrestricted.candidate.enabled) {
        return yield* new T4BotError({
          code: "capability_denied",
          message: `Specialist Bot @${unrestricted.candidate.slug} (${unrestricted.candidate.name}) is currently paused.`,
        });
      }
      return yield* new T4BotError({
        code: "capability_denied",
        message:
          "Blocked by company RealmGate: cannot consult across company-isolated and personal realms or access company Bots from another machine.",
      });
    }
    return Option.none();
  });

  const service = BotService.of({
    getBot,
    listDirectory,
    resolveConsultTarget,
    getSnapshot,
    subscribe,
    subscribeReceivedTasks,
    upsertBot,
    demoteBot,
    undoPinboard,
    schedule,
    runCheck,
    testCheck,
    upsertSentinel,
    removeSentinel,
    respondInbox,
    ackInboxDelivery,
    updatePinboardAsBot,
    setAlarmAsBot,
    submitInboxAsBot,
    sentinelStatusAsBot,
    recordNoUpdateAsBot,
    isOnDutyBot,
    prepareBotTurn,
    setThreadArchiveState,
    reconcileArchivedBots,
    recordScheduledGateCheck,
    recordScheduledWake,
    recoverPendingInboxResumes,
    expireStaleInboxCards,
    reserveWakeSlot,
  });

  return { service, guard };
});

export const layer = Layer.unwrap(
  Effect.map(make, ({ service, guard }) =>
    Layer.merge(Layer.succeed(BotService, service), Layer.succeed(UntrustedIngressGuard, guard)),
  ),
);
