import { scopedThreadKey } from "../environment/scoped.ts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { mSource } from "gt-i18n";
import { scopeRequiredError } from "../rpc/client.ts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { clientRpcRequiredScopes } from "@t3tools/contracts/clientRpcPermissions";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import {
  T4BotEvent,
  T4BotUpsertResult,
  T4BotInboxId,
  T4BotQuietCheckId,
  T4BotSentinelId,
  type T4Bot,
  type T4BotInboxItem,
  type T4BotSentinel,
} from "@t3tools/contracts/t4/bot";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "@effect/vitest";

import {
  aggregateProactiveBotsAcrossEnvironments,
  applyBotEventForEnvironment,
  botActivityResult,
  botActivityTarget,
  botActivityState,
  indexBotActivity,
  receivedTaskGroup,
  receivedTaskSenderKey,
  receivedTaskState,
  indexBotWork,
  withoutBotRoots,
  matchesBotSearch,
  botDutyStatus,
  quietCheckSourceLabel,
  summarizeBotActiveBackgroundTasks,
  botStatusLabel,
  botRenameInput,
  isBotRootThread,
  observeBotRegistry,
  botReportRecords,
  botWorkSummary,
  botFollowUpDraft,
  latestBotReceipt,
  botReceiptDetail,
  botInboxPage,
  botInboxAnswer,
  botInboxCopyText,
  botDeadline,
  botHomeRows,
  botHireRetryThread,
  botSummarySpans,
  compareBotDuty,
  botContextRelevanceRank,
  botMatchesScopedProjectFilter,
  collectBotDispatchedTasks,
  collectQuietBotRunAndMessageIds,
  deriveBotMonogram,
  EMPTY_PROACTIVE_BOTS_STATE,
  foldQuietBotTimelineEntries,
  formatBotMachineBadge,
  formatBotScopeSummary,
  resolveBotReachableEnvironmentIds,
} from "./proactiveBots.ts";
import {
  formatBotPlaybookDefaultName,
  formatBotPlaybookDefaultSubtitle,
  formatBotPlaybookLabel,
  recommendBotPlaybookId,
  T4_BOT_PLAYBOOKS,
} from "./proactiveBotPlaybooks.ts";

const decodeUpsert = Schema.decodeUnknownSync(T4BotUpsertResult);
const decodeEvent = Schema.decodeUnknownSync(T4BotEvent);
const isUpsert = Schema.is(T4BotUpsertResult);

const makeBot = (
  threadId: string,
  name: string,
  enabled = true,
  assignedProjectIds: ReadonlyArray<ProjectId> = [ProjectId.make("proj-1")],
  peerEnvironmentIds: ReadonlyArray<EnvironmentId> = [],
): T4Bot => ({
  threadId: ThreadId.make(threadId),
  projectId: ProjectId.make("proj-1"),
  assignedProjectIds: [...assignedProjectIds],
  peerEnvironmentIds: [...peerEnvironmentIds],
  slug: threadId.replace(/[^a-z0-9_-]/gi, "-").toLowerCase(),
  name,
  roleSubtitle: "",
  avatarText: null,
  avatarColor: "blue",
  enabled,
  autonomyLevel: "autonomous",
  charterMd: "Charter",
  pinboardMd: "Pinboard",
  pinboardHistory: [],
  maxWakesPerHour: 6,
  wakesLastHour: 1,
  charterRev: 1,
  pinboardRev: 1,
  createdAt: "2026-12-21T08:00:00.000Z",
  updatedAt: "2026-12-21T08:05:00.000Z",
});

const makeSentinel = (
  id: string,
  botThreadId: string,
  overrides: Partial<T4BotSentinel> = {},
): T4BotSentinel => ({
  id: T4BotSentinelId.make(id),
  botThreadId: ThreadId.make(botThreadId),
  kind: "scheduled_gate",
  sentinelKey: "upstream-main",
  scheduledTaskId: null,
  trustLevel: "trusted",
  state: "active",
  gateCommand: "git ls-remote upstream refs/heads/main",
  intervalSeconds: 300,
  cursorValue: "9a07b1",
  activeIncidentKey: null,
  consecutiveFailures: 0,
  lastError: null,
  lastCheckedAt: "2026-12-21T08:10:00.000Z",
  lastTriggeredAt: null,
  nextDueAt: "2026-12-21T08:15:00.000Z",
  alarmReason: null,
  createdAt: "2026-12-21T08:00:00.000Z",
  updatedAt: "2026-12-21T08:10:00.000Z",
  ...overrides,
});

const makeInbox = (
  id: string,
  botThreadId: string,
  overrides: Partial<T4BotInboxItem> = {},
): T4BotInboxItem => ({
  id: T4BotInboxId.make(id),
  botThreadId: ThreadId.make(botThreadId),
  projectId: ProjectId.make("proj-1"),
  level: "decision",
  title: "Ship release?",
  summaryMd: "All checks green.",
  options: [
    { id: "ship", label: "Ship" },
    { id: "hold", label: "Hold" },
  ],
  snapshotFingerprint: "main@9a07b1",
  dedupeKey: "release",
  untrustedOrigin: false,
  deliveryStatus: "delivered",
  deliveryAttempts: 1,
  deliveryError: null,
  nextDeliveryAt: null,
  deliveredAt: "2026-12-21T08:10:00.000Z",
  resolutionStatus: "open",
  selectedOptionId: null,
  answerNote: null,
  answeredAt: null,
  createdAt: "2026-12-21T08:10:00.000Z",
  updatedAt: "2026-12-21T08:10:00.000Z",
  ...overrides,
});

