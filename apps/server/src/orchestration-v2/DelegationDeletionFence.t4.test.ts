import { assert, it } from "@effect/vitest";
import { CommandId, EventId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import { makeThread, threadCreatedEvent } from "../../testkit/PersistenceFixtures.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

it.effect.each(["thread", "project"] as const)(
  "rolls back a cross-project delegation planned before the owner's %s was deleted",
  (deleted) =>
    Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const now = yield* DateTime.now;
      const parent = makeThread(ThreadId.make("owner"), now);
      const child = makeThread(ThreadId.make("late-child"), now, {
        createdBy: "agent",
        creationSource: "server",
        lineage: {
          parentThreadId: parent.id,
          rootThreadId: parent.id,
          relationshipToParent: "subagent",
        },
      });
      yield* sink.write({ events: [threadCreatedEvent("created", parent)] });
      const plan = {
        commandId: CommandId.make("delegate"),
        commandType: "delegated_task.request" as const,
        threadId: parent.id,
        acceptedAt: now,
        events: [threadCreatedEvent("delegated", child)],
        effects: [],
      };
      if (deleted === "thread") {
        yield* sink.write({
          events: [
            {
              id: EventId.make("deleted"),
              type: "thread.deleted",
              threadId: parent.id,
              occurredAt: now,
              payload: { ...parent, deletedAt: now },
            },
          ],
        });
      } else {
        yield* sql`INSERT INTO projection_projects
          (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
          VALUES (${parent.projectId}, 'Owner', '/owner', '[]', '2026-01-01', '2026-01-02', '2026-01-02')`;
      }
      const result = yield* Effect.exit(sink.commitCommand(plan));
      assert.isTrue(Exit.isFailure(result));
      if (Exit.isFailure(result)) {
        const error = Cause.findErrorOption(result.cause).pipe(Option.getOrThrow);
        assert.instanceOf(error, EventSink.EventSinkWriteError);
        assert.propertyVal(error.cause, "_tag", "DelegationOwnerDeletedError");
      }
      const missing = yield* store.getThread(child.id).pipe(Effect.flip);
      assert.instanceOf(missing, ProjectionStore.ProjectionStoreThreadNotFoundError);
    }).pipe(Effect.provide(Layer.fresh(makePersistenceLayers().layerAll))),
);
