import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { MessageId, ProjectId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ServerProvider } from "@t3tools/contracts/server";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitCooldownStore from "./UsageLimitCooldownStore.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  fallbackRestoreCommand,
  fallbackSwitchCommand,
  limitSwitchCommand,
} from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

const makeObservedWorkerLayer = (input: {
  readonly name: string;
  readonly settings: Partial<typeof DEFAULT_SERVER_SETTINGS>;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly wrapProjections: (
    store: ProjectionStore.ProjectionStoreV2Shape,
  ) => ProjectionStore.ProjectionStoreV2Shape;
  readonly onDispatch: (command: OrchestrationV2ServerCommand) => Effect.Effect<void>;
}) => {
  const databaseLayer = SqlitePersistence.layerMemory;
  const baseRuntime = ProviderReplayHarness.layerWithRegistry(
    { name: input.name },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer, runEffectWorker: false, settings: input.settings },
  );
  const observedProjectionStore = Layer.effect(
    ProjectionStore.ProjectionStoreV2,
    Effect.gen(function* () {
      const store = yield* ProjectionStore.ProjectionStoreV2;
      return ProjectionStore.ProjectionStoreV2.of(input.wrapProjections(store));
    }),
  ).pipe(Layer.provide(baseRuntime));
  const observedThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.gen(function* () {
      const service = yield* ThreadManagement.ThreadManagementService;
      return ThreadManagement.ThreadManagementService.of({
        ...service,
        dispatch: (command) =>
          input.onDispatch(command).pipe(Effect.as({ storedEvents: [] } as never)),
      });
    }),
  ).pipe(Layer.provide(baseRuntime));
  const observedProviders = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.gen(function* () {
      const empty = yield* ProviderRegistry.ProviderRegistry;
      return ProviderRegistry.ProviderRegistry.of({
        ...empty,
        getProviders: Effect.succeed(input.providers),
        streamChanges: Stream.never,
      });
    }),
  ).pipe(Layer.provide(ProviderRegistry.layerEmpty));
  return UsageLimitRecoveryWorker.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        baseRuntime,
        observedProjectionStore,
        observedThreads,
        observedProviders,
        Scheduler.layer,
        UsageLimitCooldownStore.layer,
        ServerSettings.layerTest(input.settings),
      ),
    ),
  );
};

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    projectId: ProjectId.make("project:limited"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claude_work"),
      model: "claude-opus-5-5",
    },
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
    lineage: {
      parentThreadId: null,
      rootThreadId: ThreadId.make("thread:limited"),
      relationshipToParent: null,
    },
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });
});

describe("limitSwitchCommand", () => {
  const claude = (id: string, usedPercent: number): ServerProvider => ({
    instanceId: ProviderInstanceId.make(id),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-19T11:00:00.000Z",
    models: [{ slug: "claude-opus-5-5", name: "Opus 5.5", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-10-19T11:00:00.000Z",
      windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent }],
    },
  });
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    fallbackToAvailableAccounts: true,
    providerInstances: {
      [ProviderInstanceId.make("claude_work")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
      },
      [ProviderInstanceId.make("claude_personal")]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
      },
    },
  };
  // The work account's bars are stale: the turn that just failed is the proof it is spent.
  const providers = [claude("claude_work", 40), claude("claude_personal", 20)];
  const input = { providers, settings, nowMs, limitedUntil: new Map<ProviderInstanceId, number>() };
  const justLimited = failedThread(60_000, -HOUR_MS);

  it("continues the same model on another account with usage left", () => {
    assert.deepInclude(limitSwitchCommand(justLimited, input), {
      type: "message.dispatch",
      manualContinuationOfRunId: RunId.make("run:limited"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claude_personal"),
        model: "claude-opus-5-5",
      },
    });
  });

  it.each([
    ["the setting is off", justLimited, { ...input, settings: DEFAULT_SERVER_SETTINGS }],
    ["the limit was hit long ago", failedThread(HOUR_MS, -HOUR_MS), input],
    [
      "the other account hit its own limit here and has not reset",
      justLimited,
      {
        ...input,
        limitedUntil: new Map([[ProviderInstanceId.make("claude_personal"), nowMs + HOUR_MS]]),
      },
    ],
  ])("waits when %s", (_name, thread, options) => {
    assert.isNull(limitSwitchCommand(thread, options));
  });
});

