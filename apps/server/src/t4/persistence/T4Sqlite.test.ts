import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as T4Sqlite from "./T4Sqlite.ts";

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
    ]);
    yield* sql`INSERT INTO t4_bots(thread_id,project_id,name,created_at,updated_at) VALUES ('bot_1','p','Sync Bot','2026-12-21T00:00:00.000Z','2026-12-21T00:00:00.000Z')`;
    yield* sql`INSERT INTO t4_bot_sentinels(id,bot_thread_id,kind,sentinel_key,created_at,updated_at) VALUES ('sent_1','bot_1','alarm','default','2026-12-21T00:00:00.000Z','2026-12-21T00:00:00.000Z')`;
    yield* sql`INSERT INTO t4_bot_inbox(id,bot_thread_id,project_id,level,title,summary_md,delivery_status,created_at,updated_at) VALUES ('inb_1','bot_1','p','decision','Sync?','Body','pending','2026-12-21T00:00:00.000Z','2026-12-21T00:00:00.000Z')`;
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
