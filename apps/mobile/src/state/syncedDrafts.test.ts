import { EnvironmentId, IsoDateTime, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SyncedDraftPayload } from "@t3tools/client-runtime/t4/synced-drafts";
import * as Schema from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: vi.fn(() => ({ remove: vi.fn() })),
  },
}));
vi.mock("./assets", () => ({
  refreshAssetUrl: vi.fn(async () => null),
}));
vi.mock("../connection/runtime", async () => {
  const { Atom } = await import("effect/reactivity");
  const Layer = await import("effect/Layer");
  return {
    connectionAtomRuntime: Atom.runtime(Layer.empty),
  };
});
vi.mock("./workspace", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    workspaceConnections: { environmentsAtom: Atom.make([]) },
  };
});
vi.mock("./server", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environmentServerConfigsAtom: Atom.make(new Map()),
  };
});
vi.mock("./session", async () => {
  const { Atom } = await import("effect/reactivity");
  const { AsyncResult } = await import("effect/reactivity");
  return {
    environmentSession: {
      sessionStateAtom: Atom.family(() => Atom.make(AsyncResult.initial())),
    },
    readEnvironmentScope: () => true,
    sessionHasScope: () => true,
  };
});
vi.mock("../features/sharing/incoming-share-storage", () => ({
  loadIncomingShareDrafts: async () => [],
}));
vi.mock("expo-file-system", () => {
  class Directory {
    readonly uri: string;
    constructor(parent: string | { uri: string }, name?: string) {
      this.uri = [typeof parent === "string" ? parent : parent.uri, name].filter(Boolean).join("/");
    }
    create() {}
    list() {
      return [];
    }
  }
  class File {
    readonly uri: string;
    readonly name: string;
    readonly parentDirectory: Directory;
    readonly exists = false;
    constructor(parent: string | { uri: string }, name?: string) {
      this.uri = [typeof parent === "string" ? parent : parent.uri, name].filter(Boolean).join("/");
      this.name = this.uri.split("/").at(-1) ?? "file";
      this.parentDirectory = new Directory(this.uri.slice(0, this.uri.lastIndexOf("/")));
    }
    async text() {
      return "";
    }
    create() {}
    write() {}
    moveSync() {}
    delete() {}
  }
  return {
    Directory,
    File,
    Paths: { document: { uri: "file:///documents" }, cache: { uri: "file:///cache" } },
  };
});

import { DraftComposerAttachmentSchema } from "../lib/composer-image-schema";
import { appAtomRegistry } from "./atom-registry";
import { createMobileSyncedDraftBridge } from "./syncedDrafts";
import {
  clearComposerDraftContent,
  composerDraftsAtom,
  setComposerDraftText,
} from "./use-composer-drafts";

const ENV_ID = EnvironmentId.make("env-mobile-sync-test");
const ENV_B_ID = EnvironmentId.make("env-mobile-sync-other");
const THREAD_ID = ThreadId.make("thread-mobile-sync-1");
const THREAD_B_ID = ThreadId.make("thread-mobile-sync-2");
const THREAD_KEY = scopedThreadKey(scopeThreadRef(ENV_ID, THREAD_ID));

