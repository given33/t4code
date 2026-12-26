import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { SyncedDraftEvent } from "@t3tools/contracts/t4/syncedDraft";
import * as Cause from "effect/Cause";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  advanceDraftPromotionRouteState,
  bufferSyncedDraftStream,
  classifySyncedDraftRpcFailure,
  createSyncedDraftScheduler,
  INITIAL_DRAFT_PROMOTION_ROUTE_STATE,
  promoteDraftThreadsFirst,
  resolvePromotedDraftThreadKeys,
  SYNCED_DRAFT_DEBOUNCE_MS,
  SYNCED_DRAFT_MAX_WAIT_MS,
  syncedDraftFingerprint,
  type SyncedDraftFlushOutcome,
  type SyncedDraftPayload,
} from "./syncedDrafts.ts";

const envId = EnvironmentId.make("env-1");
const threadId = ThreadId.make("thread-1");
const key = `${envId}:${threadId}`;

describe("createSyncedDraftScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-11-28T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces typing by 1.5s and enforces an 8s max-wait ceiling during continuous typing", () => {
    const flushed: Array<{ payload: SyncedDraftPayload; sourceClientId: string }> = [];
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-mac",
      onFlush: (payload, sourceClientId) => {
        flushed.push({ payload, sourceClientId });
      },
    });

    // Type continuously every 1s for 9s; max-wait flushes at 8s.
    for (let i = 1; i <= 8; i += 1) {
      scheduler.schedule(key, {
        environmentId: envId,
        threadId,
        text: `draft-${i}`,
        attachments: [],
      });
      vi.advanceTimersByTime(1_000);
    }

    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.payload.text).toBe("draft-8");
    expect(flushed[0]?.sourceClientId).toBe("client-mac");

    // Another edit flushes 1.5s after stopping.
    scheduler.schedule(key, {
      environmentId: envId,
      threadId,
      text: "draft-final",
      attachments: [],
    });
    vi.advanceTimersByTime(SYNCED_DRAFT_DEBOUNCE_MS - 1);
    expect(flushed).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(flushed).toHaveLength(2);
    expect(flushed[1]?.payload.text).toBe("draft-final");

    // Identical content is deduplicated.
    scheduler.schedule(key, {
      environmentId: envId,
      threadId,
      text: "draft-final",
      attachments: [],
    });
    vi.advanceTimersByTime(SYNCED_DRAFT_MAX_WAIT_MS);
    expect(flushed).toHaveLength(2);
    scheduler.dispose();
  });

  it("flushes immediately on attachment changes or explicit flushAll, and suppresses remote echo", () => {
    const flushed: SyncedDraftPayload[] = [];
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-ios",
      onFlush: (payload) => {
        flushed.push(payload);
      },
    });

    // Never sends initial empty draft.
    scheduler.schedule(key, { environmentId: envId, threadId, text: "   ", attachments: [] });
    scheduler.flushAll();
    expect(flushed).toHaveLength(0);

    // Immediate flush when attachment becomes ready.
    scheduler.schedule(
      key,
      {
        environmentId: envId,
        threadId,
        text: "check this screenshot",
        attachments: [
          {
            id: "att-1",
            type: "image",
            name: "screen.png",
            mimeType: "image/png",
            sizeBytes: 2048,
            uploadedAttachmentId: "pending-00000000-0000-4000-8000-000000000001",
          },
        ],
      },
      { immediate: true },
    );
    expect(flushed).toHaveLength(1);

    // Own echo is ignored; other device update is accepted.
    expect(scheduler.shouldApplyRemote(key, "client-ios", "2026-11-28T12:00:05.000Z")).toBe(false);
    expect(scheduler.shouldApplyRemote(key, "client-mac", "2026-11-28T12:00:05.000Z")).toBe(true);
    expect(scheduler.shouldApplyRemoteClear(key, null)).toBe(true);

    // Applying remote draft inside suppression does not echo back.
    scheduler.withRemoteSuppression(key, () => {
      scheduler.schedule(key, {
        environmentId: envId,
        threadId,
        text: "from mac",
        attachments: [],
      });
    });
    scheduler.markRemoteApplied(key, { text: "from mac", attachments: [] });
    vi.advanceTimersByTime(SYNCED_DRAFT_MAX_WAIT_MS);
    expect(flushed).toHaveLength(1);
    scheduler.dispose();
  });

  it("cancels an armed debounce timer when a never-synced draft is cleared before the debounce fires", () => {
    const flushed: SyncedDraftPayload[] = [];
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-ios",
      onFlush: (payload) => {
        flushed.push(payload);
      },
    });

    scheduler.schedule(key, {
      environmentId: envId,
      threadId,
      text: "quick message sent right away",
      attachments: [],
    });
    vi.advanceTimersByTime(500);

    // User sends the message before the 1.5s debounce fires.
    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "", attachments: [] },
      { immediate: true, isExplicitClear: true },
    );

    vi.advanceTimersByTime(SYNCED_DRAFT_MAX_WAIT_MS * 2);
    expect(flushed).toHaveLength(0);
    scheduler.dispose();
  });

  it("serializes clear strictly after an in-flight upsert so stale text cannot win on the server", async () => {
    const flushed: string[] = [];
    let resolveFirstUpsert: ((ok: boolean) => void) | null = null;
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-ios",
      onFlush: (payload) => {
        flushed.push(payload.text);
        if (flushed.length === 1) {
          return new Promise<boolean>((resolve) => {
            resolveFirstUpsert = resolve;
          });
        }
        return true;
      },
    });

    scheduler.schedule(key, {
      environmentId: envId,
      threadId,
      text: "in flight draft",
      attachments: [],
    });
    vi.advanceTimersByTime(SYNCED_DRAFT_DEBOUNCE_MS);
    expect(flushed).toEqual(["in flight draft"]);

    // User hits send while the first upsert is still in flight over the network.
    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "", attachments: [] },
      { immediate: true, isExplicitClear: true },
    );
    // Clear must wait until the in-flight upsert finishes instead of racing concurrently.
    expect(flushed).toEqual(["in flight draft"]);

    resolveFirstUpsert!(true);
    await Promise.resolve();
    await Promise.resolve();

    expect(flushed).toEqual(["in flight draft", ""]);
    scheduler.dispose();
  });

  it("retries an offline clear on reconnect and rejects stale snapshots older than the local clear", () => {
    let online = true;
    const flushed: string[] = [];
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-ios",
      jitterRatio: 0,
      onDiagnostic: () => {},
      onFlush: (payload): SyncedDraftFlushOutcome => {
        if (!online) return "offline";
        flushed.push(payload.text);
        return "ok";
      },
    });

    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "already synced", attachments: [] },
      { immediate: true },
    );
    expect(flushed).toEqual(["already synced"]);

    // Network drops right before user sends and clears the composer.
    online = false;
    vi.advanceTimersByTime(5_000);
    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "", attachments: [] },
      { immediate: true, isExplicitClear: true },
    );
    expect(flushed).toEqual(["already synced"]);
    expect(scheduler.isDirty(key)).toBe(true);

    // Offline must not spin automatic retry timers.
    vi.advanceTimersByTime(60_000);
    expect(flushed).toEqual(["already synced"]);

    // Reconnect snapshot arrives with the stale pre-send timestamp: must NOT overwrite local empty state.
    expect(scheduler.shouldApplyRemote(key, null, "2026-11-28T12:00:00.000Z")).toBe(false);

    online = true;
    scheduler.flushEnvironment(envId);
    expect(flushed).toEqual(["already synced", ""]);
    expect(scheduler.isDirty(key)).toBe(false);
    scheduler.dispose();
  });

  it("retries transient failures with bounded exponential backoff and flushes newer queued image updates after an earlier failure", async () => {
    const flushed: Array<{ text: string; attachmentCount: number }> = [];
    let resolveFirst!: (outcome: SyncedDraftFlushOutcome) => void;
    let attempt = 0;

    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-ios",
      retryDelaysMs: [2_000, 4_000, 8_000],
      jitterRatio: 0,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        attempt += 1;
        flushed.push({ text: payload.text, attachmentCount: payload.attachments.length });
        if (attempt === 1) {
          return new Promise<SyncedDraftFlushOutcome>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return "ok";
      },
    });

    // 1. First upsert starts in flight.
    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "initial", attachments: [] },
      { immediate: true },
    );
    expect(flushed).toEqual([{ text: "initial", attachmentCount: 0 }]);

    // 2. While first RPC is in flight, user attaches an image (queued as readyToFlush).
    scheduler.schedule(
      key,
      {
        environmentId: envId,
        threadId,
        text: "initial",
        attachments: [
          {
            id: "img-1",
            type: "image",
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 100,
            uploadedAttachmentId: "pending-00000000-0000-4000-8000-000000000001",
          },
        ],
      },
      { immediate: true },
    );

    // 3. First RPC fails transiently; newer queued image must NOT be replaced by older payload and MUST auto-retry.
    resolveFirst("transient_failure");
    await Promise.resolve();
    await Promise.resolve();

    // Rescheduling identical payload must not reset the retry timer.
    vi.advanceTimersByTime(1_000);
    scheduler.schedule(key, {
      environmentId: envId,
      threadId,
      text: "initial",
      attachments: [
        {
          id: "img-1",
          type: "image",
          name: "shot.png",
          mimeType: "image/png",
          sizeBytes: 100,
          uploadedAttachmentId: "pending-00000000-0000-4000-8000-000000000001",
        },
      ],
    });
    vi.advanceTimersByTime(1_000);

    expect(flushed).toEqual([
      { text: "initial", attachmentCount: 0 },
      { text: "initial", attachmentCount: 1 },
    ]);
    expect(scheduler.isDirty(key)).toBe(false);
    scheduler.dispose();
  });

  it("caps transient automatic retries and recovers on explicit flushEnvironment", () => {
    let shouldFail = true;
    let calls = 0;
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-ios",
      retryDelaysMs: [2_000, 4_000],
      jitterRatio: 0,
      onDiagnostic: () => {},
      onFlush: () => {
        calls += 1;
        return shouldFail ? "transient_failure" : "ok";
      },
    });

    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "will retry", attachments: [] },
      { immediate: true },
    );
    expect(calls).toBe(1);

    vi.advanceTimersByTime(2_000);
    expect(calls).toBe(2);

    vi.advanceTimersByTime(4_000);
    expect(calls).toBe(3);

    // Retries exhausted: no more automatic timers fire, but key stays dirty.
    vi.advanceTimersByTime(60_000);
    expect(calls).toBe(3);
    expect(scheduler.isDirty(key)).toBe(true);

    // Reconnect flush resets retry budget and succeeds.
    shouldFail = false;
    scheduler.flushEnvironment(envId);
    expect(calls).toBe(4);
    expect(scheduler.isDirty(key)).toBe(false);
    scheduler.dispose();
  });

  it("invalidates stale in-flight callbacks after markRemoteApplied or forgetKey", async () => {
    let resolveInFlight!: (outcome: SyncedDraftFlushOutcome) => void;
    const flushed: string[] = [];
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-ios",
      jitterRatio: 0,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload.text);
        if (flushed.length === 1) {
          return new Promise<SyncedDraftFlushOutcome>((resolve) => {
            resolveInFlight = resolve;
          });
        }
        return "ok";
      },
    });

    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "stale text", attachments: [] },
      { immediate: true },
    );
    expect(flushed).toEqual(["stale text"]);

    // Remote clear arrives while the local upsert is still in flight.
    scheduler.markRemoteApplied(key, null);

    // Stale in-flight failure (or success) resolves late: must NOT resurrect dirty state or overwrite ACK.
    resolveInFlight("transient_failure");
    await Promise.resolve();
    await Promise.resolve();

    expect(scheduler.isDirty(key)).toBe(false);
    vi.advanceTimersByTime(30_000);
    expect(flushed).toEqual(["stale text"]);
    scheduler.dispose();
  });

  it("does not refresh local clear timestamp on routine empty-draft scans", () => {
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-mac",
      onFlush: () => "ok",
    });

    // Routine scan of a settings-only empty draft at T+10s must NOT stamp lastLocalClearMsByKey.
    vi.advanceTimersByTime(10_000);
    scheduler.schedule(key, {
      environmentId: envId,
      threadId,
      text: "",
      attachments: [],
    });

    // A remote image sent at T+5s (normal network latency) MUST still be accepted.
    expect(scheduler.shouldApplyRemote(key, "client-ios", "2026-11-28T12:00:05.000Z")).toBe(true);
    scheduler.dispose();
  });

  it("keeps offline non-empty drafts dirty via recordOfflineDraft until flushEnvironment", () => {
    const flushed: SyncedDraftPayload[] = [];
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-ios",
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    scheduler.recordOfflineDraft(key, {
      environmentId: envId,
      threadId,
      text: "",
      attachments: [
        {
          id: "img-offline",
          type: "image",
          name: "offline.png",
          mimeType: "image/png",
          sizeBytes: 512,
          uploadedAttachmentId: "pending-00000000-0000-4000-8000-000000000009",
        },
      ],
    });

    expect(scheduler.isDirty(key)).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(flushed).toHaveLength(0);

    scheduler.flushEnvironment(envId);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.attachments[0]?.id).toBe("img-offline");
    expect(scheduler.isDirty(key)).toBe(false);
    scheduler.dispose();
  });

  it("normalizes mixed attachment ordering across Web and Mobile fingerprints", () => {
    const img = {
      id: "att-img",
      type: "image" as const,
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 100,
      uploadedAttachmentId: "pending-00000000-0000-4000-8000-000000000001",
    };
    const file = {
      id: "att-file",
      type: "file" as const,
      name: "doc.pdf",
      mimeType: "application/pdf",
      sizeBytes: 200,
      uploadedAttachmentId: "pending-00000000-0000-4000-8000-000000000002-pdf",
    };

    expect(syncedDraftFingerprint("hello", [img, file])).toBe(
      syncedDraftFingerprint("hello", [file, img]),
    );
  });

  it("delivers every event in a multi-item stream chunk via bufferSyncedDraftStream without Atom coalescing loss", async () => {
    vi.useRealTimers();
    const batch: ReadonlyArray<SyncedDraftEvent> = [
      { type: "snapshot", drafts: [] },
      {
        type: "upserted",
        draft: {
          threadId: ThreadId.make("thread-a"),
          text: "",
          revision: 1,
          sourceClientId: "iphone-1",
          updatedAt: IsoDateTime.make("2026-11-28T12:00:01.000Z"),
          attachments: [
            {
              id: "img-a",
              type: "image",
              name: "a.png",
              mimeType: "image/png",
              sizeBytes: 100,
              uploadedAttachmentId: "pending-00000000-0000-4000-8000-000000000001",
            },
          ],
        },
      },
      {
        type: "cleared",
        threadId: ThreadId.make("thread-b"),
        sourceClientId: "mac-1",
        updatedAt: IsoDateTime.make("2026-11-28T12:00:02.000Z"),
      },
    ];

    const runtime = Atom.runtime(Layer.empty);
    const registry = AtomRegistry.make();
    let seq = 0;
    const atom = runtime.atom(bufferSyncedDraftStream(Stream.fromIterable(batch), 1, () => ++seq));
    const received: Array<SyncedDraftEvent["type"]> = [];
    const complete = Promise.withResolvers<void>();
    const unsubscribe = registry.subscribe(
      atom,
      (result) => {
        if (AsyncResult.isSuccess(result)) {
          for (const item of result.value.drainEvents()) {
            received.push(item.event.type);
            if (received.length === batch.length) complete.resolve();
          }
        }
      },
      { immediate: true },
    );

    try {
      await complete.promise;
    } finally {
      unsubscribe();
    }
    expect(received).toEqual(["snapshot", "upserted", "cleared"]);
  });

  it("preserves dirty protection on permanent_failure, handles dispatch_guarded without false ACK, and invalidates lastAcked on lost responses", async () => {
    const flushed: string[] = [];
    let nextOutcome: SyncedDraftFlushOutcome = "permanent_failure";
    const scheduler = createSyncedDraftScheduler({
      selfClientId: "client-mac",
      jitterRatio: 0,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload.text);
        return nextOutcome;
      },
    });

    // 1. permanent_failure stops auto-retry yet keeps isDirty(key) === true so empty snapshots don't wipe local draft.
    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "bad payload", attachments: [] },
      { immediate: true },
    );
    expect(flushed).toEqual(["bad payload"]);
    expect(scheduler.isDirty(key)).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(flushed).toEqual(["bad payload"]);

    // 2. dispatch_guarded does not retry and does NOT mark the text as acked, so genuine re-typing still sends.
    nextOutcome = "dispatch_guarded";
    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "just sent", attachments: [] },
      { immediate: true },
    );
    expect(flushed).toEqual(["bad payload", "just sent"]);
    expect(scheduler.isDirty(key)).toBe(false);
    nextOutcome = "ok";
    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "just sent", attachments: [] },
      { immediate: true },
    );
    expect(flushed).toEqual(["bad payload", "just sent", "just sent"]);

    // 3. Acked A -> send B fails transiently (server may hold B) -> user reverts to A -> MUST still flush A!
    scheduler.schedule(
      key,
      { environmentId: envId, threadId, text: "A", attachments: [] },
      { immediate: true },
    );
    let resolveB!: (outcome: SyncedDraftFlushOutcome) => void;
    const scheduler2 = createSyncedDraftScheduler({
      selfClientId: "client-mac",
      jitterRatio: 0,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(`s2:${payload.text}`);
        if (payload.text === "B") {
          return new Promise<SyncedDraftFlushOutcome>((resolve) => {
            resolveB = resolve;
          });
        }
        return "ok";
      },
    });
    scheduler2.schedule(
      key,
      { environmentId: envId, threadId, text: "A", attachments: [] },
      { immediate: true },
    );
    scheduler2.schedule(
      key,
      { environmentId: envId, threadId, text: "B", attachments: [] },
      { immediate: true },
    );
    scheduler2.schedule(
      key,
      { environmentId: envId, threadId, text: "A", attachments: [] },
      { immediate: true },
    );
    resolveB("unknown");
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(2_000);
    expect(flushed.filter((entry) => entry.startsWith("s2:"))).toEqual(["s2:A", "s2:B", "s2:A"]);

    // 4. EnvironmentAuthorizationError classifies as auth_denied rather than transient retry loop.
    expect(
      classifySyncedDraftRpcFailure(Cause.fail({ _tag: "EnvironmentAuthorizationError" })),
    ).toBe("auth_denied");

    scheduler.dispose();
    scheduler2.dispose();
  });
});

