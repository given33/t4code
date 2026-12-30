import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../../config.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import * as T4Sqlite from "./T4Sqlite.ts";

it.effect("keeps T4 migrations in a separate file when the upstream database is also open", () =>
  Effect.gen(function* () {
    const { stateDir, dbPath } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    const native = yield* SqlClient.SqlClient;
    const t4 = yield* (yield* T4Sqlite.T4Sqlite).getClient;
    const mainPath = Effect.fn(function* (sql: SqlClient.SqlClient) {
      const [row] = yield* sql<{
        file: string;
      }>`SELECT file FROM pragma_database_list WHERE name = 'main'`;
      return row?.file;
    });
    expect(yield* mainPath(native)).toBe(dbPath);
    expect(yield* mainPath(t4)).toBe(path.join(stateDir, "t4", "t4.sqlite"));
    expect(
      yield* native`SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 't4_*'`,
    ).toEqual([]);
    const tables = yield* t4<{ name: string }>`
      SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'
    `;
    expect(tables.map((row) => row.name)).toContain("t4_schema_migrations");
    expect(tables.filter((row) => !row.name.startsWith("t4_"))).toEqual([]);
  }).pipe(
    Effect.provide(
      Layer.merge(Sqlite.layerConfig, T4Sqlite.layerConfig).pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t4-isolation-" })),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  ),
);

it.effect("applies surviving T4 migrations and cascades external watch deletes", () =>
  Effect.gen(function* () {
    const sql = yield* (yield* T4Sqlite.T4Sqlite).getClient;
    expect(
      (yield* sql<{ name: string }>`SELECT name FROM t4_schema_migrations ORDER BY id`).map(
        (row) => row.name,
      ),
    ).toEqual([
      "001_ProjectTodos",
      "002_SyncedComposerDrafts",
      "004_ExternalWatches",
      "005_ProjectTodoDueDate",
    ]);
    yield* sql`INSERT INTO t4_external_watches(id,subscriber_thread_id,subscriber_project_id,watch_kind,request_fingerprint,target_key,spec_json,state,next_poll_at,expires_at,created_at,updated_at) VALUES ('ew','a','p','github_workflow_run','fp','github:github.com:acme/app:run:1','{}','completed','a','b','a','a')`;
    yield* sql`INSERT INTO t4_external_watch_wakes(id,watch_id,subscriber_thread_id,wake_seq,kind,command_id,message_id,payload_text,notification_json,delivery_status,created_at,updated_at) VALUES ('ew_wake','ew','a',1,'terminal','ew_cmd','ew_msg','{}','{}','committed','a','a')`;
    yield* sql`DELETE FROM t4_external_watches WHERE id='ew'`;
    for (const table of ["t4_external_watches", "t4_external_watch_wakes"]) {
      expect(yield* sql`SELECT * FROM ${sql(table)}`).toEqual([]);
    }
  }).pipe(Effect.provide(T4Sqlite.layerMemory)),
);

it.effect(
  "opens existing databases that still record retired ThreadTasks (3) and ProactiveBots (6-15) migrations",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t4-sqlite-legacy-retired-" });
      const dbDir = path.join(tmpDir, "t4");
      const dbPath = path.join(dbDir, "t4.sqlite");
      yield* fs.makeDirectory(dbDir, { recursive: true });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          CREATE TABLE t4_schema_migrations (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
          )
        `;
        for (const [id, name] of [
          [1, "001_ProjectTodos"],
          [2, "002_SyncedComposerDrafts"],
          [3, "003_ThreadTasks"],
          [4, "004_ExternalWatches"],
          [5, "005_ProjectTodoDueDate"],
          [6, "006_ProactiveBots"],
          [7, "007_BotQuietChecks"],
          [8, "008_BotAvatarSpec"],
          [9, "009_BotSlugs"],
          [10, "010_BotInboxResumeThread"],
          [11, "011_BotInboxTaskOwnership"],
          [12, "012_BotDutyTimers"],
          [13, "013_BotFollowUps"],
          [14, "014_BotShortNames"],
          [15, "015_BotReporting"],
        ] as const) {
          yield* sql`
            INSERT INTO t4_schema_migrations (id, name, applied_at)
            VALUES (${id}, ${name}, '2026-12-21T00:00:00.000Z')
          `;
        }
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

      yield* Effect.gen(function* () {
        const sql = yield* (yield* T4Sqlite.T4Sqlite).getClient;
        const rows = yield* sql<{ id: number; name: string }>`
          SELECT id, name FROM t4_schema_migrations ORDER BY id
        `;
        expect(rows.map((row) => row.id)).toEqual([
          1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
        ]);
      }).pipe(
        Effect.provide(T4Sqlite.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