describe("createMobileSyncedDraftBridge", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    appAtomRegistry.set(composerDraftsAtom, {});
  });

  afterEach(() => {
    vi.useRealTimers();
    appAtomRegistry.set(composerDraftsAtom, {});
  });

  it("accepts remote-synced image and file attachments in the persisted draft schema", () => {
    const decode = Schema.decodeUnknownSync(DraftComposerAttachmentSchema);
    expect(
      decode({
        id: "img-remote",
        type: "image",
        name: "photo.png",
        mimeType: "image/png",
        sizeBytes: 1024,
        previewUri: "https://host.test/api/assets/1",
        uploadedAttachmentId: "pending-11111111-1111-4111-8111-111111111111",
        uploadEnvironmentId: ENV_ID,
      }),
    ).toMatchObject({ id: "img-remote", type: "image" });

    expect(
      decode({
        id: "file-remote",
        type: "file",
        name: "notes.pdf",
        mimeType: "application/pdf",
        sizeBytes: 2048,
        uploadedAttachmentId: "pending-22222222-2222-4222-8222-222222222222-pdf",
        uploadEnvironmentId: ENV_ID,
      }),
    ).toMatchObject({ id: "file-remote", type: "file" });
  });

  it("debounces outbound text edits and flushes immediately on clear", () => {
    const flushed: Array<{ payload: SyncedDraftPayload; sourceClientId: string }> = [];
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-a",
      debounceMs: 1_500,
      maxWaitMs: 8_000,
      canPush: () => true,
      onDiagnostic: () => {},
      onFlush: (payload, sourceClientId) => {
        flushed.push({ payload, sourceClientId });
      },
    });

    try {
      setComposerDraftText(THREAD_KEY, "typing on ios");
      expect(flushed).toHaveLength(0);

      vi.advanceTimersByTime(1_500);
      expect(flushed).toHaveLength(1);
      expect(flushed[0]).toEqual({
        sourceClientId: "iphone-a",
        payload: {
          environmentId: ENV_ID,
          threadId: THREAD_ID,
          text: "typing on ios",
          attachments: [],
        },
      });

      clearComposerDraftContent(THREAD_KEY);
      vi.advanceTimersByTime(250);
      expect(flushed).toHaveLength(2);
      expect(flushed[1]?.payload).toEqual({
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        text: "",
        attachments: [],
      });
    } finally {
      bridge.dispose();
    }
  });

  it("applies remote synced drafts with image preview URLs without echoing back, and clears on remote clear", async () => {
    const flushed: Array<SyncedDraftPayload> = [];
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-b",
      canPush: () => true,
      onDiagnostic: () => {},
      resolveImageUrl: async () => "https://host.test/api/assets/pending-remote",
      onFlush: (payload) => {
        flushed.push(payload);
      },
    });

    try {
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "draft from mac",
          revision: 1,
          sourceClientId: "mac-1",
          attachments: [
            {
              id: "mac-img-1",
              type: "image",
              uploadedAttachmentId: "pending-44444444-4444-4444-8444-444444444444",
              name: "screen.png",
              mimeType: "image/png",
              sizeBytes: 512,
            },
            {
              id: "mac-file-1",
              type: "file",
              uploadedAttachmentId: "pending-55555555-5555-4555-8555-555555555555-pdf",
              name: "plan.pdf",
              mimeType: "application/pdf",
              sizeBytes: 4096,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:00.000Z"),
        },
      });

      await vi.advanceTimersByTimeAsync(0);

      const stored = appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY];
      expect(stored?.text).toBe("draft from mac");
      expect(stored?.attachments).toHaveLength(2);
      expect(stored?.attachments[0]).toMatchObject({
        id: "mac-img-1",
        type: "image",
        previewUri: "https://host.test/api/assets/pending-remote",
        uploadedAttachmentId: "pending-44444444-4444-4444-8444-444444444444",
        uploadEnvironmentId: ENV_ID,
      });
      expect(stored?.attachments[1]).toMatchObject({
        id: "mac-file-1",
        type: "file",
        uploadedAttachmentId: "pending-55555555-5555-4555-8555-555555555555-pdf",
        uploadEnvironmentId: ENV_ID,
      });

      await vi.advanceTimersByTimeAsync(10_000);
      expect(flushed).toHaveLength(0);

      bridge.handleEvent(ENV_ID, {
        type: "cleared",
        threadId: THREAD_ID,
        sourceClientId: null,
        updatedAt: IsoDateTime.make("2026-11-28T12:02:00.000Z"),
      });

      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]).toBeUndefined();
      expect(flushed).toHaveLength(0);
    } finally {
      bridge.dispose();
    }
  });

  it("does not resurrect a draft sent before debounce or cleared while briefly offline", async () => {
    vi.setSystemTime(Date.parse("2026-11-28T12:00:00.000Z"));
    let online = true;
    const flushed: Array<SyncedDraftPayload> = [];
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-race",
      debounceMs: 1_500,
      maxWaitMs: 8_000,
      canPush: () => online,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload);
        return true;
      },
    });

    try {
      // 1. Type and send before the 1.5s debounce fires: armed timer must be cancelled.
      setComposerDraftText(THREAD_KEY, "sent immediately");
      vi.advanceTimersByTime(400);
      clearComposerDraftContent(THREAD_KEY);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(flushed).toHaveLength(0);

      // 2. Sync a draft, go offline, send/clear, then reconnect with a stale server snapshot.
      setComposerDraftText(THREAD_KEY, "sent while offline");
      await vi.advanceTimersByTimeAsync(1_500);
      expect(flushed.map((p) => p.text)).toEqual(["sent while offline"]);

      online = false;
      vi.advanceTimersByTime(2_000);
      clearComposerDraftContent(THREAD_KEY);
      vi.advanceTimersByTime(250);
      expect(flushed.map((p) => p.text)).toEqual(["sent while offline"]);

      // Reconnect: server still has the pre-send draft in its snapshot.
      online = true;
      bridge.handleEvent(ENV_ID, {
        type: "snapshot",
        drafts: [
          {
            threadId: THREAD_ID,
            text: "sent while offline",
            revision: 1,
            sourceClientId: "iphone-race",
            attachments: [],
            updatedAt: IsoDateTime.make("2026-11-28T12:00:11.900Z"),
          },
        ],
      });
      await vi.advanceTimersByTimeAsync(0);

      // Local draft stays cleared and pending clear is flushed to wipe the server.
      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]).toBeUndefined();
      expect(flushed.map((p) => p.text)).toEqual(["sent while offline", ""]);
    } finally {
      bridge.dispose();
    }
  });

  it("defers remote upserts during active typing and aborts if user types while hydrating attachments", async () => {
    vi.setSystemTime(Date.parse("2026-11-28T12:00:00.000Z"));
    let releaseResolveImage!: (url: string | null) => void;
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-active",
      debounceMs: 2_000,
      canPush: () => true,
      onDiagnostic: () => {},
      resolveImageUrl: () =>
        new Promise<string | null>((resolve) => {
          releaseResolveImage = resolve;
        }),
      onFlush: () => true,
    });

    try {
      // 1. User types locally; a remote upsert arriving 100ms later (inside the 250ms coalesce
      // window) must NOT immediately overwrite active IME/dictation input.
      setComposerDraftText(THREAD_KEY, "正在语音输入");
      vi.advanceTimersByTime(100);
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "remote edit from desktop",
          revision: 2,
          sourceClientId: "mac-desktop",
          attachments: [],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:05.000Z"),
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]?.text).toBe("正在语音输入");

      // 2. Start a remote upsert with an attachment when idle, then type before hydration resolves.
      clearComposerDraftContent(THREAD_KEY);
      vi.advanceTimersByTime(4_000);
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "remote with image",
          revision: 3,
          sourceClientId: "mac-desktop",
          attachments: [
            {
              id: "img-1",
              type: "image",
              uploadedAttachmentId: "pending-66666666-6666-4666-8666-666666666666",
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 128,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:10.000Z"),
        },
      });

      // User starts typing while attachment URL is still hydrating.
      setComposerDraftText(THREAD_KEY, "本地刚打的字");
      releaseResolveImage("https://host.test/api/assets/shot.png");
      await vi.advanceTimersByTimeAsync(0);

      // Must preserve local typing rather than clobbering it with the hydrated remote draft.
      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]?.text).toBe("本地刚打的字");
    } finally {
      bridge.dispose();
    }
  });

  it("flushes first-scan pure-image uploads immediately and never drops pending local changes when another environment applies a remote update", async () => {
    const flushed: SyncedDraftPayload[] = [];
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-upload",
      debounceMs: 2_000,
      scanCoalesceMs: 250,
      canPush: () => true,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      // 1. Uploading image (no uploadedAttachmentId yet) must NOT emit a spurious clear.
      appAtomRegistry.set(composerDraftsAtom, {
        [THREAD_KEY]: {
          text: "",
          attachments: [
            {
              id: "ios-img-1",
              type: "image",
              name: "photo.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 2048,
              previewUri: "file:///tmp/photo.jpg",
            },
          ],
        },
      });
      vi.advanceTimersByTime(300);
      expect(flushed).toHaveLength(0);

      // 2. Upload completes with ready uploadedAttachmentId (first ready scan, no text typed).
      // Even if another environment pushes a remote update concurrently, Thread A's image MUST flush.
      appAtomRegistry.set(composerDraftsAtom, {
        [THREAD_KEY]: {
          text: "",
          attachments: [
            {
              id: "ios-img-1",
              type: "image",
              name: "photo.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 2048,
              previewUri: "file:///tmp/photo.jpg",
              uploadedAttachmentId: "pending-77777777-7777-4777-8777-777777777777",
              uploadEnvironmentId: ENV_ID,
            },
          ],
        },
      });
      bridge.handleEvent(ENV_B_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_B_ID,
          text: "concurrent work update",
          revision: 1,
          sourceClientId: "mac-work",
          attachments: [],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:05.000Z"),
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      expect(flushed).toHaveLength(1);
      expect(flushed[0]).toEqual({
        environmentId: ENV_ID,
        threadId: THREAD_ID,
        text: "",
        attachments: [
          {
            id: "ios-img-1",
            type: "image",
            name: "photo.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 2048,
            uploadedAttachmentId: "pending-77777777-7777-4777-8777-777777777777",
          },
        ],
      });
    } finally {
      bridge.dispose();
    }
  });

  it("preserves an offline-added image draft across an empty reconnect snapshot and flushes it once online", async () => {
    let online = false;
    const flushed: SyncedDraftPayload[] = [];
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-offline",
      canPush: () => online,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      appAtomRegistry.set(composerDraftsAtom, {
        [THREAD_KEY]: {
          text: "",
          attachments: [
            {
              id: "offline-img-1",
              type: "image",
              name: "photo.jpg",
              mimeType: "image/jpeg",
              sizeBytes: 1024,
              previewUri: "file:///tmp/offline.jpg",
              uploadedAttachmentId: "pending-88888888-8888-4888-8888-888888888888",
              uploadEnvironmentId: ENV_ID,
            },
          ],
        },
      });
      expect(flushed).toHaveLength(0);

      online = true;
      bridge.handleEvent(ENV_ID, { type: "snapshot", drafts: [] });
      await vi.advanceTimersByTimeAsync(0);

      // Must NOT wipe the local offline image draft; must upload it to the server.
      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]?.attachments).toHaveLength(1);
      expect(flushed).toHaveLength(1);
      expect(flushed[0]?.attachments[0]?.id).toBe("offline-img-1");
    } finally {
      bridge.dispose();
    }
  });

  it("retries failed remote image preview resolution and recovers previewUri without echoing back", async () => {
    let attempts = 0;
    const flushed: SyncedDraftPayload[] = [];
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-preview",
      canPush: () => true,
      onDiagnostic: () => {},
      resolveImageUrl: async () => {
        attempts += 1;
        return attempts === 1 ? null : "https://host.test/api/assets/recovered";
      },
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
          text: "",
          revision: 1,
          sourceClientId: "mac-1",
          attachments: [
            {
              id: "remote-img-retry",
              type: "image",
              uploadedAttachmentId: "pending-99999999-9999-4999-8999-999999999999",
              name: "shot.png",
              mimeType: "image/png",
              sizeBytes: 512,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:00.000Z"),
        },
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]?.attachments[0]).toMatchObject({
        id: "remote-img-retry",
        previewUri: "",
      });

      await vi.advanceTimersByTimeAsync(2_000);
      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]?.attachments[0]).toMatchObject({
        id: "remote-img-retry",
        previewUri: "https://host.test/api/assets/recovered",
      });
      expect(flushed).toHaveLength(0);
    } finally {
      bridge.dispose();
    }
  });

  it("preserves persisted syncPending offline drafts across restart and empty snapshot while clearing already-synced drafts", async () => {
    const flushed: SyncedDraftPayload[] = [];
    const keyUnsynced = THREAD_KEY;
    const keySynced = scopedThreadKey(scopeThreadRef(ENV_ID, THREAD_B_ID));

    // Simulate persisted drafts loaded from disk at cold start before bridge attaches.
    appAtomRegistry.set(composerDraftsAtom, {
      [keyUnsynced]: {
        text: "written offline before restart",
        attachments: [],
        syncPending: true,
      },
      [keySynced]: {
        text: "already synced and sent on desktop",
        attachments: [],
      },
    });

    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-restart",
      canPush: () => true,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      bridge.handleEvent(ENV_ID, { type: "snapshot", drafts: [] });
      await vi.advanceTimersByTimeAsync(0);

      // Unsynced offline draft survives empty snapshot and flushes to server (and clears syncPending).
      expect(appAtomRegistry.get(composerDraftsAtom)[keyUnsynced]?.text).toBe(
        "written offline before restart",
      );
      expect(appAtomRegistry.get(composerDraftsAtom)[keyUnsynced]?.syncPending).toBeUndefined();
      // Already-synced draft is cleanly removed by authoritative empty snapshot.
      expect(appAtomRegistry.get(composerDraftsAtom)[keySynced]).toBeUndefined();
      expect(flushed).toEqual([
        {
          environmentId: ENV_ID,
          threadId: THREAD_ID,
          text: "written offline before restart",
          attachments: [],
        },
      ]);
    } finally {
      bridge.dispose();
    }
  });

  it("prevents an older failed preview retry from overwriting a newer remote revision", async () => {
    let releaseRev2!: (url: string | null) => void;
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-rev",
      canPush: () => true,
      onDiagnostic: () => {},
      resolveImageUrl: (_env, attachmentId) => {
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
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "rev1",
          revision: 1,
          sourceClientId: "mac-1",
          attachments: [
            {
              id: "img-r1",
              type: "image",
              uploadedAttachmentId: "pending-11111111-1111-4111-8111-111111111111",
              name: "r1.png",
              mimeType: "image/png",
              sizeBytes: 100,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:01.000Z"),
        },
      });
      await vi.advanceTimersByTimeAsync(0);

      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "rev2",
          revision: 2,
          sourceClientId: "mac-1",
          attachments: [
            {
              id: "img-r2",
              type: "image",
              uploadedAttachmentId: "pending-22222222-2222-4222-8222-222222222222",
              name: "r2.png",
              mimeType: "image/png",
              sizeBytes: 100,
            },
          ],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:02.000Z"),
        },
      });

      vi.advanceTimersByTime(2_500);
      releaseRev2("https://host.test/api/assets/rev2");
      await vi.advanceTimersByTimeAsync(0);

      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]?.text).toBe("rev2");
      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]?.attachments[0]?.id).toBe(
        "img-r2",
      );
    } finally {
      bridge.dispose();
    }
  });

  it("does not allow a deferred older remote update to roll back a local edit after it acks", async () => {
    vi.setSystemTime(Date.parse("2026-11-28T12:00:10.000Z"));
    const flushed: SyncedDraftPayload[] = [];
    const bridge = createMobileSyncedDraftBridge({
      selfClientId: "iphone-defer",
      debounceMs: 1_500,
      canPush: () => true,
      onDiagnostic: () => {},
      onFlush: (payload) => {
        flushed.push(payload);
        return "ok";
      },
    });

    try {
      setComposerDraftText(THREAD_KEY, "fresh local input");
      vi.advanceTimersByTime(100);

      // Older remote event (timestamp earlier than local edit at 12:00:10) arrives during quiet window.
      bridge.handleEvent(ENV_ID, {
        type: "upserted",
        draft: {
          threadId: THREAD_ID,
          text: "older remote text",
          revision: 1,
          sourceClientId: "mac-1",
          attachments: [],
          updatedAt: IsoDateTime.make("2026-11-28T12:00:09.500Z"),
        },
      });

      // Local edit flushes & ACKs at 1.5s, then 3s quiet window expires.
      await vi.advanceTimersByTimeAsync(4_000);
      expect(flushed.map((p) => p.text)).toEqual(["fresh local input"]);
      expect(appAtomRegistry.get(composerDraftsAtom)[THREAD_KEY]?.text).toBe("fresh local input");
    } finally {
      bridge.dispose();
    }
  });
});