describe("draft promotion route state & promoteDraftThreadsFirst", () => {
  const keyA = `${envId}:thread-a`;
  const keyB = `${envId}:thread-b`;
  const keyC = `${envId}:thread-c`;

  it("holds a freshly typed draft in place until leaving, keeps re-entered drafts at top, and drops on clear without re-bouncing", () => {
    // 1. Open thread A with no draft: typing, deleting, re-typing never promotes A.
    let state = advanceDraftPromotionRouteState(
      INITIAL_DRAFT_PROMOTION_ROUTE_STATE,
      keyA,
      new Set(),
    );
    state = advanceDraftPromotionRouteState(state, keyA, new Set([keyA]));
    expect([...resolvePromotedDraftThreadKeys(new Set([keyA]), state)]).toEqual([]);

    state = advanceDraftPromotionRouteState(state, keyA, new Set());
    state = advanceDraftPromotionRouteState(state, keyA, new Set([keyA]));
    expect([...resolvePromotedDraftThreadKeys(new Set([keyA]), state)]).toEqual([]);

    // 2. Switch to thread B: A's unsent draft promotes immediately (and cross-device draft C promotes too).
    const draftsAfterSwitch = new Set([keyA, keyC]);
    state = advanceDraftPromotionRouteState(state, keyB, draftsAfterSwitch);
    expect([...resolvePromotedDraftThreadKeys(draftsAfterSwitch, state)]).toEqual([keyA, keyC]);

    // 3. Re-enter A while it already has a draft: A stays promoted instead of dropping on click.
    state = advanceDraftPromotionRouteState(state, keyA, draftsAfterSwitch);
    expect([...resolvePromotedDraftThreadKeys(draftsAfterSwitch, state)]).toEqual([keyA, keyC]);

    // 4. Delete A's draft completely: A drops back immediately, and re-typing in the same visit won't bounce it back up.
    state = advanceDraftPromotionRouteState(state, keyA, new Set([keyC]));
    expect([...resolvePromotedDraftThreadKeys(new Set([keyC]), state)]).toEqual([keyC]);

    state = advanceDraftPromotionRouteState(state, keyA, draftsAfterSwitch);
    expect([...resolvePromotedDraftThreadKeys(draftsAfterSwitch, state)]).toEqual([keyC]);
  });

  it("stably promotes drafted threads to the top while honoring predicates", () => {
    const items = [
      { environmentId: envId, id: "thread-a", working: false },
      { environmentId: envId, id: "thread-b", working: true },
      { environmentId: envId, id: "thread-c", working: false },
    ];
    const promoted = new Set([keyB, keyC]);
    expect(
      promoteDraftThreadsFirst(items, promoted, (item) => !item.working).map((item) => item.id),
    ).toEqual(["thread-c", "thread-a", "thread-b"]);
  });
});
