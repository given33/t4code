// oxlint-disable effecttsgo/node-builtin-import -- The sweep fixture sets file mtimes and holds a separate SQLite connection across the read.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { createPendingAttachmentId, sweepStalePendingAttachments } from "../../attachmentStore.ts";
import * as T4Sqlite from "../persistence/T4Sqlite.ts";
import { readSyncedDraftPendingAttachmentIds } from "./referencedPendingAttachments.ts";
import * as SyncedDraftService from "./SyncedDraftService.ts";

const layerMemoryService = SyncedDraftService.layer.pipe(Layer.provide(T4Sqlite.layerMemory));

it.layer(layerMemoryService)("SyncedDraftService", (it) => {
  it.effect("upserts, bumps revision, streams live updates, and clears on empty content", () =>
    Effect.gen(function* () {
      const service = yield* SyncedDraftService.SyncedDraftService;
      const threadId = ThreadId.make("thread-sync-1");
      const attachmentId = createPendingAttachmentId();

      const collectedFiber = yield* service
        .subscribe()
        .pipe(Stream.take(4), Stream.runCollect, Effect.forkChild);
      yield* Effect.yieldNow;

      const first = yield* service.upsert({
        threadId,
        text: "Draft from iPhone",
        attachments: [
          {
            id: "img-1",
            type: "image",
            name: "screenshot.png",
            mimeType: "image/png",
            sizeBytes: 1234,
            uploadedAttachmentId: attachmentId,
          },
        ],
        sourceClientId: "client-ios",
      });
      assert.isNotNull(first.draft);
      assert.equal(first.draft?.revision, 1);
      assert.equal(first.draft?.attachments.length, 1);

      const second = yield* service.upsert({
        threadId,
        text: "Draft updated on Mac",
        attachments: [],
        sourceClientId: "client-mac",
      });
      assert.equal(second.draft?.revision, 2);
      assert.equal(second.draft?.text, "Draft updated on Mac");

      // Empty text + empty attachments clears the stored draft and broadcasts cleared.
      const cleared = yield* service.upsert({
        threadId,
        text: "   ",
        attachments: [],
        sourceClientId: "client-mac",
      });
      assert.isNull(cleared.draft);

      const events = yield* Fiber.join(collectedFiber);
      assert.equal(events.length, 4);
      assert.equal(events[0]?.type, "snapshot");
      assert.equal(events[1]?.type, "upserted");
      assert.equal(events[2]?.type, "upserted");
      assert.equal(events[3]?.type, "cleared");
      if (events[3]?.type === "cleared") {
        assert.equal(events[3].threadId, threadId);
      }

      const remaining = yield* service.listAll();
      assert.equal(remaining.length, 0);
    }),
  );

  it.effect("rejects non-pending attachment ids", () =>
    Effect.gen(function* () {
      const service = yield* SyncedDraftService.SyncedDraftService;
      const result = yield* service
        .upsert({
          threadId: ThreadId.make("thread-sync-bad"),
          text: "hello",
          attachments: [
            {
              id: "bad-1",
              type: "image",
              name: "evil.png",
              mimeType: "image/png",
              sizeBytes: 100,
              uploadedAttachmentId: "../etc/passwd",
            },
          ],
        })
        .pipe(Effect.result);
      assert.equal(result._tag, "Failure");
    }),
  );

  it.effect(
    "drops stale in-flight upserts matching a just-dispatched text or image message while allowing new follow-up drafts",
    () =>
      Effect.gen(function* () {
        const service = yield* SyncedDraftService.SyncedDraftService;
        const threadId = ThreadId.make("thread-sync-dispatch-guard");
        const sentAttachmentId = createPendingAttachmentId();
        const nextAttachmentId = createPendingAttachmentId();

        const collectedFiber = yield* service
          .subscribe()
          .pipe(Stream.take(4), Stream.runCollect, Effect.forkChild);
        yield* Effect.yieldNow;

        // 1. Dispatch text-only message: stale in-flight retry with exact text is dropped.
        yield* service.clearOnMessageDispatch({
          threadId,
          dispatchedText: "fix the splash flare",
        });

        const stale = yield* service.upsert({
          threadId,
          text: "fix the splash flare",
          attachments: [],
          sourceClientId: "client-ios",
        });
        assert.isNull(stale.draft);
        assert.equal((yield* service.listAll()).length, 0);

        // 2. Dispatch pure-image message with real Web ATTACHMENT_ONLY_BOOTSTRAP_PROMPT:
        // stale in-flight retry with empty draft text + same image is dropped EVEN AFTER a new draft arrives.
        yield* service.clearOnMessageDispatch({
          threadId,
          dispatchedText: ATTACHMENT_ONLY_BOOTSTRAP_PROMPT,
          dispatchedAttachmentIds: [sentAttachmentId],
        });

        // A genuinely new follow-up image draft immediately syncs as normal.
        const next = yield* service.upsert({
          threadId,
          text: "next follow-up question",
          attachments: [
            {
              id: "img-next",
              type: "image",
              name: "next.png",
              mimeType: "image/png",
              sizeBytes: 512,
              uploadedAttachmentId: nextAttachmentId,
            },
          ],
          sourceClientId: "client-ios",
        });
        assert.isNotNull(next.draft);
        assert.equal(next.draft?.text, "next follow-up question");
        assert.equal(next.draft?.attachments[0]?.uploadedAttachmentId, nextAttachmentId);

        // Even after a new draft was saved, a late stale retry for the just-dispatched image is still dropped.
        const staleImage = yield* service.upsert({
          threadId,
          text: "",
          attachments: [
            {
              id: "img-sent",
              type: "image",
              name: "sent.png",
              mimeType: "image/png",
              sizeBytes: 512,
              uploadedAttachmentId: sentAttachmentId,
            },
          ],
          sourceClientId: "client-ios",
        });
        assert.isNull(staleImage.draft);
        const stored = yield* service.listAll();
        assert.equal(stored.length, 1);
        assert.equal(stored[0]?.text, "next follow-up question");

        const events = yield* Fiber.join(collectedFiber);
        assert.equal(events[0]?.type, "snapshot");
        assert.equal(events[1]?.type, "cleared");
        assert.equal(events[2]?.type, "cleared");
        assert.equal(events[3]?.type, "upserted");
      }),
  );
});

