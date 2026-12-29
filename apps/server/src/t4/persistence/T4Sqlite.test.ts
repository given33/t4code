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

it.effect("migrates thread tasks after existing T4 data and prunes all four tables together", () =>
  Effect.gen(function* () {
    const sql = yield* (yield* T4Sqlite.T4Sqlite).getClient;
    expect(
      (yield* sql<{ name: string }>`SELECT name FROM t4_schema_migrations ORDER BY id`).map(
        (row) => row.name,
      ),
    ).toEqual([
      "001_ProjectTodos",
      "002_SyncedComposerDrafts",
      "003_ThreadTasks",
      "004_ExternalWatches",
      "005_ProjectTodoDueDate",
      "006_ProactiveBots",
      "007_BotQuietChecks",
      "008_BotAvatarSpec",
      "009_BotSlugs",
      "010_BotInboxResumeThread",
      "011_BotInboxTaskOwnership",
      "012_BotDutyTimers",
      "013_BotFollowUps",
      "014_BotShortNames",
      "015_BotReporting",
    ]);
    const roundColumns = yield* sql<{ name: string }>`PRAGMA table_info(t4_thread_task_rounds)`;
    expect(roundColumns.map((col) => col.name)).toContain("output_schema_json");
    const inboxColumns = yield* sql<{ name: string }>`PRAGMA table_info(t4_bot_inbox)`;
    for (const col of [
      "origin_run_id",
      "thread_task_id",
      "thread_task_round",
      "resume_status",
      "resume_error",
      "resume_command_id",
      "resume_message_id",
    ]) {
      expect(inboxColumns.map((entry) => entry.name)).toContain(col);
    }
    yield* sql`INSERT INTO t4_bots(thread_id,project_id,name,created_at,updated_at) VALUES ('bot_1','p','Sync Bot','2026-12-21T00:00:00.000Z','2026-12-21T00:00:00.000Z')`;
    yield* sql`INSERT INTO t4_bot_sentinels(id,bot_thread_id,kind,sentinel_key,created_at,updated_at) VALUES ('sent_1','bot_1','alarm','default','2026-12-21T00:00:00.000Z','2026-12-21T00:00:00.000Z')`;
    yield* sql`INSERT INTO t4_bot_inbox(id,bot_thread_id,project_id,level,title,summary_md,delivery_status,resume_thread_id,created_at,updated_at) VALUES ('inb_1','bot_1','p','decision','Sync?','Body','pending','task_thread_1','2026-12-21T00:00:00.000Z','2026-12-21T00:00:00.000Z')`;
    yield* sql`INSERT INTO t4_bot_quiet_checks(id,bot_thread_id,run_id,user_message_id,sentinel_key,summary,created_at) VALUES ('qc_1','bot_1','run_1','msg_1','gmail','3 promos skipped','2026-12-21T00:00:00.000Z')`;
    yield* sql`DELETE FROM t4_bots WHERE thread_id='bot_1'`;
    for (const table of ["t4_bots", "t4_bot_sentinels", "t4_bot_inbox", "t4_bot_quiet_checks"]) {
      expect(yield* sql`SELECT * FROM ${sql(table)}`).toEqual([]);
    }
    yield* sql`INSERT INTO t4_thread_tasks(id,subscriber_thread_id,subscriber_project_id,target_thread_id,target_project_id,state,created_at,updated_at,expires_at) VALUES ('t','a','p','b','p','completed','a','a','b')`;
    yield* sql`INSERT INTO t4_thread_task_rounds(task_id,round,subscriber_thread_id,target_thread_id,request_key,request_fingerprint,target_command_id,target_message_id,state,created_at,updated_at) VALUES ('t',1,'a','b','key','fingerprint','command','message','completed','a','a')`;
    yield* sql`INSERT INTO t4_thread_task_wakes(id,task_id,subscriber_thread_id,round,wake_seq,kind,command_id,message_id,payload_text,notification_json,delivery_status,created_at,updated_at) VALUES ('wake','t','a',1,1,'terminal','wake_command','wake_message','{}','{}','committed','a','a')`;
    yield* sql`INSERT INTO t4_thread_causal_budget VALUES ('message','b','t','outbound_task',1,'a')`;
    yield* sql`DELETE FROM t4_thread_tasks WHERE id='t'`;
    for (const table of [
      "t4_thread_tasks",
      "t4_thread_task_rounds",
      "t4_thread_task_wakes",
      "t4_thread_causal_budget",
    ]) {
      expect(yield* sql`SELECT * FROM ${sql(table)}`).toEqual([]);
    }
    yield* sql`INSERT INTO t4_external_watches(id,subscriber_thread_id,subscriber_project_id,watch_kind,request_fingerprint,target_key,spec_json,state,next_poll_at,expires_at,created_at,updated_at) VALUES ('ew','a','p','github_workflow_run','fp','github:github.com:acme/app:run:1','{}','completed','a','b','a','a')`;
    yield* sql`INSERT INTO t4_external_watch_wakes(id,watch_id,subscriber_thread_id,wake_seq,kind,command_id,message_id,payload_text,notification_json,delivery_status,created_at,updated_at) VALUES ('ew_wake','ew','a',1,'terminal','ew_cmd','ew_msg','{}','{}','committed','a','a')`;
    yield* sql`DELETE FROM t4_external_watches WHERE id='ew'`;
    for (const table of ["t4_external_watches", "t4_external_watch_wakes"]) {
      expect(yield* sql`SELECT * FROM ${sql(table)}`).toEqual([]);
    }
  }).pipe(Effect.provide(T4Sqlite.layerMemory)),
);

