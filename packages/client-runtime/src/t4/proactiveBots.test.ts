import { AuthOrchestrationOperateScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { clientRpcRequiredScopes } from "@t3tools/contracts/clientRpcPermissions";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  T4BotInboxId,
  T4BotQuietCheckId,
  T4BotSentinelId,
  type T4Bot,
  type T4BotInboxItem,
  type T4BotSentinel,
} from "@t3tools/contracts/t4/bot";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { describe, expect, it } from "vite-plus/test";

import {
  aggregateProactiveBotsAcrossEnvironments,
  applyBotEventForEnvironment,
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

    expect(tasks.map((t) => [t.title, t.kind, t.status, t.targetEnvironmentLabel])).toEqual([
      ["Cut macOS & iOS release", "peer_dispatch", "blocked", "Work"],
      ["Verify US4 TRY inventory cache", "remote_delegate", "working", "US4"],
      ["Port upstream PR #1620", "subagent", "completed", "Work"],
    ]);
  });

  it("folds >50 projected quiet wake runs with inline seam counts, rejects non-wake/steered/failed runs, and enforces terminal:operate on sentinel gateCommand", () => {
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