it.effect("wakes for account exclusion expiry and keeps expired resets excluded", () =>
  Effect.gen(function* () {
    const start = Date.parse("2026-10-19T12:00:00.000Z");
    yield* TestClock.setTime(start);
    const dispatched = yield* Queue.unbounded<string>();
    const queried = yield* Queue.unbounded<number>();
    const first = failedThread(60_000, -30_000);
    const second = {
      ...failedThread(60_000, 1),
      id: ThreadId.make("thread:second"),
      latestRunId: RunId.make("run:second"),
      modelSelection: {
        ...first.modelSelection,
        instanceId: ProviderInstanceId.make("claude_personal"),
      },
    };
    const provider = (id: string): ServerProvider => ({
      instanceId: ProviderInstanceId.make(id),
      driver: ProviderDriverKind.make("claudeAgent"),
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-19T12:00:00.000Z",
      models: [{ slug: "claude-opus-5-5", name: "Opus", isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
      usageLimits: {
        checkedAt: "2026-10-19T12:00:00.000Z",
        windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 20 }],
      },
    });
    const layer = makeObservedWorkerLayer({
      name: "usage-limit-account-exclusion",
      providers: [provider("claude_work"), provider("claude_personal")],
      settings: {
        providerInstances: Object.fromEntries(
          ["claude_work", "claude_personal"].map((id) => [
            id,
            { driver: ProviderDriverKind.make("claudeAgent"), enabled: true },
          ]),
        ),
        fallbackToAvailableAccounts: true,
        autoResumeLimitedThreads: false,
        snoozeLimitedThreads: false,
      },
      wrapProjections: (store) => ({
        ...store,
        getLimitRecoveryCandidates: () =>
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) =>
              Queue.offer(queried, now).pipe(
                Effect.as(
                  [
                    now === start
                      ? first
                      : now < start + 35_000
                        ? second
                        : {
                            ...first,
                            id: ThreadId.make("thread:third"),
                            latestRunId: RunId.make("run:third"),
                          },
                  ].map((candidate) => ({
                    ...candidate,
                    latestRunModel: candidate.modelSelection!.model,
                  })),
                ),
              ),
            ),
          ),
        getFallbackRestoreCandidates: Effect.succeed([]),
        getLimitRecoveryWakeAt: () => Effect.succeed(null),
      }),
      onDispatch: (command) =>
        command.type === "message.dispatch"
          ? Queue.offer(dispatched, command.threadId)
          : Effect.void,
    });
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(dispatched), first.id);
      assert.equal(yield* Queue.take(queried), start);
      yield* TestClock.adjust("10 seconds");
      assert.deepEqual(yield* Queue.takeAll(queried), [start + 5_000]);
      assert.equal(yield* Queue.size(dispatched), 0);
      yield* TestClock.adjust("20 seconds");
      assert.deepEqual(yield* Queue.takeAll(dispatched), [second.id]);
      assert.deepEqual(yield* Queue.takeAll(queried), [start + 30_000]);
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(yield* Queue.takeAll(queried), [start + 35_000]);
      assert.equal(yield* Queue.size(dispatched), 0);
    }).pipe(Effect.provide(layer));
  }),
);