describe("proactiveBots client-runtime aggregation", () => {
  it("keeps a focused decision through reordering and submits only visible, valid answers", () => {
    const digest = makeInbox("digest", "bot", { level: "digest" });
    const a = makeInbox("a", "bot");
    const b = makeInbox("b", "bot", { options: [] });
    expect(botInboxPage([digest, b, a], a.id)).toMatchObject({
      item: a,
      position: 2,
      count: 2,
      previous: b.id,
      next: undefined,
    });
    expect(botInboxPage([digest, b], a.id).item).toBe(b);
    expect(botInboxPage([digest], null).item).toBeUndefined();
    expect(botInboxAnswer(a, {})).toBeNull();
    expect(botInboxAnswer(a, { choice: "removed" })).toBeNull();
    expect(botInboxAnswer(a, { choice: "hold", note: "draft", showNote: false })).toEqual({
      inboxId: a.id,
      selectedOptionId: "hold",
    });
    expect(botInboxAnswer(b, { note: "  Review first  ", showNote: true })).toEqual({
      inboxId: b.id,
      selectedOptionId: null,
      answerNote: "Review first",
    });
    expect(botInboxCopyText(a)).toBe("Ship release?\n\nAll checks green.\n\n- Ship\n- Hold");
  });

  it.effect(
    "retains the previous Bot list on a transient read error, replaces it after recovery and stops on denied access",
    () =>
      Effect.gen(function* () {
        let reads = 0;
        const snapshot = (name: string): T4BotEvent => ({
          type: "snapshot",
          snapshot: { bots: [makeBot("bot", name)], inbox: [], sentinels: [] },
        });
        const source = Stream.suspend(() =>
          ++reads === 1
            ? Stream.concat(Stream.succeed(snapshot("First")), Stream.fail("busy"))
            : Stream.succeed(snapshot("Fresh")),
        );
        const fiber = yield* observeBotRegistry(source).pipe(Stream.runCollect, Effect.forkChild);
        yield* TestClock.adjust("15 seconds");
        const states = yield* Fiber.join(fiber);
        expect(
          states.map((state) => [
            state.botsByThreadId.get(ThreadId.make("bot"))?.name,
            !!state.retrying,
          ]),
        ).toEqual([
          ["First", false],
          ["First", true],
          ["Fresh", false],
        ]);
        expect(reads).toBe(2);
        const denied = scopeRequiredError(AuthOrchestrationOperateScope);
        const failure = yield* observeBotRegistry(Stream.fail(denied)).pipe(
          Stream.runCollect,
          Effect.flip,
        );
        expect(failure).toBe(denied);
      }).pipe(Effect.provide(TestClock.layer())),
  );

  it("keeps deferred decisions out of badge counts until restored and keeps answered receipts", () => {
    const bot = makeBot("bot", "Review");
    const postponed = makeInbox("later", "bot", { snoozedUntil: "2026-12-22T09:00:00.000Z" });
    const answered = makeInbox("done", "bot", {
      resolutionStatus: "answered",
      resumeStatus: "dispatched",
      resumedRunStatus: "completed",
    });
    const snapshot = { bots: [bot], inbox: [postponed, answered], sentinels: [] };
    const state = applyBotEventForEnvironment(EMPTY_PROACTIVE_BOTS_STATE, {
      type: "snapshot",
      snapshot,
    });
    expect(state.openInbox).toHaveLength(0);
    expect(state.receipts).toHaveLength(2);
    const next = applyBotEventForEnvironment(state, {
      type: "snapshot",
      snapshot: { ...snapshot, inbox: [{ ...postponed, snoozedUntil: null }, answered] },
    });
    expect(next.openInbox.map((item) => item.id)).toEqual(["later"]);
    expect(latestBotReceipt(next, bot.threadId)).toEqual(answered);
    expect(botReceiptDetail(answered, mSource, "en")).toContain("Completed");
    expect(next.receipts.map((item) => item.id)).toEqual(["done"]);
    const now = DateTime.makeUnsafe("2026-12-31T22:30:00.000Z");
    expect(botDeadline("hour", now)).toBe("2026-12-31T23:30:00.000Z");
    const morning = DateTime.setZone(
      DateTime.makeUnsafe(botDeadline("morning", now)),
      DateTime.zoneMakeLocal(),
    );
    expect(DateTime.toParts(morning)).toMatchObject({ hour: 9, minute: 0 });
  });

  it("retries activation only for the same draft on the same host and project", () => {
    const target = {
      environmentId: EnvironmentId.make("a"),
      projectId: ProjectId.make("project"),
      title: "Maintainer",
    };
    const pending = { ...target, threadId: ThreadId.make("pending") };
    expect(botHireRetryThread(null, target)).toBeNull();
    expect(botHireRetryThread(pending, target)).toBe(pending.threadId);
    expect(
      botHireRetryThread(pending, { ...target, environmentId: EnvironmentId.make("b") }),
    ).toBeNull();
    expect(
      botHireRetryThread(pending, { ...target, projectId: ProjectId.make("other") }),
    ).toBeNull();
    expect(botHireRetryThread(pending, { ...target, title: "Reviewer" })).toBeNull();
  });

  it("retains older hosts' bots without handles in both creation replies and mixed subscriptions", () => {
    const old = makeBot("old", "Maintainer");
    const legacy = Object.fromEntries(Object.entries(old).filter(([key]) => key !== "slug"));
    const current = makeBot("new", "Reviewer");
    const result = decodeUpsert({ bot: legacy });
    expect(result.bot.slug).toBeUndefined();
    const event = decodeEvent({
      type: "snapshot",
      snapshot: { bots: [legacy, current], sentinels: [], inbox: [] },
    });
    const state = applyBotEventForEnvironment(EMPTY_PROACTIVE_BOTS_STATE, event);
    expect(state.botsByThreadId.get(old.threadId)?.name).toBe(old.name);
    expect(state.botsByThreadId.get(current.threadId)?.slug).toBe(current.slug);
    expect(isUpsert({ bot: { ...legacy, slug: "invalid handle" } })).toBe(false);
  });

  it("keeps a decision summary inline and preserves literal commands", () => {
    expect(botSummarySpans("**Passed** `test_name`")).toEqual([
      { text: "Passed", marks: ["bold"], start: 0 },
      { text: " ", marks: [], start: 6 },
      { text: "test_name", marks: ["code"], start: 7 },
    ]);
  });

  it("shows live work before newer quiet checks and selects only the next enabled timer", () => {
    const bot = makeBot("assistant", "Assistant");
    const model = {
      bot,
      tasks: [{ title: "Review changes", status: "working", updatedAt: bot.createdAt }] as const,
      checks: [{ summary: "Build passed", createdAt: "2026-12-21T08:11:00.000Z" }],
      sentinels: [
        makeSentinel("paused", bot.threadId, { state: "paused", nextDueAt: bot.createdAt }),
        makeSentinel("webhook", bot.threadId, { kind: "webhook", nextDueAt: bot.createdAt }),
        makeSentinel("later", bot.threadId),
        makeSentinel("earlier", bot.threadId, {
          kind: "alarm",
          alarmReason: "Follow up",
          nextDueAt: "2026-12-21T08:12:00.000Z",
        }),
      ],
    };
    expect(botHomeRows(model)).toMatchObject([
      { tab: "tasks", detail: "Review changes" },
      { tab: "checks", detail: "Follow up", timestamp: "2026-12-21T08:12:00.000Z" },
    ]);
    expect(botHomeRows({ ...model, tasks: [], compact: true })).toMatchObject([
      { detail: "Build passed" },
    ]);
    expect(botHomeRows({ ...model, bot: { ...bot, enabled: false } })[1]).not.toHaveProperty(
      "timestamp",
    );
    expect(
      botHomeRows({
        ...model,
        compact: true,
        sentinels: [makeSentinel("retry", bot.threadId, { consecutiveFailures: 2 })],
      }),
    ).toMatchObject([{ tab: "checks", attention: true }]);
    expect(
      botHomeRows({ bot, checks: [], tasks: [], sentinels: [] }).map((row) => row.tab),
    ).toEqual(["instructions", "checks"]);
  });

  it("credits the receiving Bot for its isolated task and keeps only one root in the correct environment", () => {
    const bot = makeBot("receiver", "Owner");
    const home = EnvironmentId.make("a");
    const work = EnvironmentId.make("b");
    const root = { environmentId: home, id: bot.threadId };
    const task = {
      ...root,
      id: ThreadId.make("worker"),
      title: "Task",
      tags: ["t4:bot-task"],
      lineage: {
        relationshipToParent: "subagent",
        rootThreadId: bot.threadId,
        parentThreadId: bot.threadId,
      },
      archivedAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
      runtime: null,
      remoteWorking: true,
      latestRun: null,
      updatedAt: bot.updatedAt,
    } as const;
    const key = scopedThreadKey({ environmentId: home, threadId: bot.threadId });
    const activity = (taskShell: Parameters<typeof indexBotWork>[0][number]) =>
      indexBotWork([taskShell]).get(key);
    const lineage = {
      rootThreadId: bot.threadId,
      parentThreadId: null,
      relationshipToParent: null,
    };
    expect(isBotRootThread({ lineage })).toBe(true);
    expect(isBotRootThread(task)).toBe(false);
    expect(isBotRootThread({ lineage: { ...lineage, workflowStep: true } })).toBe(false);
    expect(botRenameInput(bot, "  Reviewer  ")).toEqual({
      threadId: bot.threadId,
      name: "Reviewer",
      expectedCharterRev: bot.charterRev,
    });
    expect(botDutyStatus(bot, 0, activity(task))).toBe("working");
    expect(activity({ ...task, blockedOnThreadWait: true })).toBe("waiting");
    const grandchild = {
      ...task,
      id: ThreadId.make("grandchild"),
      tags: [],
      hasPendingApprovals: true,
      lineage: { ...task.lineage, parentThreadId: task.id },
    };
    const parked = { ...task, blockedOnThreadWait: true };
    expect(indexBotWork([parked, grandchild]).get(key)).toBe("waiting");
    expect(indexBotWork([{ ...grandchild, hasPendingApprovals: false }, parked]).get(key)).toBe(
      "working",
    );
    expect(indexBotWork([{ ...grandchild, environmentId: work }, task]).get(key)).toBe("working");
    expect(botDutyStatus(bot, 0, activity({ ...task, hasPendingApprovals: true }))).toBe("waiting");
    expect(botDutyStatus(bot, 0, activity({ ...task, remoteWorking: false }))).toBe("armed");
    const busy = botDutyStatus(bot, 1, activity(task));
    expect(busy).toBe("working");
    expect(botStatusLabel(busy, mSource, 1)).toBe("Working / Needs decision");
    expect(botDutyStatus(bot, 1, activity(parked))).toBe("decision");
    expect(botDutyStatus({ ...bot, enabled: false }, 0, activity(task))).toBe("paused");
    expect(activity({ ...task, environmentId: work })).toBeUndefined();
    expect(activity({ ...task, tags: ["t4:bot-consult"] })).toBeUndefined();
    expect(activity({ ...task, archivedAt: bot.updatedAt })).toBeUndefined();
    const other = { ...root, environmentId: work };
    const list = [root, other, task];
    expect(withoutBotRoots(list, new Set([key]))).toEqual([other, task]);
    expect(withoutBotRoots(list, new Set())).toBe(list);
  });

  it("counts a multi-device specialist only on the host selected in Usage", () => {
    const first = EnvironmentId.make("first");
    const second = EnvironmentId.make("second");
    const multi = {
      environmentId: first,
      reachableEnvironmentIds: [first, second],
      dutyStatus: "armed",
      urgentInbox: [],
    } as const;
    const local = {
      environmentId: second,
      reachableEnvironmentIds: [second],
      dutyStatus: "decision",
      urgentInbox: [makeInbox("decision", "local")],
    } as const;
    const records = [multi, local];
    expect(botReportRecords(records, [])).toEqual([]);
    expect(botReportRecords(records, [{ environmentId: second }])).toEqual([local]);
    expect(
      botReportRecords(records, [{ environmentId: first }, { environmentId: second }]),
    ).toEqual([local, multi]);
  });

  it("keeps decisions above working Bots and searches duplicate names by handle, host and scope", () => {
    const a = {
      bot: { ...makeBot("docs", "Reviewer", false), shortName: "校对" },
      environmentId: EnvironmentId.make("work"),
      environmentLabel: "Work",
      extraEnvironmentLabels: ["Tablet"],
    };
    const b = { ...a, bot: makeBot("build", "Reviewer") };
    expect(matchesBotSearch(a, "校对", () => "Notes")).toBe(true);
    expect(matchesBotSearch(a, " @DOCS ", () => "Notes")).toBe(true);
    expect(matchesBotSearch(b, "@docs", () => "Notes")).toBe(false);
    expect(matchesBotSearch(a, "tablet", () => "Notes")).toBe(true);
    expect(matchesBotSearch(a, "notes", () => "Notes")).toBe(true);
    const row = (bot: T4Bot, working: boolean, urgentInbox: T4BotInboxItem[] = []) => ({
      dutyStatus: botDutyStatus(bot, urgentInbox.length, working),
      urgentInbox,
    });
    const working = row(b.bot, true);
    const pending = row(a.bot, false, [makeInbox("first", a.bot.threadId)]);
    const both = row(b.bot, true, [makeInbox("second", b.bot.threadId)]);
    const idle = row(b.bot, false);
    const paused = row(a.bot, false);
    expect([paused, working, pending, idle, both].sort(compareBotDuty)).toEqual([
      pending,
      both,
      working,
      idle,
      paused,
    ]);
  });

  it("keeps grouped Bot calls by the following message on both clients, with unfinished groups at the tail", () => {
    const id = TurnItemId.make("invoke");
    const threadId = ThreadId.make("requester");
    const row = {
      position: 1,
      visibility: "local",
      sourceThreadId: threadId,
      sourceItemId: id,
      item: {
        id,
        threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        type: "dynamic_tool",
        toolName: "mcp__t3_code__t4_bot_ask",
        input: {},
        startedAt: null,
        completedAt: null,
        updatedAt: DateTime.makeUnsafe(0),
      },
    } as const;
    const activity = { projectedItem: row };
    const expired = {
      projectedItem: { ...row, item: { ...row.item, outputExpired: true as const } },
    };
    for (const index of [
      indexBotActivity([
        { kind: "work", id: "a", entry: activity },
        { kind: "message", id: "answer" },
        { kind: "work", id: "b", entry: expired },
      ]),
      indexBotActivity([
        { type: "activity-group", id: "group", activities: [activity, expired] },
        { type: "message", id: "answer" },
      ]),
    ]) {
      expect(index.before.get("answer")).toEqual([row]);
      expect(index.tail).toEqual([]);
    }
    expect(indexBotActivity([{ kind: "work", id: "last", entry: activity }]).tail).toEqual([row]);
  });

  it("keeps incoming rounds in both timelines, including a specialist with no main messages", () => {
    const tasks = [1, 2, 3, 4].map((n) => ({
      taskThreadId: ThreadId.make("task-child"),
      senderTitle: "Reviewer",
      senderThreadId: ThreadId.make("source"),
      senderEnvironmentId: EnvironmentId.make("remote"),
      messageId: MessageId.make("request-" + n),
      runId: RunId.make("run-" + n),
      preview: "Check " + n,
      status: "completed" as const,
      createdAt: `2026-01-01T00:00:0${n}.000Z`,
    }));
    const anchor = { id: "reply", createdAt: "2026-01-01T00:00:02.500Z" };
    for (const entry of [
      { ...anchor, kind: "message" },
      { ...anchor, type: "message" },
    ]) {
      const index = indexBotActivity([entry], tasks);
      expect(index.before.get(anchor.id)).toEqual([{ received: tasks.slice(0, 2) }]);
      expect(index.tail).toEqual([{ received: tasks.slice(2) }]);
    }
    expect(indexBotActivity([], tasks).tail).toEqual([{ received: tasks }]);
    expect(receivedTaskGroup(tasks, false, mSource).visible).toEqual(tasks.slice(1));
    expect(receivedTaskGroup(tasks, true, mSource).visible).toEqual(tasks);
    const busy = [{ ...tasks[0]!, status: "waiting" as const }, ...tasks.slice(1)];
    expect(receivedTaskGroup(busy, false, mSource)).toEqual({ visible: busy, toggle: null });
    expect(receivedTaskSenderKey(tasks[0]!, EnvironmentId.make("local"))).toBe("remote:source");
  });

  it("only offers run-scoped stop for a verified isolated task on the right machine", () => {
    const environmentId = EnvironmentId.make("env");
    const botThreadId = ThreadId.make("bot");
    const id = ThreadId.make("child");
    const runId = RunId.make("run");
    const identity = {
      environmentId,
      environmentLabel: "Studio",
      botName: "Reviewer",
      botSlug: "reviewer",
      botThreadId,
    };
    const data = {
      ...identity,
      targetThreadId: id,
      targetMessageId: MessageId.make("message"),
      targetRunId: runId,
      deliveryMode: "isolated_task",
      runDelivery: "started",
      link: "",
      status: "running",
      next: "wait",
    } as const;
    const toolName = "mcp__t3_code__t4_bot_ask";
    expect(
      botActivityResult({ toolName, output: [{ type: "text", text: JSON.stringify(data) }] }),
    ).toEqual(data);
    expect(
      botActivityResult({ toolName, output: { isError: true, structuredContent: data } }),
    ).toBeNull();
    expect(botActivityResult({ toolName, output: { ...data, targetRunId: undefined } })).toBeNull();
    expect(botActivityResult({ toolName: "unrelated", output: data })).toBeNull();
    const now = "2026-12-22T01:00:00.000Z";
    const shell = {
      id,
      environmentId,
      archivedAt: null,
      tags: ["t4:bot-task"],
      lineage: {
        rootThreadId: botThreadId,
        parentThreadId: botThreadId,
        relationshipToParent: "subagent",
      },
      latestRun: {
        runId,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        assistantMessageId: null,
      },
    } as const;
    expect(botActivityState(data, shell).stop).toEqual({ threadId: id, runId });
    const child = {
      ...shell,
      title: "Task",
      updatedAt: now,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingSubagentRequest: null,
      remoteWorking: false,
      runtime: null,
    };
    const receipt = {
      messageId: data.targetMessageId,
      taskThreadId: id,
      runId,
      status: "running",
      senderEnvironmentId: null,
      senderThreadId: null,
      senderTitle: null,
      preview: "Review",
      createdAt: now,
    } as const;
    expect(
      receivedTaskState(receipt, environmentId, { ...child, blockedOnThreadWait: true }).label,
    ).toBe("Waiting");
    expect(
      receivedTaskState(
        { ...receipt, runId: RunId.make("previous"), status: "completed" },
        environmentId,
        child,
      ).label,
    ).toBe("Completed");
    expect(
      receivedTaskState({ ...receipt, status: "waiting" }, environmentId, {
        ...child,
        latestRun: { ...child.latestRun, status: "completed" },
      }).label,
    ).toBe("Waiting");
    const ownerKey = scopedThreadKey({ environmentId, threadId: botThreadId });
    expect(indexBotWork([child]).get(ownerKey)).toBe("working");
    expect(botActivityState(data, child).label).toBe("Working");
    const queued = { ...child, latestRun: { ...child.latestRun, status: "queued" as const } };
    expect(botActivityState(data, queued).stop).toBeNull();
    for (const waiting of [
      queued,
      { ...child, blockedOnThreadWait: true },
      { ...child, hasPendingApprovals: true },
      { ...child, hasPendingUserInput: true },
      { ...child, pendingSubagentRequest: "approval" as const },
    ]) {
      expect(indexBotWork([waiting]).get(ownerKey)).toBe("waiting");
      expect(botActivityState(data, waiting).label).toBe("Waiting");
    }
    expect(
      botActivityState(data, { ...queued, environmentId: EnvironmentId.make("other") }).label,
    ).toBe("Sent");
    const owner = makeBot(botThreadId, "Owner");
    const nextBot = makeBot("next", "Next");
    const nextChild = {
      ...child,
      id: ThreadId.make("next-task"),
      lineage: {
        ...child.lineage,
        rootThreadId: nextBot.threadId,
        parentThreadId: nextBot.threadId,
      },
    };
    const nextKey = scopedThreadKey({ environmentId, threadId: nextBot.threadId });
    const relay = indexBotWork([{ ...child, blockedOnThreadWait: true }, nextChild]);
    expect(relay.get(ownerKey)).toBe("waiting");
    expect(relay.get(nextKey)).toBe("working");
    expect(indexBotWork([child, nextChild]).get(ownerKey)).toBe("working");
    expect(
      botDutyStatus(owner, 0, undefined, [
        {
          botThreadId,
          taskId: "queued",
          targetThreadId: id,
          targetTitle: "Task",
          round: 1,
          state: "working",
          resumeHint: null,
          createdAt: now,
          updatedAt: now,
        },
      ]),
    ).toBe("waiting");
    expect(botActivityState({ ...data, deliveryMode: "bot_thread" }, shell).stop).toBeNull();
    for (const other of [
      null,
      { ...shell, environmentId: EnvironmentId.make("other") },
      { ...shell, tags: [] },
      { ...shell, latestRun: { ...shell.latestRun, runId: RunId.make("new") } },
      { ...shell, latestRun: { ...shell.latestRun, status: "completed" as const } },
      { ...shell, lineage: { ...shell.lineage, parentThreadId: id } },
    ]) {
      expect(botActivityState(data, other).stop).toBeNull();
    }
    const consult = {
      ...identity,
      consultThreadId: id,
      runId,
      status: "completed",
      charterRev: 1,
      pinboardRev: 2,
      reply: "Looks good",
    } as const;
    expect(
      botActivityResult({ toolName: "t4_bot_consult", output: { structuredContent: consult } }),
    ).toEqual(consult);
    expect(botActivityTarget(consult)).toEqual({ environmentId, threadId: id });
    expect(botActivityState(consult, shell)).toMatchObject({ stop: null, detail: consult.reply });
  });

  it("prioritizes undelivered and critical cards across multiple environments and summarizes sentinel heartbeats", () => {
    const homeState = applyBotEventForEnvironment(EMPTY_PROACTIVE_BOTS_STATE, {
      type: "snapshot",
      snapshot: {
        bots: [makeBot("t-shop", "Shop Sentinel")],
        sentinels: [
          makeSentinel("s-1", "t-shop", { lastCheckedAt: "2026-12-21T09:00:00.000Z" }),
          makeSentinel("s-2", "t-shop", {
            kind: "alarm",
            sentinelKey: "recheck",
            lastCheckedAt: null,
          }),
        ],
        inbox: [
          makeInbox("i-decision", "t-shop", {
            level: "decision",
            createdAt: "2026-12-21T09:01:00.000Z",
          }),
          makeInbox("i-digest", "t-shop", {
            level: "digest",
            options: [],
          }),
          makeInbox("i-answered", "t-shop", {
            resolutionStatus: "answered",
          }),
        ],
      },
    });

    const workState = applyBotEventForEnvironment(EMPTY_PROACTIVE_BOTS_STATE, {
      type: "snapshot",
      snapshot: {
        bots: [makeBot("t-sync", "T4 Sync Bot")],
        sentinels: [
          makeSentinel("s-3", "t-sync", {
            consecutiveFailures: 2,
            lastCheckedAt: "2026-12-21T09:02:00.000Z",
          }),
        ],
        inbox: [
          makeInbox("i-undelivered", "t-sync", {
            level: "question",
            deliveryStatus: "failed_retrying",
            createdAt: "2026-12-21T08:50:00.000Z",
          }),
          makeInbox("i-critical", "t-sync", {
            level: "critical",
            options: [],
            createdAt: "2026-12-21T08:55:00.000Z",
          }),
        ],
      },
    });

    const summary = aggregateProactiveBotsAcrossEnvironments([
      { environmentId: EnvironmentId.make("env-home"), environmentLabel: "Home", state: homeState },
      { environmentId: EnvironmentId.make("env-work"), environmentLabel: "Work", state: workState },
    ]);

    expect(summary.undeliveredAlertCount).toBe(1);
    expect(summary.actionableInbox.map((c) => c.item.id)).toEqual([
      "i-undelivered",
      "i-critical",
      "i-decision",
    ]);
    expect([...summary.actionableThreadKeys]).toEqual(["env-home:t-shop", "env-work:t-sync"]);
    expect(summary.openDigests.map((c) => c.item.id)).toEqual(["i-digest"]);
    expect(summary.botHeartbeats).toHaveLength(2);
    expect(summary.botHeartbeats[0]).toMatchObject({
      environmentLabel: "Work",
      failingSentinelCount: 1,
      latestCheckedAt: "2026-12-21T09:02:00.000Z",
    });
    expect(summary.botHeartbeats[1]).toMatchObject({
      environmentLabel: "Home",
      activeSentinelCount: 1,
      activeAlarmCount: 1,
      latestCheckedAt: "2026-12-21T09:00:00.000Z",
    });
  });

  it("recommends universal starter playbooks and computes multi-repo/dual-device scope ranking", () => {
    expect(recommendBotPlaybookId("Inbox Assistant")).toBe("inbox-ops-assistant");
    expect(recommendBotPlaybookId("Release CI Maintainer")).toBe("repo-maintainer");
    expect(recommendBotPlaybookId("API Health Monitor")).toBe("monitor-alert-sentinel");
    expect(T4_BOT_PLAYBOOKS).toHaveLength(4);
    expect(T4_BOT_PLAYBOOKS[0]?.id).toBe("custom-specialist");
    expect(T4_BOT_PLAYBOOKS.every((p) => p.sentinel === null)).toBe(true);
    expect(formatBotPlaybookLabel("custom-specialist")).toBe("Custom");
    expect(formatBotPlaybookDefaultName("custom-specialist")).toBe("");
    expect(formatBotPlaybookDefaultSubtitle("repo-maintainer")).toContain("CI checks");
    expect(deriveBotMonogram("Global Assistant")).toBe("GL");
    expect(deriveBotMonogram("Repo Maintainer")).toBe("RE");
    expect(deriveBotMonogram("发布助理")).toBe("发");

    const p1 = ProjectId.make("p-alpha");
    const p2 = ProjectId.make("p-beta");
    const p3 = ProjectId.make("p-gamma");
    const globalBot = makeBot("t-global", "Global Assistant", true, []);
    const multiBot = makeBot("t-multi", "Release Coordinator", true, [p1, p2, p3]);
    const titleOf = (id: ProjectId) => (id === p1 ? "Alpha" : id === p2 ? "Beta" : "Gamma");
    expect(formatBotScopeSummary(globalBot, titleOf)).toBe("Global");
    expect(formatBotScopeSummary(multiBot, titleOf)).toBe("Alpha +2");
    expect(botMatchesScopedProjectFilter(globalBot, new Set([p2]))).toBe(true);
    expect(botMatchesScopedProjectFilter(multiBot, new Set([p2]))).toBe(true);
    expect(botContextRelevanceRank(multiBot, p2)).toBe(0);
    expect(botContextRelevanceRank(globalBot, p2)).toBe(1);

    const envNodeA = EnvironmentId.make("env-node-a");
    const envNodeB = EnvironmentId.make("env-node-b");
    const dualRepoBot = makeBot("t-dual", "Monitor Bot", true, [ProjectId.make("a-service")]);
    expect(resolveBotReachableEnvironmentIds(envNodeA, dualRepoBot, [envNodeB])).toEqual([
      envNodeA,
      envNodeB,
    ]);
    expect(formatBotMachineBadge("NodeA", ["NodeB"])).toBe("NodeA + NodeB");
    expect(
      botContextRelevanceRank(dualRepoBot, ProjectId.make("b-service"), {
        currentCanonicalKey: "github.com/acme/service",
        botCanonicalKeys: new Set(["github.com/acme/service"]),
      }),
    ).toBe(0);
  });

  it("collects quiet run filters and merges local subagents, cross-machine delegates, and peer dispatches", () => {
    const envWork = EnvironmentId.make("env-work");
    const envUs4 = EnvironmentId.make("env-us4");
    const botThread = ThreadId.make("bot-main");
    const localChild = ThreadId.make("sub-worktree-1");
    const remoteChild = ThreadId.make("sub-us4-1");
    const peerTarget = ThreadId.make("peer-release-1");

    const quietFilter = collectQuietBotRunAndMessageIds([
      {
        id: T4BotQuietCheckId.make("qchk-1"),
        botThreadId: botThread,
        runId: RunId.make("run-quiet-1"),
        userMessageId: MessageId.make("message:t4-bot-wake:1"),
        sentinelKey: "gmail-5accounts-unread",
        summary: "3 promotional emails skipped",
        createdAt: "2026-12-22T01:00:00.000Z",
      },
    ]);
    expect([...quietFilter.quietRunIds]).toEqual(["run-quiet-1"]);
    expect([...quietFilter.quietUserMessageIds]).toEqual(["message:t4-bot-wake:1"]);

    const tasks = collectBotDispatchedTasks({
      botEnvironmentId: envWork,
      botThreadId: botThread,
      peerTasks: [
        {
          taskId: "tt-1",
          botThreadId: botThread,
          targetThreadId: peerTarget,
          targetTitle: "Cut macOS & iOS release",
          round: 2,
          state: "blocked",
          resumeHint: "Awaiting signing approval",
          createdAt: "2026-12-22T01:01:00.000Z",
          updatedAt: "2026-12-22T01:04:00.000Z",
        },
      ],
      threadShells: [
        {
          id: localChild,
          environmentId: envWork,
          title: "Port upstream PR #1620",
          lineage: {
            rootThreadId: botThread,
            parentThreadId: botThread,
            relationshipToParent: "subagent",
          },
          archivedAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          runtime: null,
          remoteWorking: false,
          latestRun: {
            runId: RunId.make("r-sub"),
            status: "completed",
            requestedAt: "2026-12-22T01:00:00.000Z",
            startedAt: "2026-12-22T01:00:00.000Z",
            completedAt: "2026-12-22T01:02:00.000Z",
            assistantMessageId: null,
          },
          updatedAt: "2026-12-22T01:02:00.000Z",
        },
        {
          id: remoteChild,
          environmentId: envUs4,
          title: "Verify US4 TRY inventory cache",
          lineage: {
            rootThreadId: remoteChild,
            parentThreadId: null,
            relationshipToParent: null,
          },
          delegatedFrom: {
            environmentId: envWork,
            threadId: botThread,
            title: "T4 Steward",
          },
          archivedAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          runtime: {
            providerInstanceId: "codex" as never,
            providerName: "codex",
            status: "running",
            activeRunId: null,
            lastError: null,
            updatedAt: "2026-12-22T01:03:00.000Z",
          },
          remoteWorking: true,
          latestRun: null,
          updatedAt: "2026-12-22T01:03:00.000Z",
        },
        {
          id: ThreadId.make("fork-of-bot"),
          environmentId: envWork,
          title: "User Fork of Bot (must not appear as subagent)",
          lineage: {
            rootThreadId: botThread,
            parentThreadId: botThread,
            relationshipToParent: "fork",
          },
          archivedAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          runtime: null,
          remoteWorking: false,
          latestRun: null,
          updatedAt: "2026-12-22T01:05:00.000Z",
        },
        {
          id: ThreadId.make("sidechat-of-bot"),
          environmentId: envWork,
          title: "Side chat on Bot (must not appear as subagent)",
          lineage: {
            rootThreadId: botThread,
            parentThreadId: botThread,
            relationshipToParent: "subagent",
            sideChat: true,
          },
          archivedAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          runtime: null,
          remoteWorking: false,
          latestRun: null,
          updatedAt: "2026-12-22T01:06:00.000Z",
        },
        {
          id: ThreadId.make("archived-subagent"),
          environmentId: envWork,
          title: "Archived old subagent",
          lineage: {
            rootThreadId: botThread,
            parentThreadId: botThread,
            relationshipToParent: "subagent",
          },
          archivedAt: "2026-12-21T00:00:00.000Z",
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          runtime: null,
          remoteWorking: false,
          latestRun: null,
          updatedAt: "2026-12-21T00:00:00.000Z",
        },
        {
          id: ThreadId.make("consult-subagent"),
          environmentId: envWork,
          title: "Consult @release-ops: status?",
          tags: ["t4:bot-consult"],
          lineage: {
            rootThreadId: botThread,
            parentThreadId: botThread,
            relationshipToParent: "subagent",
          },
          archivedAt: null,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          pendingSubagentRequest: null,
          runtime: null,
          remoteWorking: false,
          latestRun: null,
          updatedAt: "2026-12-22T01:07:00.000Z",
        },
      ],
      resolveEnvironmentLabel: (id) => (id === envUs4 ? "US4" : "Work"),
    });

    const summary = botWorkSummary(
      { bot: makeBot("bot", "Review"), sentinels: [], urgentInbox: [] },
      tasks,
      mSource,
    );
    expect(summary.alert).toBe(tasks[0]!.title);
    expect(summary.workload).toBe("Tasks 2 / " + tasks[1]!.title);
    const failed = { ...tasks[0]!, status: "failed" as const };
    const draft = botFollowUpDraft(failed, "Existing text", mSource);
    expect(draft).toContain("Existing text\n\n" + failed.title);
    expect(botFollowUpDraft(failed, draft, mSource)).toBe(draft);
    expect(tasks.map((t) => [t.title, t.kind, t.status, t.targetEnvironmentLabel])).toEqual([
      ["Cut macOS & iOS release", "peer_dispatch", "blocked", "Work"],
      ["Verify US4 TRY inventory cache", "remote_delegate", "working", "US4"],
      ["Port upstream PR #1620", "subagent", "completed", "Work"],
    ]);
  });

  it("folds only acknowledged successful task notifications and keeps the original entries available", () => {
    const receipt = (runId: string, outcome = "completed") => ({
      item: { type: "notification", runId, outcome, source: { kind: "delegated_task" } },
    });
    const ids = [
      "delegated",
      "peer",
      "final",
      "failed",
      "mixed",
      "question",
      "steered",
      "alert",
      "streaming",
      "alarm",
    ];
    const entries = ids.map((runId) => ({ id: runId, runId, isAnchorRow: false }));
    const input = {
      entries,
      turnItems: [
        ...ids
          .filter((id) => id !== "final")
          .map((runId) => ({
            item: {
              type: "dynamic_tool",
              runId,
              status: "completed",
              toolName: "t4_bot_no_update",
            },
          })),
        receipt("delegated"),
        {
          item: {
            type: "notification",
            runId: "peer",
            outcome: "completed",
            source: { kind: "system", threadTask: { outcome: "completed" } },
          },
        },
        receipt("final"),
        receipt("failed", "failed"),
        receipt("mixed"),
        receipt("mixed", "cancelled"),
        receipt("question", "updated"),
        receipt("steered"),
        { item: { type: "user_message", messageId: "steer", runId: "steered" } },
        receipt("alert"),
        { item: { type: "dynamic_tool", toolName: "t4_bot_submit_inbox", runId: "alert" } },
        receipt("streaming"),
        {
          item: {
            type: "notification",
            runId: "alarm",
            outcome: "updated",
            source: { kind: "system" },
          },
        },
        {
          item: {
            id: "turn-item:message:message%3At4-bot-wake%3Aqueued-over-50",
            type: "notification",
            runId: "queued-alarm-over-50",
            outcome: "updated",
            source: { kind: "system" },
          },
        },
        {
          item: {
            type: "dynamic_tool",
            runId: "queued-alarm-over-50",
            status: "completed",
            toolName: "t4_bot_no_update",
          },
        },
      ],
      nonCompletedRunIds: new Set(["streaming"]),
      quietChecks: [
        {
          id: T4BotQuietCheckId.make("alarm-check"),
          botThreadId: ThreadId.make("lead"),
          runId: RunId.make("alarm"),
          userMessageId: MessageId.make("message:t4-bot-wake:alarm"),
          sentinelKey: null,
          summary: "No change",
          createdAt: "2026-12-22T01:00:00.000Z",
        },
      ],
      inspectEntry: (entry: (typeof entries)[number]) => entry,
    };
    const over50Entries = [
      ...entries,
      { id: "queued-alarm-over-50", runId: "queued-alarm-over-50", isAnchorRow: false },
    ];
    const folded = foldQuietBotTimelineEntries({
      ...input,
      entries: over50Entries,
      revealQuiet: false,
    });
    expect(folded.entries.map((e) => e.id)).toEqual([
      "final",
      "failed",
      "mixed",
      "question",
      "steered",
      "alert",
      "streaming",
    ]);
    expect(folded.totalQuietRunCount).toBe(4);
    const withChatter = foldQuietBotTimelineEntries({
      ...input,
      revealQuiet: false,
      inspectEntry: (entry) =>
        entry.runId === "peer"
          ? {
              ...entry,
              message: { id: "chatter", role: "assistant", isScheduledOrBotWakePrompt: false },
            }
          : entry,
    });
    expect(withChatter.entries.map((entry) => entry.id)).not.toContain("peer");
    expect(foldQuietBotTimelineEntries({ ...input, revealQuiet: true }).entries).toBe(entries);
  });

  it("summarizes active Bot background tasks with peer_thread deduplication and localizes missing quietCheck sentinelKey", () => {
    const workEnv = EnvironmentId.make("env-work");
    const remoteEnv = EnvironmentId.make("env-remote");
    const peerTarget = ThreadId.make("peer-target");
    const subA = ThreadId.make("sub-a");
    const subB = ThreadId.make("sub-b");

    expect(quietCheckSourceLabel(null)).toBe("Task");
    expect(quietCheckSourceLabel("  ")).toBe("Task");
    expect(quietCheckSourceLabel("ci-gate")).toBe("ci-gate");

    const baseTask = (
      overrides: Partial<ReturnType<typeof collectBotDispatchedTasks>[number]>,
    ) => ({
      key: `${overrides.targetEnvironmentId ?? workEnv}:${overrides.targetThreadId ?? subA}`,
      targetEnvironmentId: workEnv,
      targetEnvironmentLabel: "Work",
      targetThreadId: subA,
      title: "App tests",
      kind: "subagent" as const,
      status: "working" as const,
      round: null,
      resumeHint: null,
      updatedAt: "2026-12-29T12:00:00.000Z",
      ...overrides,
    });

    expect(
      summarizeBotActiveBackgroundTasks({
        botEnvironmentId: workEnv,
        tasks: [baseTask({ status: "completed" })],
      }),
    ).toBeNull();

    expect(
      summarizeBotActiveBackgroundTasks({
        botEnvironmentId: workEnv,
        tasks: [baseTask({ targetThreadId: subA, title: "App tests", status: "working" })],
      }),
    ).toEqual({
      statusTone: "working",
      statusLabel: "Working",
      detail: "App tests",
      singleTarget: { environmentId: workEnv, threadId: subA },
    });

    expect(
      summarizeBotActiveBackgroundTasks({
        botEnvironmentId: workEnv,
        tasks: [
          baseTask({ targetThreadId: peerTarget, title: "Covered peer", status: "working" }),
          baseTask({
            targetEnvironmentId: remoteEnv,
            targetEnvironmentLabel: "Home",
            targetThreadId: peerTarget,
            title: "Remote peer",
            kind: "remote_delegate",
            status: "working",
          }),
          baseTask({ targetThreadId: subB, title: "Cloud staging", status: "blocked" }),
        ],
        coveredPeerTargetIds: new Set([peerTarget]),
      }),
    ).toEqual({
      statusTone: "working",
      statusLabel: "Working (2)",
      detail: "Home / Remote peer / Cloud staging",
      singleTarget: null,
    });

    expect(
      summarizeBotActiveBackgroundTasks({
        botEnvironmentId: workEnv,
        tasks: [
          baseTask({ targetThreadId: subA, title: "Review A", status: "blocked" }),
          baseTask({ targetThreadId: subB, title: "Review B", status: "blocked" }),
        ],
      }),
    ).toEqual({
      statusTone: "blocked",
      statusLabel: "Waiting (2)",
      detail: "Review A / Review B",
      singleTarget: null,
    });
  });

  it("folds >50 projected quiet wake runs with inline seam counts, rejects non-wake/steered/failed runs, and enforces terminal:operate on sentinel gateCommand", () => {
    expect(clientRpcRequiredScopes(WS_METHODS.botsTestCheck, {})).toEqual([
      AuthOrchestrationOperateScope,
      AuthTerminalOperateScope,
    ]);
    expect(clientRpcRequiredScopes(WS_METHODS.botsSchedule, {})).toEqual([
      AuthOrchestrationOperateScope,
    ]);
    expect(
      clientRpcRequiredScopes(WS_METHODS.botsUpsertSentinel, {
        botThreadId: "thread-1",
        kind: "scheduled_gate",
        sentinelKey: "upstream",
        state: "active",
      }),
    ).toEqual([AuthOrchestrationOperateScope, AuthTerminalOperateScope]);

    expect(
      clientRpcRequiredScopes(WS_METHODS.botsUpsertSentinel, {
        botThreadId: "thread-1",
        kind: "alarm",
        sentinelKey: "recheck",
      }),
    ).toEqual([AuthOrchestrationOperateScope]);

    type MockRow = {
      readonly id: string;
      readonly runId: string;
      readonly role: "user" | "assistant";
      readonly wake: boolean;
      readonly error?: boolean;
    };
    const rows: MockRow[] = [];
    const turnItems: Array<{
      readonly item: {
        readonly runId: string;
        readonly type: string;
        readonly status: string;
        readonly toolName: string;
      };
    }> = [];

    // 55 silent wake runs before a real user conversation (proving run #1 never resurrects past 50!).
    for (let i = 1; i <= 55; i++) {
      const runId = `run-wake-${i}`;
      rows.push(
        { id: `message:t4-bot-wake:${i}`, runId, role: "user", wake: true },
        { id: `reply-${i}`, runId, role: "assistant", wake: false },
      );
      turnItems.push({
        item: {
          runId,
          type: "dynamic_tool",
          status: "completed",
          toolName: "mcp__t3-code__t4_bot_no_update",
        },
      });
    }

    // A direct user question where the LLM mistakenly called no_update (MUST NOT fold!).
    rows.push(
      { id: "msg-user-ask", runId: "run-direct", role: "user", wake: false },
      { id: "msg-user-reply", runId: "run-direct", role: "assistant", wake: false },
    );
    turnItems.push({
      item: {
        runId: "run-direct",
        type: "dynamic_tool",
        status: "completed",
        toolName: "t4_bot_no_update",
      },
    });

    // A wake run that the user steered into mid-turn (MUST NOT fold!).
    rows.push(
      { id: "message:t4-bot-wake:steered", runId: "run-steered", role: "user", wake: true },
      { id: "msg-user-steer", runId: "run-steered", role: "user", wake: false },
      { id: "msg-steered-reply", runId: "run-steered", role: "assistant", wake: false },
    );
    turnItems.push({
      item: {
        runId: "run-steered",
        type: "dynamic_tool",
        status: "completed",
        toolName: "t4_bot_no_update",
      },
    });

    // 2 trailing quiet checks at the bottom of the chat.
    for (const k of [56, 57]) {
      const runId = `run-wake-${k}`;
      rows.push(
        { id: `message:t4-bot-wake:${k}`, runId, role: "user", wake: true },
        { id: `reply-${k}`, runId, role: "assistant", wake: false },
      );
      turnItems.push({
        item: {
          runId,
          type: "dynamic_tool",
          status: "completed",
          toolName: "t4_bot_no_update",
        },
      });
    }

    const folded = foldQuietBotTimelineEntries({
      entries: rows,
      turnItems,
      quietChecks: [],
      revealQuiet: false,
      inspectEntry: (row) => ({
        id: row.id,
        runId: row.runId,
        isAnchorRow: true,
        isErrorEntry: row.error,
        message: {
          id: row.id,
          role: row.role,
          isScheduledOrBotWakePrompt: row.wake,
        },
      }),
    });

    expect(folded.totalQuietRunCount).toBe(57);
    expect(folded.foldedSeamsByBeforeId.get("msg-user-ask")).toBe(55);
    expect(folded.tailFoldedCount).toBe(2);
    expect(folded.entries.map((r) => r.id)).toEqual([
      "msg-user-ask",
      "msg-user-reply",
      "message:t4-bot-wake:steered",
      "msg-user-steer",
      "msg-steered-reply",
    ]);

    // Wake runs calling t4_bot_ask, t4_thread_dispatch, or failing command_execution MUST NOT fold.
    const blockedCases = [
      {
        runId: "run-ask",
        item: {
          runId: "run-ask",
          type: "dynamic_tool",
          status: "completed",
          toolName: "t4_bot_ask",
        },
      },
      {
        runId: "run-dispatch",
        item: {
          runId: "run-dispatch",
          type: "dynamic_tool",
          status: "completed",
          toolName: "mcp__t3-code__t4_thread_dispatch",
        },
      },
      {
        runId: "run-cmd-fail",
        item: {
          runId: "run-cmd-fail",
          type: "command_execution",
          status: "completed",
          exitCode: 2,
        },
      },
    ];
    const blockedRows = blockedCases.flatMap((c) => [
      { id: `message:t4-bot-wake:${c.runId}`, runId: c.runId, role: "user" as const, wake: true },
      { id: `reply:${c.runId}`, runId: c.runId, role: "assistant" as const, wake: false },
    ]);
    const blockedItems = blockedCases.flatMap((c) => [
      {
        item: {
          runId: c.runId,
          type: "dynamic_tool",
          status: "completed",
          toolName: "t4_bot_no_update",
        },
      },
      { item: c.item },
    ]);
    const blockedFold = foldQuietBotTimelineEntries({
      entries: blockedRows,
      turnItems: blockedItems,
      quietChecks: [],
      revealQuiet: false,
      inspectEntry: (row) => ({
        id: row.id,
        runId: row.runId,
        isAnchorRow: true,
        message: {
          id: row.id,
          role: row.role,
          isScheduledOrBotWakePrompt: row.wake,
        },
      }),
    });
    expect(blockedFold.totalQuietRunCount).toBe(0);
    expect(blockedFold.entries).toHaveLength(blockedRows.length);
  });
});
