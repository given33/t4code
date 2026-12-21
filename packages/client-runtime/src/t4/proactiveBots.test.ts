import {
  EnvironmentId,
  ProjectId,
  T4BotInboxId,
  T4BotSentinelId,
  type T4Bot,
  type T4BotInboxItem,
  type T4BotSentinel,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  aggregateProactiveBotsAcrossEnvironments,
  applyBotEventForEnvironment,
  botContextRelevanceRank,
  botMatchesScopedProjectFilter,
  deriveBotMonogram,
  EMPTY_PROACTIVE_BOTS_STATE,
  formatBotMachineBadge,
  formatBotScopeSummary,
  resolveBotReachableEnvironmentIds,
} from "./proactiveBots.ts";
import {
  evaluateTryInventoryRunway,
  planTryBatchReplenishment,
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

  it("recommends flagship playbooks and computes bucketed 0-token TRY inventory alerts + exact 100k TRY replenishment", () => {
    expect(recommendBotPlaybookId("Gmail 邮件总管")).toBe("gmail-executive-assistant");
    expect(recommendBotPlaybookId("github.com/imetn/t4code")).toBe("t4-upstream-release-manager");
    expect(recommendBotPlaybookId("github.com/imetn/appstoreprice")).toBe(
      "shop-try-inventory-sentinel",
    );
    expect(T4_BOT_PLAYBOOKS).toHaveLength(4);
    expect(deriveBotMonogram("Gmail 邮件总管")).toBe("GM");
    expect(deriveBotMonogram("TRY 库存管家")).toBe("TR");
    expect(deriveBotMonogram("发布管理员")).toBe("发");

    const p1 = ProjectId.make("p-calends");
    const p2 = ProjectId.make("p-pinlist");
    const p3 = ProjectId.make("p-phote");
    const globalBot = makeBot("t-gmail", "Gmail 邮件总管", true, []);
    const multiBot = makeBot("t-ios", "iOS 矩阵发布官", true, [p1, p2, p3]);
    const titleOf = (id: ProjectId) => (id === p1 ? "Calends" : id === p2 ? "Pinlist" : "Phote");
    expect(formatBotScopeSummary(globalBot, titleOf)).toBe("Global");
    expect(formatBotScopeSummary(multiBot, titleOf)).toBe("Calends +2");
    expect(botMatchesScopedProjectFilter(globalBot, new Set([p2]))).toBe(true);
    expect(botMatchesScopedProjectFilter(multiBot, new Set([p2]))).toBe(true);
    expect(botContextRelevanceRank(multiBot, p2)).toBe(0);
    expect(botContextRelevanceRank(globalBot, p2)).toBe(1);

    const envUs4 = EnvironmentId.make("env-us4");
    const envHome = EnvironmentId.make("env-home");
    const dualRepoBot = makeBot("t-dual", "TRY Sentinel", true, [ProjectId.make("us4-shop")]);
    expect(resolveBotReachableEnvironmentIds(envUs4, dualRepoBot, [envHome])).toEqual([
      envUs4,
      envHome,
    ]);
    expect(formatBotMachineBadge("US4", ["Home"])).toBe("US4 + Home");
    expect(
      botContextRelevanceRank(dualRepoBot, ProjectId.make("home-shop"), {
        currentCanonicalKey: "github.com/imetn/appstoreprice",
        botCanonicalKeys: new Set(["github.com/imetn/appstoreprice"]),
      }),
    ).toBe(0);

    const healthy = evaluateTryInventoryRunway([
      { sku: "500-try", denominationTry: 500, available: 29, soldLast3Days: 12 },
      { sku: "1000-try", denominationTry: 1000, available: 31, soldLast3Days: 9 },
      { sku: "2000-try", denominationTry: 2000, available: 21, soldLast3Days: 3 },
    ]);
    expect(healthy.status).toBe("healthy");
    expect(healthy.sentinelStdout).toBe("SILENT:HEALTHY");

    const healthyAfterMinorSales = evaluateTryInventoryRunway([
      { sku: "500-try", denominationTry: 500, available: 25, soldLast3Days: 12 },
      { sku: "1000-try", denominationTry: 1000, available: 29, soldLast3Days: 9 },
      { sku: "2000-try", denominationTry: 2000, available: 20, soldLast3Days: 3 },
    ]);
    expect(healthyAfterMinorSales.sentinelStdout).toBe("SILENT:HEALTHY");

    const warning = evaluateTryInventoryRunway([
      { sku: "500-try", denominationTry: 500, available: 22, soldLast3Days: 12 },
      { sku: "1000-try", denominationTry: 1000, available: 25, soldLast3Days: 9 },
      { sku: "2000-try", denominationTry: 2000, available: 8, soldLast3Days: 15 },
    ]);
    expect(warning.status).toBe("warning");
    expect(warning.sentinelStdout).toBe("WAKE:ALERT|WARN|2000:warn_48h:le48h");

    const plan = planTryBatchReplenishment(warning.skus, 100_000);
    expect(plan.totalTry).toBe(100_000);
    const line2000 = plan.lines.find((l) => l.denominationTry === 2000);
    expect((line2000?.subtotalTry ?? 0) >= 50_000).toBe(true);

    const stockout = evaluateTryInventoryRunway([
      { sku: "500-try", denominationTry: 500, available: 18, soldLast3Days: 12 },
      { sku: "1000-try", denominationTry: 1000, available: 20, soldLast3Days: 9 },
      { sku: "2000-try", denominationTry: 2000, available: 0, soldLast3Days: 15 },
    ]);
    expect(stockout.status).toBe("critical");
    expect(stockout.sentinelStdout).toBe("WAKE:ALERT|CRITICAL|2000:stockout:0h");
  });
});