it.effect("preserves pending attachments referenced by synced drafts during 24h sweep", () =>
  Effect.gen(function* () {
    const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-draft-sweep-"));
    try {
      const attachmentsDir = NodePath.join(tempDir, "attachments");
      NodeFS.mkdirSync(attachmentsDir, { recursive: true });
      const dbPath = NodePath.join(tempDir, "t4", "t4.sqlite");

      const referencedId = createPendingAttachmentId();
      const orphanId = createPendingAttachmentId();
      const referencedFile = NodePath.join(attachmentsDir, `${referencedId}.png`);
      const orphanFile = NodePath.join(attachmentsDir, `${orphanId}.png`);
      NodeFS.writeFileSync(referencedFile, Buffer.from([1, 2, 3]));
      NodeFS.writeFileSync(orphanFile, Buffer.from([4, 5, 6]));

      // Persist a synced draft referencing `referencedId`.
      yield* Effect.gen(function* () {
        const service = yield* SyncedDraftService.SyncedDraftService;
        yield* service.upsert({
          threadId: ThreadId.make("thread-long-lived-draft"),
          text: "keep my screenshot",
          attachments: [
            {
              id: "img-long",
              type: "image",
              name: "keep.png",
              mimeType: "image/png",
              sizeBytes: 3,
              uploadedAttachmentId: referencedId,
            },
          ],
        });
      }).pipe(
        Effect.provide(
          SyncedDraftService.layer.pipe(
            Layer.provide(T4Sqlite.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))),
          ),
        ),
      );

      // Age both files past 24h.
      const nowMs = 1_800_000_000_000;
      const staleTime = (nowMs - 48 * 60 * 60 * 1000) / 1000;
      NodeFS.utimesSync(referencedFile, staleTime, staleTime);
      NodeFS.utimesSync(orphanFile, staleTime, staleTime);

      const protectedResult = readSyncedDraftPendingAttachmentIds(tempDir);
      assert.isTrue(protectedResult.ok);
      if (protectedResult.ok) {
        assert.isTrue(protectedResult.protectedIds.has(referencedId));
        assert.isFalse(protectedResult.protectedIds.has(orphanId));
      }

      const swept = sweepStalePendingAttachments({
        attachmentsDir,
        nowMs,
        ...(protectedResult.ok
          ? { protectedAttachmentIds: protectedResult.protectedIds }
          : { skipCompletedPending: true }),
      });
      assert.equal(swept.deleted, 1);
      assert.isTrue(NodeFS.existsSync(referencedFile));
      assert.isFalse(NodeFS.existsSync(orphanFile));

      // Fail-closed test: corrupt attachments_json makes reader return ok:false, preserving completed
      // pending files while still sweeping stale .part upload temp files.
      const partialFile = NodePath.join(attachmentsDir, `${referencedId}.part`);
      NodeFS.writeFileSync(partialFile, Buffer.from([9]));
      NodeFS.utimesSync(partialFile, staleTime, staleTime);
      const db = new NodeSqlite.DatabaseSync(dbPath);
      try {
        db.exec("UPDATE t4_synced_composer_drafts SET attachments_json = '{broken'");
      } finally {
        db.close();
      }

      const corruptedResult = readSyncedDraftPendingAttachmentIds(tempDir);
      assert.isFalse(corruptedResult.ok);
      const safeSweep = sweepStalePendingAttachments({
        attachmentsDir,
        nowMs,
        skipCompletedPending: true,
      });
      assert.equal(safeSweep.deleted, 1);
      assert.isTrue(NodeFS.existsSync(referencedFile));
      assert.isFalse(NodeFS.existsSync(partialFile));
    } finally {
      NodeFS.rmSync(tempDir, { recursive: true, force: true });
    }
  }),
);
