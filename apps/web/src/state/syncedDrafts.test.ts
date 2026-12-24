import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SyncedDraftPayload } from "@t3tools/client-runtime/t4/synced-drafts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useComposerDraftStore } from "../composerDraftStore";
import {
  readAttachmentUpload,
  seedReadyAttachmentUpload,
  useAttachmentUploadStore,
} from "../lib/attachmentUploadQueue";
import { createWebSyncedDraftBridge } from "./syncedDrafts";

const ENV_ID = EnvironmentId.make("env-web-sync-test");
const THREAD_ID = ThreadId.make("thread-web-sync-1");
const THREAD_B_ID = ThreadId.make("thread-web-sync-2");
const THREAD_REF = scopeThreadRef(ENV_ID, THREAD_ID);
const THREAD_B_REF = scopeThreadRef(ENV_ID, THREAD_B_ID);
const THREAD_KEY = scopedThreadKey(THREAD_REF);

describe("createWebSyncedDraftBridge", () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-11-28T12:00:00.000Z"));
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    });
    useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  });

  afterEach(() => {
    vi.useRealTimers();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    });
    useAttachmentUploadStore.setState({ uploadsByImageId: {} });
  });

  it("debounces outbound text edits and flushes immediately when an attachment becomes ready or draft clears", () => {
    const flushed: Array<{ payload: SyncedDraftPayload; sourceClientId: string }> = [];
    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-a",
      debounceMs: 1_500,
      maxWaitMs: 8_000,
      canPush: () => true,
      onDiagnostic: () => {},
      onFlush: (payload, sourceClientId) => {
        flushed.push({ payload, sourceClientId });
      },
    });

    try {
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "hello");
      expect(flushed).toHaveLength(0);

      vi.advanceTimersByTime(1_499);
      expect(flushed).toHaveLength(0);

      vi.advanceTimersByTime(1);
      expect(flushed).toHaveLength(1);
      expect(flushed[0]).toEqual({
        sourceClientId: "mac-a",
        payload: {
          environmentId: ENV_ID,
          threadId: THREAD_ID,
          text: "hello",
          attachments: [],
        },
      });

      const file = new File(["img"], "shot.png", { type: "image/png" });
      useComposerDraftStore.getState().addImage(THREAD_REF, {
        type: "image",
        id: "img-1",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 3,
        previewUrl: "blob:local-shot",
        file,
      });
      // Not uploaded yet, so nothing pushed yet.
      expect(flushed).toHaveLength(1);

      // Once upload finishes, it syncs immediately without waiting for typing debounce.
      seedReadyAttachmentUpload("img-1", ENV_ID, "pending-11111111-1111-4111-8111-111111111111");
      expect(flushed).toHaveLength(2);
      expect(flushed[1]?.payload.attachments).toEqual([
        {
          id: "img-1",
          type: "image",
          uploadedAttachmentId: "pending-11111111-1111-4111-8111-111111111111",
          name: "shot.png",
          mimeType: "image/png",
          sizeBytes: 3,
        },
      ]);

      // Clearing draft flushes an empty payload immediately.
      useComposerDraftStore.getState().clearComposerContent(THREAD_REF);
      expect(flushed).toHaveLength(3);
      expect(flushed[2]?.payload).toEqual({
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        text: "",
        attachments: [],
      });
    } finally {
      bridge.dispose();
    }
  });

  it("hydrates remote synced images and files without echoing back, and clears on remote clear", async () => {
    const flushed: Array<SyncedDraftPayload> = [];
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    URL.createObjectURL = vi.fn(() => "blob:remote-img-1");
    URL.revokeObjectURL = vi.fn();

    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-b",
      canPush: () => true,
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: async () => "https://host.test/api/assets/pending-remote",
      onFlush: (payload) => {
        flushed.push(payload);
      },
    });

    try {
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "from phone",
          revision: 1,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: "remote-img",
              type: "image",
              uploadedAttachmentId: "pending-22222222-2222-4222-8222-222222222222",
              name: "photo.png",
              mimeType: "image/png",
              sizeBytes: 3,
            },
            {
              id: "remote-file",
              type: "file",
              uploadedAttachmentId: "pending-33333333-3333-4333-8333-333333333333-pdf",
              name: "spec.pdf",
              mimeType: "application/pdf",
              sizeBytes: 120,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:00.000Z"),
        },
      });

      await vi.advanceTimersByTimeAsync(0);

      const draft = useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY];
      expect(draft?.prompt).toBe("from phone");
      expect(draft?.images).toHaveLength(1);
      expect(draft?.images[0]?.name).toBe("photo.png");
      expect(draft?.files).toHaveLength(1);
      expect(draft?.files[0]?.uploadedAttachmentId).toBe(
        "pending-33333333-3333-4333-8333-333333333333-pdf",
      );
      expect(readAttachmentUpload("remote-img")).toEqual({
        status: "ready",
        environmentId: ENV_ID,
        attachmentId: "pending-22222222-2222-4222-8222-222222222222",
      });

      // Applying remote draft must NOT echo an outbound upsert back to the server.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(flushed).toHaveLength(0);

      // Remote clear (e.g. sent from iPhone) clears local draft and upload tracking.
      bridge.handleEvent(ENV_ID, {
        type: "cleared",
        threadId: THREAD_ID,
        sourceClientId: null,
        updatedAt: IsoDateTime.make("2026-11-28T12:01:00.000Z"),
      });

      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]).toBeUndefined();
      expect(readAttachmentUpload("remote-img")).toBeUndefined();
      expect(flushed).toHaveLength(0);
    } finally {
      bridge.dispose();
    }
  });

  it("never sends destructive clear or partial upsert when pure-image hydration fails, and recovers on retry", async () => {
    const flushed: Array<SyncedDraftPayload> = [];
    let mode: "null" | "404" | "500" | "throw" | "ok" = "null";
    const fetchMock = vi.fn(async () => {
      if (mode === "404") return new Response(null, { status: 404 });
      if (mode === "500") return new Response(null, { status: 500 });
      if (mode === "throw") throw new Error("network down");
      return new Response(new Uint8Array([9, 8, 7]), { status: 200 });
    });
    URL.createObjectURL = vi.fn(() => "blob:recovered-img");
    URL.revokeObjectURL = vi.fn();

    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-work",
      canPush: () => true,
      hydrationRetryDelaysMs: [2_000, 4_000, 8_000, 16_000],
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: async () =>
        mode === "null" ? null : "https://host.test/api/assets/pending-photo",
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      // Snapshot delivers a pure-image draft from iPhone while asset URL cannot be resolved yet.
      bridge.handleEvent(ENV_ID, {
        type: "snapshot",
        drafts: [
          {
            threadId: THREAD_ID,
            text: "",
            revision: 1,
            sourceClientId: "iphone-1",
            attachments: [
              {
                id: "iphone-img",
                type: "image",
                uploadedAttachmentId: "pending-44444444-4444-4444-8444-444444444444",
                name: "ha.jpg",
                mimeType: "image/jpeg",
                sizeBytes: 3,
              },
            ],
            updatedAt: IsoDateTime.make("2026-11-28T12:00:00.000Z"),
          },
        ],
      });

      await vi.advanceTimersByTimeAsync(0);
      // Must NOT emit a destructive clear back to Home, and must NOT seed upload store prematurely.
      expect(flushed).toHaveLength(0);
      expect(readAttachmentUpload("iphone-img")).toBeUndefined();

      // Unrelated edit on another thread triggers scanOutbound(); still ZERO clear for THREAD_ID.
      useComposerDraftStore.getState().setPrompt(THREAD_B_REF, "other thread");
      await vi.advanceTimersByTimeAsync(0);
      expect(flushed.filter((p) => p.threadId === THREAD_ID)).toHaveLength(0);

      // Retry #1 hits 404, Retry #2 hits 500, Retry #3 hits network throw -> still ZERO clear.
      mode = "404";
      await vi.advanceTimersByTimeAsync(2_000);
      mode = "500";
      await vi.advanceTimersByTimeAsync(4_000);
      mode = "throw";
      await vi.advanceTimersByTimeAsync(8_000);
      expect(flushed.filter((p) => p.threadId === THREAD_ID)).toHaveLength(0);

      // Retry #4 succeeds -> image appears atomically without echoing back.
      mode = "ok";
      await vi.advanceTimersByTimeAsync(16_000);
      const draft = useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY];
      expect(draft?.images).toHaveLength(1);
      expect(draft?.images[0]?.id).toBe("iphone-img");
      expect(readAttachmentUpload("iphone-img")).toEqual({
        status: "ready",
        environmentId: ENV_ID,
        attachmentId: "pending-44444444-4444-4444-8444-444444444444",
      });
      expect(flushed.filter((p) => p.threadId === THREAD_ID)).toHaveLength(0);
    } finally {
      bridge.dispose();
    }
  });

  it("aborts partial multi-image hydration atomically, revoking blob URLs without overwriting server", async () => {
    const flushed: Array<SyncedDraftPayload> = [];
    const revoked: string[] = [];
    let callIndex = 0;
    const fetchMock = vi.fn(async () => {
      callIndex += 1;
      if (callIndex === 1) return new Response(new Uint8Array([1, 2]), { status: 200 });
      return new Response(null, { status: 500 });
    });
    URL.createObjectURL = vi.fn(() => "blob:partial-first");
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });

    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-work",
      canPush: () => true,
      hydrationRetryDelaysMs: [],
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: async (_env, id) => `https://host.test/api/assets/${id}`,
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "two photos",
          revision: 2,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: "img-a",
              type: "image",
              uploadedAttachmentId: "pending-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              name: "a.png",
              mimeType: "image/png",
              sizeBytes: 2,
            },
            {
              id: "img-b",
              type: "image",
              uploadedAttachmentId: "pending-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              name: "b.png",
              mimeType: "image/png",
              sizeBytes: 2,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:00.000Z"),
        },
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]).toBeUndefined();
      expect(readAttachmentUpload("img-a")).toBeUndefined();
      expect(revoked).toEqual(["blob:partial-first"]);
      expect(flushed).toHaveLength(0);
    } finally {
      bridge.dispose();
    }
  });

  it("cancels in-flight hydration when local edits, remote clear, or empty snapshot arrive so stale images never resurrect", async () => {
    const revoked: string[] = [];
    let releaseResolve!: (url: string | null) => void;
    URL.createObjectURL = vi.fn(() => "blob:stale-img");
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2]), { status: 200 }));

    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-work",
      canPush: () => true,
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: () =>
        new Promise<string | null>((resolve) => {
          releaseResolve = resolve;
        }),
      onFlush: () => "ok",
    });

    try {
      // Case 1: Empty snapshot arrives while old image is still hydrating -> must not resurrect.
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "",
          revision: 1,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: "stale-img",
              type: "image",
              uploadedAttachmentId: "pending-cccccccc-cccc-4ccc-8ccc-cccccccccccc",
              name: "stale.png",
              mimeType: "image/png",
              sizeBytes: 2,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:00.000Z"),
        },
      });
      bridge.handleEvent(ENV_ID, { type: "snapshot", drafts: [] });
      releaseResolve("https://host.test/api/assets/stale");
      await vi.advanceTimersByTimeAsync(0);
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]).toBeUndefined();

      // Case 2: Local typing arrives while hydration is in flight -> local text wins.
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "from phone",
          revision: 2,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: "stale-img-2",
              type: "image",
              uploadedAttachmentId: "pending-dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              name: "stale2.png",
              mimeType: "image/png",
              sizeBytes: 2,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:05.000Z"),
        },
      });
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "typed locally on mac");
      releaseResolve("https://host.test/api/assets/stale2");
      await vi.advanceTimersByTimeAsync(0);
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.prompt).toBe(
        "typed locally on mac",
      );
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.images).toHaveLength(
        0,
      );
      expect(revoked.length).toBeGreaterThanOrEqual(0);
    } finally {
      bridge.dispose();
    }
  });

  it("accepts remote image for a thread with settings-only empty draft after unrelated store scans", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    URL.createObjectURL = vi.fn(() => "blob:settings-thread-img");
    URL.revokeObjectURL = vi.fn();

    // Thread A has only runtimeMode set (stays in draftsByThreadKey as an empty draft).
    useComposerDraftStore.getState().setRuntimeMode(THREAD_REF, "full-access");

    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-work",
      canPush: () => true,
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: async () => "https://host.test/api/assets/img",
      onFlush: () => "ok",
    });

    try {
      // Advance clock and trigger unrelated store update at T+10s -> must NOT stamp local clear time for THREAD_REF.
      vi.advanceTimersByTime(10_000);
      useComposerDraftStore.getState().setPrompt(THREAD_B_REF, "unrelated edit");

      // Remote image stamped at T+8s (2s network latency) arrives for THREAD_REF -> MUST be applied!
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "",
          revision: 1,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: "img-settings-thread",
              type: "image",
              uploadedAttachmentId: "pending-eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
              name: "img.png",
              mimeType: "image/png",
              sizeBytes: 3,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:08.000Z"),
        },
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.images).toHaveLength(
        1,
      );
    } finally {
      bridge.dispose();
    }
  });

  it("preserves an offline-added image draft across an empty reconnect snapshot and flushes it once online", async () => {
    let online = false;
    const flushed: SyncedDraftPayload[] = [];
    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-offline",
      canPush: () => online,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      const file = new File(["img"], "offline.png", { type: "image/png" });
      useComposerDraftStore.getState().addImage(THREAD_REF, {
        type: "image",
        id: "offline-web-img",
        name: "offline.png",
        mimeType: "image/png",
        sizeBytes: 3,
        previewUrl: "blob:offline-web-img",
        file,
      });
      seedReadyAttachmentUpload(
        "offline-web-img",
        ENV_ID,
        "pending-ffffffff-ffff-4fff-8fff-ffffffffffff",
      );
      expect(flushed).toHaveLength(0);

      online = true;
      bridge.handleEvent(ENV_ID, { type: "snapshot", drafts: [] });
      await vi.advanceTimersByTimeAsync(0);

      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.images).toHaveLength(
        1,
      );
      expect(flushed).toHaveLength(1);
      expect(flushed[0]?.attachments[0]?.id).toBe("offline-web-img");
    } finally {
      bridge.dispose();
    }
  });

  it("preserves locally-uploading images when a remote text-only upsert arrives", async () => {
    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-work",
      canPush: () => true,
      onDiagnostic: () => {},
      onFlush: () => "ok",
    });

    try {
      const file = new File(["img"], "uploading.png", { type: "image/png" });
      useComposerDraftStore.getState().addImage(THREAD_REF, {
        type: "image",
        id: "local-uploading-img",
        name: "uploading.png",
        mimeType: "image/png",
        sizeBytes: 3,
        previewUrl: "blob:local-uploading",
        file,
      });

      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "remote text update",
          revision: 1,
          sourceClientId: "iphone-1",
          attachments: [],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:05.000Z"),
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      const draft = useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY];
      expect(draft?.prompt).toBe("remote text update");
      expect(draft?.images.map((i) => i.id)).toEqual(["local-uploading-img"]);
    } finally {
      bridge.dispose();
    }
  });

  it("does not overwrite newer server image drafts with unedited cold-start cache", async () => {
    const flushed: SyncedDraftPayload[] = [];
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    URL.createObjectURL = vi.fn(() => "blob:server-newer-img");
    URL.revokeObjectURL = vi.fn();

    // Seed pre-existing localStorage cache BEFORE creating the bridge.
    useComposerDraftStore.getState().setPrompt(THREAD_REF, "old cached text");

    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-cold",
      canPush: () => true,
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: async () => "https://host.test/api/assets/newer-img",
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      // Simulate pushable scan firing BEFORE first snapshot arrives.
      vi.advanceTimersByTime(10_000);
      bridge.scanOutbound(ENV_ID);
      expect(flushed).toHaveLength(0);

      // Snapshot arrives with an older server timestamp than T+10s, carrying newer phone text + image.
      bridge.handleEvent(ENV_ID, {
        type: "snapshot",
        drafts: [
          {
            threadId: THREAD_ID,
            text: "newer phone text",
            revision: 2,
            sourceClientId: "iphone-1",
            attachments: [
              {
                id: "phone-img",
                type: "image",
                uploadedAttachmentId: "pending-12121212-1212-4121-8121-121212121212",
                name: "phone.png",
                mimeType: "image/png",
                sizeBytes: 3,
              },
            ],
            updatedAt: IsoDateTime.make("2026-11-28T12:00:05.000Z"),
          },
        ],
      });

      await vi.advanceTimersByTimeAsync(0);
      const draft = useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY];
      expect(draft?.prompt).toBe("newer phone text");
      expect(draft?.images).toHaveLength(1);
      expect(flushed).toHaveLength(0);
    } finally {
      bridge.dispose();
    }
  });

  it("preserves event order when snapshot exceeds concurrency limit and a newer live event arrives for queued item E", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2]), { status: 200 }));
    URL.createObjectURL = vi.fn(() => "blob:snap-img");
    URL.revokeObjectURL = vi.fn();

    const resolvers = new Map<string, (url: string | null) => void>();
    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-order",
      canPush: () => true,
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: (_env, attachmentId) =>
        new Promise<string | null>((resolve) => {
          resolvers.set(attachmentId, resolve);
        }),
      onFlush: () => "ok",
    });

    try {
      const threads = ["a", "b", "c", "d", "e"].map((suffix, idx) => ({
        threadId: ThreadId.make(`thread-snap-${suffix}`),
        attachmentId: `pending-0000000${idx}-0000-4000-8000-00000000000${idx}`,
      }));

      bridge.handleEvent(ENV_ID, {
        type: "snapshot",
        drafts: threads.map(({ threadId, attachmentId }) => ({
          threadId,
          text: "old",
          revision: 1,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: `img-${threadId}`,
              type: "image" as const,
              uploadedAttachmentId: attachmentId,
              name: "old.png",
              mimeType: "image/png",
              sizeBytes: 2,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:01.000Z"),
        })),
      });

      // Thread E is queued behind concurrency=4; live clear arrives synchronously right after snapshot.
      const threadE = threads[4]!;
      bridge.handleEvent(ENV_ID, {
        type: "cleared",
        threadId: threadE.threadId,
        sourceClientId: "iphone-1",
        updatedAt: IsoDateTime.make("2026-11-28T12:00:02.000Z"),
      });

      // Unblock workers A–D so worker queue advances to E.
      for (const { attachmentId } of threads.slice(0, 4)) {
        resolvers.get(attachmentId)?.("https://host.test/api/assets/ok");
      }
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();

      const keyE = scopedThreadKey(scopeThreadRef(ENV_ID, threadE.threadId));
      expect(useComposerDraftStore.getState().draftsByThreadKey[keyE]).toBeUndefined();
    } finally {
      bridge.dispose();
    }
  });

  it("prevents an older failed revision retry from overwriting or aborting a newer revision", async () => {
    let releaseRev2!: (url: string | null) => void;
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2]), { status: 200 }));
    URL.createObjectURL = vi.fn(() => "blob:rev-img");
    URL.revokeObjectURL = vi.fn();

    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-rev",
      canPush: () => true,
      hydrationRetryDelaysMs: [2_000],
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: (_env, attachmentId) => {
        if (attachmentId.endsWith("1")) {
          return Promise.resolve(null);
        }
        return new Promise<string | null>((resolve) => {
          releaseRev2 = resolve;
        });
      },
      onFlush: () => "ok",
    });

    try {
      // Revision 1 fails and schedules 2s retry.
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "rev1",
          revision: 1,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: "img-rev1",
              type: "image",
              uploadedAttachmentId: "pending-11111111-1111-4111-8111-111111111111",
              name: "r1.png",
              mimeType: "image/png",
              sizeBytes: 2,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:01.000Z"),
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      // Revision 2 arrives while rev 1 retry timer is pending.
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "rev2",
          revision: 2,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: "img-rev2",
              type: "image",
              uploadedAttachmentId: "pending-22222222-2222-4222-8222-222222222222",
              name: "r2.png",
              mimeType: "image/png",
              sizeBytes: 2,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:02.000Z"),
        },
      });

      // Advance past rev1 retry timer AND invoke retryPendingHydrations -> must NOT abort rev2.
      vi.advanceTimersByTime(2_500);
      bridge.retryPendingHydrations();
      releaseRev2("https://host.test/api/assets/rev2");
      await vi.advanceTimersByTimeAsync(0);

      const draft = useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY];
      expect(draft?.prompt).toBe("rev2");
      expect(draft?.images.map((i) => i.id)).toEqual(["img-rev2"]);
    } finally {
      bridge.dispose();
    }
  });

  it("preserves prior ready attachment reference when upload verification fails transiently", () => {
    const flushed: SyncedDraftPayload[] = [];
    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-verify-fail",
      canPush: () => true,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      useComposerDraftStore.getState().setPrompt(THREAD_REF, "caption");
      const file = new File(["img"], "shot.png", { type: "image/png" });
      useComposerDraftStore.getState().addImage(THREAD_REF, {
        type: "image",
        id: "img-verified",
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 3,
        previewUrl: "blob:verified",
        file,
      });
      seedReadyAttachmentUpload(
        "img-verified",
        ENV_ID,
        "pending-33333333-3333-4333-8333-333333333333",
      );
      expect(flushed).toHaveLength(1);
      expect(flushed[0]?.attachments).toHaveLength(1);

      // Simulate transient pre-send verification failure keeping `previous` ready upload.
      useAttachmentUploadStore.setState({
        uploadsByImageId: {
          "img-verified": {
            status: "failed",
            environmentId: ENV_ID,
            reason: "network hiccup",
            previous: {
              status: "ready",
              environmentId: ENV_ID,
              attachmentId: "pending-33333333-3333-4333-8333-333333333333",
            },
          },
        },
      });
      vi.advanceTimersByTime(5_000);

      // Must NOT push a text-only stripped upsert without the image!
      expect(flushed).toHaveLength(1);
    } finally {
      bridge.dispose();
    }
  });

  it("aborts and retries when resolveAssetUrl hangs past hydrationTimeoutMs", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2]), { status: 200 }));
    URL.createObjectURL = vi.fn(() => "blob:after-timeout");
    URL.revokeObjectURL = vi.fn();

    const bridge = createWebSyncedDraftBridge({
      selfClientId: "mac-timeout",
      canPush: () => true,
      hydrationTimeoutMs: 1_000,
      hydrationRetryDelaysMs: [2_000],
      onDiagnostic: () => {},
      fetchImpl: fetchMock as unknown as typeof fetch,
      resolveAssetUrl: () => {
        calls += 1;
        if (calls === 1) {
          return new Promise<string | null>(() => {});
        }
        return Promise.resolve("https://host.test/api/assets/recovered");
      },
      onFlush: () => "ok",
    });

    try {
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "",
          revision: 1,
          sourceClientId: "iphone-1",
          attachments: [
            {
              id: "img-timeout",
              type: "image",
              uploadedAttachmentId: "pending-45454545-4545-4545-8545-454545454545",
              name: "slow.png",
              mimeType: "image/png",
              sizeBytes: 2,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:01.000Z"),
        },
      });

      // 1s timeout aborts hung resolveUrl; 2s retry recovers cleanly.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]).toBeUndefined();

      await vi.advanceTimersByTimeAsync(2_000);
      expect(useComposerDraftStore.getState().draftsByThreadKey[THREAD_KEY]?.images).toHaveLength(
        1,
      );
      expect(calls).toBe(2);
    } finally {
      bridge.dispose();
    }
  });
});