describe("fallbackSwitchCommand and fallbackRestoreCommand", () => {
  const agySelection = {
    instanceId: ProviderInstanceId.make("antigravity"),
    model: "gemini-4-neon",
  };
  const claudeSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus-5-5",
  };
  const makeProvider = (
    instanceId: ProviderInstanceId,
    driver: ProviderDriverKind,
    overrides: Partial<ServerProvider> = {},
  ): ServerProvider => ({
    instanceId,
    driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-19T11:59:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  });
  const agyProvider = makeProvider(agySelection.instanceId, ProviderDriverKind.make("antigravity"));
  const claudeProvider = makeProvider(
    claudeSelection.instanceId,
    ProviderDriverKind.make("claudeAgent"),
  );
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    fallbackOnUsageLimit: true,
    fallbackModelSelection: claudeSelection,
    providerInstances: {
      ...DEFAULT_SERVER_SETTINGS.providerInstances,
      [agySelection.instanceId]: {
        driver: ProviderDriverKind.make("antigravity"),
        enabled: true,
        config: {},
      },
      [claudeSelection.instanceId]: {
        driver: ProviderDriverKind.make("claudeAgent"),
        enabled: true,
        config: {},
      },
    },
  };

  const recentAgyFailure = (resetAt: string | null, failedAgoMs = 30_000) => {
    const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
    const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
      id: ThreadId.make("thread:agy"),
      projectId: ProjectId.make("project:1"),
      modelSelection: agySelection,
      providerInstanceId: agySelection.instanceId,
      fallbackOrigin: null,
      status: "failed",
      lastErrorClass: "usage_limit",
      usageLimitResetAt: resetAt,
      latestRunId: RunId.make("run:agy-1"),
      latestRunCompletedAt: failedAt,
      updatedAt: failedAt,
      archivedAt: null,
      settledOverride: null,
      pendingRuntimeRequest: null,
      limitRecovery: null,
      snoozedUntil: null,
      lineage: {
        parentThreadId: null,
        rootThreadId: ThreadId.make("thread:agy-1"),
        relationshipToParent: null,
      },
    };
    return candidate;
  };

  it("switches Antigravity Neon mid-work to Claude Code Opus 5.5 and records fallbackOrigin", () => {
    const resetAt = "2026-10-19T12:05:00.000Z";
    const cmd = fallbackSwitchCommand({
      thread: recentAgyFailure(resetAt),
      settings,
      providers: [agyProvider, claudeProvider],
      cooldowns: [],
      nowMs,
    });
    assert.isNotNull(cmd);
    assert.equal(cmd?.type, "message.dispatch");
    if (cmd?.type === "message.dispatch") {
      assert.deepEqual(cmd.modelSelection, claudeSelection);
      assert.equal(cmd.manualContinuationOfRunId, RunId.make("run:agy-1"));
      assert.deepEqual(cmd.fallbackOrigin?.originSelection, agySelection);
      assert.deepEqual(cmd.fallbackOrigin?.fallbackSelection, claudeSelection);
      assert.equal(cmd.fallbackOrigin?.resetAt, resetAt);
    }
  });

  it("also switches when resetAt is null for a recent failure", () => {
    const cmd = fallbackSwitchCommand({
      thread: recentAgyFailure(null),
      settings,
      providers: [agyProvider, claudeProvider],
      cooldowns: [],
      nowMs,
    });
    assert.equal(cmd?.type, "message.dispatch");
  });

  it("does not switch when disabled, stale, already on fallback, or reset already passed", () => {
    const resetFuture = "2026-10-19T12:05:00.000Z";
    assert.isNull(
      fallbackSwitchCommand({
        thread: recentAgyFailure(resetFuture),
        settings: { ...settings, fallbackOnUsageLimit: false },
        providers: [agyProvider, claudeProvider],
        cooldowns: [],
        nowMs,
      }),
    );
    assert.isNull(
      fallbackSwitchCommand({
        thread: recentAgyFailure(resetFuture, 11 * 60 * 1000),
        settings,
        providers: [agyProvider, claudeProvider],
        cooldowns: [],
        nowMs,
      }),
    );
    assert.isNull(
      fallbackSwitchCommand({
        thread: { ...recentAgyFailure(resetFuture), modelSelection: claudeSelection },
        settings,
        providers: [agyProvider, claudeProvider],
        cooldowns: [],
        nowMs,
      }),
    );
    assert.isNull(
      fallbackSwitchCommand({
        thread: recentAgyFailure("2026-10-19T11:59:59.000Z"),
        settings,
        providers: [agyProvider, claudeProvider],
        cooldowns: [],
        nowMs,
      }),
    );
    // Skips if the user already manually switched the thread away from the failed run's model.
    assert.isNull(
      fallbackSwitchCommand({
        thread: {
          ...recentAgyFailure(resetFuture),
          currentModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-6.1-sol",
          },
        },
        settings,
        providers: [agyProvider, claudeProvider],
        cooldowns: [],
        nowMs,
      }),
    );
  });

  it("restores idle switched thread back to Antigravity Neon once resetAt passes", () => {
    const resetAt = "2026-10-19T12:05:00.000Z";
    const switchedThread: ProjectionStore.ProjectionFallbackRestoreCandidate = {
      id: ThreadId.make("thread:agy"),
      projectId: ProjectId.make("project:1"),
      modelSelection: claudeSelection,
      fallbackOrigin: {
        originSelection: agySelection,
        fallbackSelection: claudeSelection,
        switchedFromRunId: RunId.make("run:agy-1"),
        switchedAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
        resetAt,
      },
    };
    assert.isNull(
      fallbackRestoreCommand({
        thread: switchedThread,
        settings,
        providers: [agyProvider, claudeProvider],
        cooldowns: [],
        nowMs: Date.parse(resetAt) - 1,
      }),
    );
    const restore = fallbackRestoreCommand({
      thread: switchedThread,
      settings,
      providers: [agyProvider, claudeProvider],
      cooldowns: [],
      nowMs: Date.parse(resetAt),
    });
    assert.equal(restore?.type, "thread.model-selection.set");
    if (restore?.type === "thread.model-selection.set") {
      assert.deepEqual(restore.modelSelection, agySelection);
      assert.isNull(restore.fallbackOrigin);
      assert.deepEqual(restore.expectedFallbackSelection, claudeSelection);
    }
    // Manual model override by the user is never reverted.
    assert.isNull(
      fallbackRestoreCommand({
        thread: {
          ...switchedThread,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.1-sol" },
        },
        settings,
        providers: [agyProvider, claudeProvider],
        cooldowns: [],
        nowMs: Date.parse(resetAt),
      }),
    );
  });

  it.effect("worker switches to Claude Code on failure and restores Antigravity after reset", () =>
    Effect.gen(function* () {
      const startMs = Date.parse("2026-10-19T12:00:00.000Z");
      const resetMs = startMs + 60_000;
      const resetIso = DateTime.formatIso(DateTime.makeUnsafe(resetMs));
      yield* TestClock.setTime(startMs);
      const dispatched = yield* Queue.unbounded<OrchestrationV2ServerCommand>();
      let switched = false;
      let restored = false;
      const layer = makeObservedWorkerLayer({
        name: "usage-limit-fallback-switch-restore",
        providers: [agyProvider, claudeProvider],
        settings,
        wrapProjections: (store) => ({
          ...store,
          getLimitRecoveryCandidates: () =>
            Effect.succeed(
              switched
                ? []
                : [
                    {
                      id: ThreadId.make("thread:agy"),
                      projectId: ProjectId.make("project:1"),
                      modelSelection: agySelection,
                      providerInstanceId: agySelection.instanceId,
                      latestRunModel: agySelection.model,
                      fallbackOrigin: null,
                      status: "failed",
                      lastErrorClass: "usage_limit",
                      usageLimitResetAt: resetIso,
                      latestRunId: RunId.make("run:agy-1"),
                      latestRunCompletedAt: DateTime.makeUnsafe(startMs - 5_000),
                      updatedAt: DateTime.makeUnsafe(startMs - 5_000),
                      archivedAt: null,
                      settledOverride: null,
                      pendingRuntimeRequest: null,
                      limitRecovery: null,
                      snoozedUntil: null,
                      lineage: {
                        parentThreadId: null,
                        rootThreadId: ThreadId.make("thread:agy-1"),
                        relationshipToParent: null,
                      },
                    },
                  ],
            ),
          getFallbackRestoreCandidates: Effect.sync(() =>
            switched && !restored
              ? [
                  {
                    id: ThreadId.make("thread:agy"),
                    projectId: ProjectId.make("project:1"),
                    modelSelection: claudeSelection,
                    fallbackOrigin: {
                      originSelection: agySelection,
                      fallbackSelection: claudeSelection,
                      switchedFromRunId: RunId.make("run:agy-1"),
                      switchedAt: DateTime.formatIso(DateTime.makeUnsafe(startMs)),
                      resetAt: resetIso,
                    },
                  },
                ]
              : [],
          ),
          getLimitRecoveryWakeAt: (now) =>
            Effect.succeed(DateTime.toEpochMillis(now) < resetMs ? resetMs : null),
        }),
        onDispatch: (command) =>
          Effect.gen(function* () {
            if (command.type === "message.dispatch") switched = true;
            if (command.type === "thread.model-selection.set") restored = true;
            yield* Queue.offer(dispatched, command);
          }),
      });
      yield* Effect.gen(function* () {
        const first = yield* Queue.take(dispatched);
        assert.equal(first.type, "message.dispatch");
        if (first.type === "message.dispatch") {
          assert.deepEqual(first.modelSelection, claudeSelection);
        }
        yield* TestClock.adjust("60 seconds");
        const second = yield* Queue.take(dispatched);
        assert.equal(second.type, "thread.model-selection.set");
        if (second.type === "thread.model-selection.set") {
          assert.deepEqual(second.modelSelection, agySelection);
          assert.isNull(second.fallbackOrigin);
          assert.deepEqual(second.expectedFallbackSelection, claudeSelection);
        }
      }).pipe(Effect.provide(layer));
    }),
  );

  it.effect(
    "records all candidate cooldowns before deciding so an exhausted fallback is not picked in the same sweep",
    () =>
      Effect.gen(function* () {
        const startMs = Date.parse("2026-10-19T12:00:00.000Z");
        const resetIso = DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000));
        yield* TestClock.setTime(startMs);
        const dispatched: Array<OrchestrationV2ServerCommand> = [];
        const layer = makeObservedWorkerLayer({
          name: "usage-limit-fallback-cooldown-sweep",
          providers: [agyProvider, claudeProvider],
          settings,
          wrapProjections: (store) => ({
            ...store,
            getLimitRecoveryCandidates: () =>
              Effect.succeed([
                // Thread X failed on Antigravity Neon first in candidate order.
                {
                  id: ThreadId.make("thread:agy-x"),
                  projectId: ProjectId.make("project:1"),
                  modelSelection: agySelection,
                  providerInstanceId: agySelection.instanceId,
                  latestRunModel: agySelection.model,
                  currentModelSelection: agySelection,
                  fallbackOrigin: null,
                  status: "failed",
                  lastErrorClass: "usage_limit",
                  usageLimitResetAt: resetIso,
                  latestRunId: RunId.make("run:agy-x"),
                  latestRunCompletedAt: DateTime.makeUnsafe(startMs - 5_000),
                  updatedAt: DateTime.makeUnsafe(startMs - 5_000),
                  archivedAt: null,
                  settledOverride: null,
                  pendingRuntimeRequest: null,
                  limitRecovery: null,
                  snoozedUntil: null,
                  lineage: {
                    parentThreadId: null,
                    rootThreadId: ThreadId.make("thread:agy-x"),
                    relationshipToParent: null,
                  },
                },
                // Thread Y failed on the configured fallback model (Claude Opus 5.5) later in the same sweep.
                {
                  id: ThreadId.make("thread:claude-y"),
                  projectId: ProjectId.make("project:1"),
                  modelSelection: claudeSelection,
                  providerInstanceId: claudeSelection.instanceId,
                  latestRunModel: claudeSelection.model,
                  currentModelSelection: claudeSelection,
                  fallbackOrigin: null,
                  status: "failed",
                  lastErrorClass: "usage_limit",
                  usageLimitResetAt: resetIso,
                  latestRunId: RunId.make("run:claude-y"),
                  latestRunCompletedAt: DateTime.makeUnsafe(startMs - 4_000),
                  updatedAt: DateTime.makeUnsafe(startMs - 4_000),
                  archivedAt: null,
                  settledOverride: null,
                  pendingRuntimeRequest: null,
                  limitRecovery: null,
                  snoozedUntil: null,
                  lineage: {
                    parentThreadId: null,
                    rootThreadId: ThreadId.make("thread:claude-y"),
                    relationshipToParent: null,
                  },
                },
              ]),
            getFallbackRestoreCandidates: Effect.succeed([]),
            getLimitRecoveryWakeAt: () => Effect.succeed(null),
          }),
          onDispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
            }),
        });
        yield* Effect.gen(function* () {
          yield* TestClock.adjust("5 seconds");
          assert.deepEqual(dispatched, []);
        }).pipe(Effect.provide(layer));
      }),
  );
});