it.effect("upgrades pre-008 databases by adding avatar_spec to existing t4_bots rows", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t4-sqlite-upgrade-008-" });
    const dbDir = path.join(tmpDir, "t4");
    const dbPath = path.join(dbDir, "t4.sqlite");
    yield* fs.makeDirectory(dbDir, { recursive: true });

    // Seed an existing pre-008 database where 006 and 007 are already recorded without avatar_spec.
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
      ] as const) {
        yield* sql`
          INSERT INTO t4_schema_migrations (id, name, applied_at)
          VALUES (${id}, ${name}, '2026-12-21T00:00:00.000Z')
        `;
      }
      yield* sql`
        CREATE TABLE t4_bots (
          thread_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          avatar_text TEXT,
          avatar_color TEXT NOT NULL DEFAULT 'blue',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
      yield* sql`
        INSERT INTO t4_bots (thread_id, project_id, name, created_at, updated_at)
        VALUES ('legacy_bot', 'proj_1', 'Legacy Bot', '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z')
      `;
      yield* sql`
        CREATE TABLE t4_bot_inbox (
          id TEXT PRIMARY KEY,
          bot_thread_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          level TEXT NOT NULL,
          title TEXT NOT NULL,
          summary_md TEXT NOT NULL,
          delivery_status TEXT NOT NULL,
          resolution_status TEXT NOT NULL DEFAULT 'open',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

    yield* Effect.gen(function* () {
      const sql = yield* (yield* T4Sqlite.T4Sqlite).getClient;
      const migrations = yield* sql<{ name: string }>`
        SELECT name FROM t4_schema_migrations ORDER BY id
      `;
      expect(migrations.map((row) => row.name)).toContain("008_BotAvatarSpec");
      expect(migrations.map((row) => row.name)).toContain("010_BotInboxResumeThread");
      const inboxColumns = yield* sql<{ name: string }>`PRAGMA table_info(t4_bot_inbox)`;
      expect(inboxColumns.map((col) => col.name)).toContain("resume_thread_id");

      const avatarSpec = JSON.stringify({
        kind: "winkfold",
        avatarId: "bloom/wink",
        bgColor: null,
      });
      yield* sql`
        UPDATE t4_bots
        SET name = 'Upgraded Bot', avatar_spec = ${avatarSpec}
        WHERE thread_id = 'legacy_bot'
      `;
      const rows = yield* sql<{ name: string; avatar_spec: string | null }>`
        SELECT name, avatar_spec FROM t4_bots WHERE thread_id = 'legacy_bot'
      `;
      expect(rows).toEqual([{ name: "Upgraded Bot", avatar_spec: avatarSpec }]);
    }).pipe(Effect.provide(T4Sqlite.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "upgrades pre-009 databases by backfilling unique slugs for duplicate and CJK names",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t4-sqlite-upgrade-009-" });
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
        ] as const) {
          yield* sql`
          INSERT INTO t4_schema_migrations (id, name, applied_at)
          VALUES (${id}, ${name}, '2026-12-21T00:00:00.000Z')
        `;
        }
        yield* sql`
        CREATE TABLE t4_bots (
          thread_id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          avatar_spec TEXT,
          delivered_provider_thread_id TEXT DEFAULT 'previous-session',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
        yield* sql`
        INSERT INTO t4_bots (thread_id, project_id, name, created_at, updated_at)
        VALUES
          ('bot_a', 'p', 'Release Ops', '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z'),
          ('bot_b', 'p', 'Release Ops', '2026-12-21T00:01:00.000Z', '2026-12-21T00:01:00.000Z'),
          ('bot_c', 'p', '代码仓维护', '2026-12-21T00:02:00.000Z', '2026-12-21T00:02:00.000Z')
      `;
        yield* sql`
        CREATE TABLE t4_bot_inbox (
          id TEXT PRIMARY KEY,
          bot_thread_id TEXT NOT NULL,
          project_id TEXT NOT NULL,
          level TEXT NOT NULL,
          title TEXT NOT NULL,
          summary_md TEXT NOT NULL,
          delivery_status TEXT NOT NULL,
          resolution_status TEXT NOT NULL DEFAULT 'open',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

      yield* Effect.gen(function* () {
        const sql = yield* (yield* T4Sqlite.T4Sqlite).getClient;
        const migrations = yield* sql<{ name: string }>`
        SELECT name FROM t4_schema_migrations ORDER BY id
      `;
        expect(migrations.map((row) => row.name)).toContain("009_BotSlugs");
        expect(migrations.map((row) => row.name)).toContain("010_BotInboxResumeThread");
        expect(migrations.map((row) => row.name)).toContain("011_BotInboxTaskOwnership");
        const delivered =
          yield* sql`SELECT thread_id FROM t4_bots WHERE delivered_provider_thread_id IS NOT NULL`;
        expect(delivered).toHaveLength(0);
        const inboxColumns = yield* sql<{ name: string }>`PRAGMA table_info(t4_bot_inbox)`;
        expect(inboxColumns.map((col) => col.name)).toContain("resume_thread_id");
        expect(inboxColumns.map((col) => col.name)).toContain("thread_task_id");
        expect(inboxColumns.map((col) => col.name)).toContain("resume_status");

        const rows = yield* sql<{ thread_id: string; slug: string }>`
        SELECT thread_id, slug FROM t4_bots ORDER BY thread_id
      `;
        expect(rows[0]).toEqual({ thread_id: "bot_a", slug: "release-ops" });
        expect(rows[1]).toEqual({ thread_id: "bot_b", slug: "release-ops-2" });
        expect(rows[2]?.slug).toMatch(/^bot-[0-9a-z]{6}$/);
        expect(new Set(rows.map((row) => row.slug)).size).toBe(3);
      }).pipe(
        Effect.provide(T4Sqlite.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer))),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
