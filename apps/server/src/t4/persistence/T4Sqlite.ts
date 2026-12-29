import { ProjectTodoUnavailableError } from "@t3tools/contracts/t4/projectTodo";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  allocateUniqueBotSlug,
  deriveDefaultBotSlug,
  isValidBotSlug,
} from "@t3tools/shared/t4/botMentions";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";

import * as ServerConfig from "../../config.ts";

const T4_SQLITE_BUSY_TIMEOUT_MS = 1000;
const T4_WAL_SIZE_LIMIT_BYTES = 32 * 1024 * 1024;

class T4SqliteMigrationMismatchError extends Schema.TaggedError<T4SqliteMigrationMismatchError>()(
  "T4SqliteMigrationMismatchError",
  {
    id: Schema.Number,
    expected: Schema.String,
    found: Schema.String,
  },
) {
  override get message(): string {
    return `T4 SQLite migration ${this.id} mismatch: expected '${this.expected}', found '${this.found}'.`;
  }
}

interface T4Migration {
  readonly id: number;
  readonly name: string;
  readonly up: (sql: SqlClient.SqlClient) => Effect.Effect<void, SqlError.SqlError>;
}

const migrateProjectTodos = Effect.fn("T4Sqlite.migration.001_ProjectTodos")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_project_todos (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('todo', 'note')),
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high')),
      pinned INTEGER NOT NULL DEFAULT 0,
      source_thread_id TEXT,
      linked_thread_id TEXT,
      file_refs_json TEXT NOT NULL DEFAULT '[]',
      created_by TEXT NOT NULL DEFAULT 'user' CHECK (created_by IN ('user', 'agent')),
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      archived_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_todos_project_order
    ON t4_project_todos (project_id, created_at DESC, id DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_todos_project_active
    ON t4_project_todos (project_id, archived_at, pinned DESC, completed_at, updated_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_todos_created_at
    ON t4_project_todos (created_at DESC, id DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_todos_completed_at
    ON t4_project_todos (completed_at DESC, id DESC)
    WHERE completed_at IS NOT NULL
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_todos_linked_thread
    ON t4_project_todos (linked_thread_id)
    WHERE linked_thread_id IS NOT NULL
  `;
});

const migrateSyncedComposerDrafts = Effect.fn("T4Sqlite.migration.002_SyncedComposerDrafts")(
  function* (sql: SqlClient.SqlClient) {
    yield* sql`
      CREATE TABLE IF NOT EXISTS t4_synced_composer_drafts (
        thread_id TEXT PRIMARY KEY,
        text TEXT NOT NULL DEFAULT '',
        attachments_json TEXT NOT NULL DEFAULT '[]',
        revision INTEGER NOT NULL DEFAULT 1,
        source_client_id TEXT,
        updated_at TEXT NOT NULL
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS idx_t4_synced_drafts_updated_at
      ON t4_synced_composer_drafts (updated_at DESC)
    `;
  },
);

const migrateThreadTasks = Effect.fn("T4Sqlite.migration.003_ThreadTasks")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS t4_thread_tasks (
    id TEXT PRIMARY KEY, subscriber_thread_id TEXT NOT NULL, subscriber_project_id TEXT NOT NULL,
    target_thread_id TEXT NOT NULL, target_project_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('dispatching','working','blocked','completed','failed','redirected','cancelled','expired')),
    terminal_reason TEXT, current_round INTEGER NOT NULL DEFAULT 1, chain_depth INTEGER NOT NULL DEFAULT 1,
    max_chain_depth INTEGER NOT NULL DEFAULT 5, resume_hint TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, expires_at TEXT NOT NULL
)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_thread_tasks_active_target ON t4_thread_tasks(target_thread_id,state) WHERE state IN ('dispatching','working','blocked')`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_thread_tasks_active_subscriber ON t4_thread_tasks(subscriber_thread_id,state) WHERE state IN ('dispatching','working','blocked')`;
  yield* sql`CREATE TABLE IF NOT EXISTS t4_thread_task_rounds (
    task_id TEXT NOT NULL REFERENCES t4_thread_tasks(id) ON DELETE CASCADE, round INTEGER NOT NULL,
    subscriber_thread_id TEXT NOT NULL, target_thread_id TEXT NOT NULL, request_key TEXT, request_fingerprint TEXT NOT NULL,
    target_command_id TEXT NOT NULL UNIQUE, target_message_id TEXT NOT NULL UNIQUE, target_run_id TEXT,
    chain_depth INTEGER NOT NULL DEFAULT 1, dispatch_status TEXT, delivery TEXT,
    expects_output INTEGER NOT NULL DEFAULT 0, notify_on_blocked INTEGER NOT NULL DEFAULT 1,
    state TEXT NOT NULL CHECK (state IN ('dispatching','dispatch_refused','working','blocked','completed','failed','redirected','cancelled','expired')),
    terminal_reason TEXT, refusal_code TEXT, refusal_message TEXT, notified_block_keys_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(task_id,round)
)`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_thread_task_rounds_request_dedupe ON t4_thread_task_rounds(subscriber_thread_id,request_key) WHERE request_key IS NOT NULL`;
  yield* sql`CREATE TABLE IF NOT EXISTS t4_thread_task_wakes (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES t4_thread_tasks(id) ON DELETE CASCADE, subscriber_thread_id TEXT NOT NULL,
    round INTEGER NOT NULL, wake_seq INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('blocked','terminal')),
    command_id TEXT NOT NULL UNIQUE, message_id TEXT NOT NULL UNIQUE, payload_text TEXT NOT NULL, notification_json TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0, delivery_status TEXT NOT NULL CHECK(delivery_status IN ('pending','committed','voided','rejected')),
    error_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(task_id,round,wake_seq)
)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_thread_task_wakes_pending ON t4_thread_task_wakes(delivery_status,created_at) WHERE delivery_status='pending'`;
  yield* sql`CREATE TABLE IF NOT EXISTS t4_thread_causal_budget (
    message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES t4_thread_tasks(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK(direction IN ('outbound_task','inbound_wake')), chain_depth INTEGER NOT NULL, created_at TEXT NOT NULL
)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_thread_causal_budget_thread_created ON t4_thread_causal_budget(thread_id,created_at)`;
});

const migrateExternalWatches = Effect.fn("T4Sqlite.migration.004_ExternalWatches")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS t4_external_watches (
    id TEXT PRIMARY KEY,
    subscriber_thread_id TEXT NOT NULL,
    subscriber_project_id TEXT NOT NULL,
    watch_kind TEXT NOT NULL,
    request_key TEXT,
    request_fingerprint TEXT NOT NULL,
    target_key TEXT NOT NULL,
    spec_json TEXT NOT NULL,
    cursor_json TEXT NOT NULL DEFAULT '{}',
    state TEXT NOT NULL CHECK (state IN ('active','completed','failed','cancelled','expired','unreadable')),
    terminal_reason TEXT,
    resume_hint TEXT,
    next_poll_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_external_watches_request_dedupe
    ON t4_external_watches (subscriber_thread_id, request_key)
    WHERE request_key IS NOT NULL`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_external_watches_active_target
    ON t4_external_watches (subscriber_thread_id, watch_kind, target_key)
    WHERE state = 'active'`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_external_watches_due
    ON t4_external_watches (next_poll_at)
    WHERE state = 'active'`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_external_watches_active_subscriber
    ON t4_external_watches (subscriber_thread_id, state)
    WHERE state = 'active'`;
  yield* sql`CREATE TABLE IF NOT EXISTS t4_external_watch_wakes (
    id TEXT PRIMARY KEY,
    watch_id TEXT NOT NULL REFERENCES t4_external_watches(id) ON DELETE CASCADE,
    subscriber_thread_id TEXT NOT NULL,
    wake_seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('waiting','terminal')),
    command_id TEXT NOT NULL UNIQUE,
    message_id TEXT NOT NULL UNIQUE,
    payload_text TEXT NOT NULL,
    notification_json TEXT NOT NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    delivery_status TEXT NOT NULL CHECK (delivery_status IN ('pending','committed','voided','rejected')),
    error_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (watch_id, wake_seq)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_external_watch_wakes_pending
    ON t4_external_watch_wakes (delivery_status, created_at)
    WHERE delivery_status = 'pending'`;
});

const migrateProjectTodoDueDate = Effect.fn("T4Sqlite.migration.005_ProjectTodoDueDate")(function* (
  sql: SqlClient.SqlClient,
) {
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_project_todos)`;
  if (!columns.some((col) => col.name === "due_date")) {
    yield* sql`ALTER TABLE t4_project_todos ADD COLUMN due_date TEXT`;
  }
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_t4_todos_due_date
    ON t4_project_todos (due_date ASC, id ASC)
    WHERE due_date IS NOT NULL AND archived_at IS NULL
  `;
});

const migrateProactiveBots = Effect.fn("T4Sqlite.migration.006_ProactiveBots")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS t4_bots (
    thread_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    assigned_project_ids_json TEXT NOT NULL DEFAULT '[]',
    peer_environment_ids_json TEXT NOT NULL DEFAULT '[]',
    name TEXT NOT NULL,
    role_subtitle TEXT NOT NULL DEFAULT '',
    avatar_text TEXT,
    avatar_color TEXT NOT NULL DEFAULT 'blue',
    enabled INTEGER NOT NULL DEFAULT 1,
    autonomy_level TEXT NOT NULL DEFAULT 'bounded' CHECK (autonomy_level IN ('observe','bounded','autonomous')),
    charter_md TEXT NOT NULL DEFAULT '',
    pinboard_md TEXT NOT NULL DEFAULT '',
    pinboard_history_json TEXT NOT NULL DEFAULT '[]',
    max_wakes_per_hour INTEGER NOT NULL DEFAULT 6,
    charter_rev INTEGER NOT NULL DEFAULT 1,
    pinboard_rev INTEGER NOT NULL DEFAULT 1,
    recent_wakes_json TEXT NOT NULL DEFAULT '[]',
    untrusted_lineage_json TEXT NOT NULL DEFAULT '[]',
    delivered_provider_thread_id TEXT,
    delivered_native_thread_id TEXT,
    delivered_charter_rev INTEGER,
    delivered_pinboard_rev INTEGER,
    delivered_autonomy_level TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
  const botColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_bots)`;
  const botColumnNames = new Set(botColumns.map((col) => col.name));
  if (!botColumnNames.has("assigned_project_ids_json")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN assigned_project_ids_json TEXT NOT NULL DEFAULT '[]'`;
  }
  if (!botColumnNames.has("peer_environment_ids_json")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN peer_environment_ids_json TEXT NOT NULL DEFAULT '[]'`;
  }
  if (!botColumnNames.has("role_subtitle")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN role_subtitle TEXT NOT NULL DEFAULT ''`;
  }
  if (!botColumnNames.has("avatar_text")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN avatar_text TEXT`;
  }
  if (!botColumnNames.has("avatar_color")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN avatar_color TEXT NOT NULL DEFAULT 'blue'`;
  }
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bots_project
    ON t4_bots (project_id, enabled, updated_at DESC)`;

  yield* sql`CREATE TABLE IF NOT EXISTS t4_bot_sentinels (
    id TEXT PRIMARY KEY,
    bot_thread_id TEXT NOT NULL REFERENCES t4_bots(thread_id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('scheduled_gate','webhook','alarm')),
    sentinel_key TEXT NOT NULL,
    scheduled_task_id TEXT,
    trust_level TEXT NOT NULL DEFAULT 'trusted' CHECK (trust_level IN ('trusted','untrusted_external')),
    state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','paused','fired','cancelled')),
    gate_command TEXT,
    interval_seconds INTEGER,
    cursor_value TEXT,
    active_incident_key TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_checked_at TEXT,
    last_triggered_at TEXT,
    next_due_at TEXT,
    alarm_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (bot_thread_id, kind, sentinel_key)
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_sentinels_due
    ON t4_bot_sentinels (next_due_at)
    WHERE state = 'active' AND next_due_at IS NOT NULL`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_sentinels_scheduled_task
    ON t4_bot_sentinels (scheduled_task_id)
    WHERE scheduled_task_id IS NOT NULL`;

  yield* sql`CREATE TABLE IF NOT EXISTS t4_bot_inbox (
    id TEXT PRIMARY KEY,
    bot_thread_id TEXT NOT NULL REFERENCES t4_bots(thread_id) ON DELETE CASCADE,
    project_id TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('digest','question','decision','critical')),
    title TEXT NOT NULL,
    summary_md TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '[]',
    snapshot_fingerprint TEXT,
    dedupe_key TEXT,
    untrusted_origin INTEGER NOT NULL DEFAULT 0,
    delivery_status TEXT NOT NULL CHECK (delivery_status IN ('pending','delivered','failed_retrying')),
    delivery_attempts INTEGER NOT NULL DEFAULT 0,
    delivery_error TEXT,
    next_delivery_at TEXT,
    delivered_at TEXT,
    resolution_status TEXT NOT NULL DEFAULT 'open' CHECK (resolution_status IN ('open','answered','superseded','expired')),
    selected_option_id TEXT,
    answer_note TEXT,
    answered_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_inbox_open
    ON t4_bot_inbox (resolution_status, level, created_at DESC)`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_inbox_delivery
    ON t4_bot_inbox (delivery_status, next_delivery_at)
    WHERE delivery_status IN ('pending','failed_retrying')`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_inbox_dedupe
    ON t4_bot_inbox (bot_thread_id, dedupe_key, resolution_status)
    WHERE dedupe_key IS NOT NULL`;
});

const migrateBotQuietChecks = Effect.fn("T4Sqlite.migration.007_BotQuietChecks")(function* (
  sql: SqlClient.SqlClient,
) {
  const botColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_bots)`;
  const botColumnNames = new Set(botColumns.map((col) => col.name));
  if (!botColumnNames.has("delivered_at")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN delivered_at TEXT`;
  }
  if (!botColumnNames.has("archived_paused")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN archived_paused INTEGER NOT NULL DEFAULT 0`;
  }

  yield* sql`CREATE TABLE IF NOT EXISTS t4_bot_quiet_checks (
    id TEXT PRIMARY KEY,
    bot_thread_id TEXT NOT NULL REFERENCES t4_bots(thread_id) ON DELETE CASCADE,
    run_id TEXT,
    user_message_id TEXT,
    sentinel_key TEXT,
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_quiet_checks_thread
    ON t4_bot_quiet_checks (bot_thread_id, created_at DESC)`;
  yield* sql`DROP INDEX IF EXISTS idx_t4_bot_quiet_checks_run`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_bot_quiet_checks_run
    ON t4_bot_quiet_checks (bot_thread_id, run_id)
    WHERE run_id IS NOT NULL`;
});

const migrateBotAvatarSpec = Effect.fn("T4Sqlite.migration.008_BotAvatarSpec")(function* (
  sql: SqlClient.SqlClient,
) {
  const botColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_bots)`;
  const botColumnNames = new Set(botColumns.map((col) => col.name));
  if (!botColumnNames.has("avatar_spec")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN avatar_spec TEXT`;
  }
});

const migrateBotSlugs = Effect.fn("T4Sqlite.migration.009_BotSlugs")(function* (
  sql: SqlClient.SqlClient,
) {
  const botColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_bots)`;
  const botColumnNames = new Set(botColumns.map((col) => col.name));
  if (!botColumnNames.has("slug")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN slug TEXT NOT NULL DEFAULT ''`;
  }
  const rows = yield* sql<{
    readonly thread_id: string;
    readonly name: string;
    readonly slug: string;
  }>`SELECT thread_id, name, slug FROM t4_bots ORDER BY created_at ASC, thread_id ASC`;
  const taken = new Set<string>();
  for (const row of rows) {
    if (isValidBotSlug(row.slug) && !taken.has(row.slug)) {
      taken.add(row.slug);
      continue;
    }
    const nextSlug = allocateUniqueBotSlug(deriveDefaultBotSlug(row.name, row.thread_id), taken);
    taken.add(nextSlug);
    yield* sql`UPDATE t4_bots SET slug = ${nextSlug} WHERE thread_id = ${row.thread_id}`;
  }
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_bots_slug ON t4_bots (slug)`;
});

const migrateBotInboxResumeThread = Effect.fn("T4Sqlite.migration.010_BotInboxResumeThread")(
  function* (sql: SqlClient.SqlClient) {
    const inboxColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_bot_inbox)`;
    if (!inboxColumns.some((col) => col.name === "resume_thread_id")) {
      yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN resume_thread_id TEXT`;
    }
    yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_inbox_resume_open
      ON t4_bot_inbox (resume_thread_id, resolution_status)
      WHERE resume_thread_id IS NOT NULL AND resolution_status = 'open'`;
  },
);

const migrateBotInboxTaskOwnership = Effect.fn("T4Sqlite.migration.011_BotInboxTaskOwnership")(
  function* (sql: SqlClient.SqlClient) {
    const tables = new Set(
      (yield* sql<{ readonly name: string }>`
          SELECT name FROM sqlite_master WHERE type = 'table'
        `).map((row) => row.name),
    );
    if (tables.has("t4_thread_task_rounds")) {
      const roundColumns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(t4_thread_task_rounds)
      `;
      if (!roundColumns.some((col) => col.name === "output_schema_json")) {
        yield* sql`ALTER TABLE t4_thread_task_rounds ADD COLUMN output_schema_json TEXT`;
      }
    }

    if (tables.has("t4_bot_inbox")) {
      const inboxColumns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_bot_inbox)`;
      const inboxNames = new Set(inboxColumns.map((col) => col.name));
      if (!inboxNames.has("origin_run_id")) {
        yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN origin_run_id TEXT`;
      }
      if (!inboxNames.has("thread_task_id")) {
        yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN thread_task_id TEXT`;
      }
      if (!inboxNames.has("thread_task_round")) {
        yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN thread_task_round INTEGER`;
      }
      if (!inboxNames.has("resume_status")) {
        yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN resume_status TEXT NOT NULL DEFAULT 'none' CHECK (resume_status IN ('none','pending','dispatched','skipped','failed'))`;
      }
      if (!inboxNames.has("resume_error")) {
        yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN resume_error TEXT`;
      }
      if (!inboxNames.has("resume_command_id")) {
        yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN resume_command_id TEXT`;
      }
      if (!inboxNames.has("resume_message_id")) {
        yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN resume_message_id TEXT`;
      }

      yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_inbox_task_round_open
        ON t4_bot_inbox (thread_task_id, thread_task_round, resolution_status)
        WHERE thread_task_id IS NOT NULL AND resolution_status = 'open'`;
      yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_inbox_resume_pending
        ON t4_bot_inbox (resume_status, updated_at)
        WHERE resume_status = 'pending'`;
    }
    if (tables.has("t4_thread_task_wakes")) {
      yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_thread_task_wakes_pending_subscriber
        ON t4_thread_task_wakes (subscriber_thread_id, delivery_status)
        WHERE delivery_status = 'pending'`;
    }
    if (tables.has("t4_external_watch_wakes")) {
      yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_external_watch_wakes_pending_subscriber
        ON t4_external_watch_wakes (subscriber_thread_id, delivery_status)
        WHERE delivery_status = 'pending'`;
    }
  },
);

const migrateBotDutyTimers = Effect.fn("T4Sqlite.migration.012_BotDutyTimers")(function* (
  sql: SqlClient.SqlClient,
) {
  const columns = Effect.fn("T4Sqlite.botColumns")(function* (table: string) {
    const rows = yield* sql<{ readonly name: string }>`PRAGMA table_info(${sql(table)})`;
    return new Set(rows.map((r) => r.name));
  });
  const bots = yield* columns("t4_bots");
  const inbox = yield* columns("t4_bot_inbox");
  const sentinels = yield* columns("t4_bot_sentinels");
  if (bots.size && !bots.has("paused_until"))
    yield* sql`ALTER TABLE t4_bots ADD COLUMN paused_until TEXT`;
  if (inbox.size && !inbox.has("snoozed_until"))
    yield* sql`ALTER TABLE t4_bot_inbox ADD COLUMN snoozed_until TEXT`;
  if (inbox.size)
    yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_snooze ON t4_bot_inbox(snoozed_until) WHERE snoozed_until IS NOT NULL`;
  if (inbox.has("created_at"))
    yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_received ON t4_bot_inbox(bot_thread_id,created_at DESC)`;
  if (inbox.has("answered_at"))
    yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_answered ON t4_bot_inbox(bot_thread_id,answered_at) WHERE resolution_status='answered'`;
  yield* sql`CREATE TABLE IF NOT EXISTS t4_bot_daily (
      thread_id TEXT NOT NULL REFERENCES t4_bots(thread_id) ON DELETE CASCADE,
      day TEXT NOT NULL, checks INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, wakes INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(thread_id,day)
    )`;
  // Count committed probes, including silent ones. The bounded quiet-check log only covers model turns.
  if (sentinels.has("last_checked_at"))
    yield* sql`CREATE TRIGGER IF NOT EXISTS t4_bot_check_count AFTER UPDATE OF last_checked_at ON t4_bot_sentinels
      WHEN NEW.kind = 'scheduled_gate' AND NEW.last_checked_at IS NOT NULL AND NEW.last_checked_at IS NOT OLD.last_checked_at
      BEGIN
        INSERT INTO t4_bot_daily(thread_id,day,checks,failures)
        VALUES(NEW.bot_thread_id,date(NEW.last_checked_at,'localtime'),1,CASE WHEN NEW.last_error IS NULL THEN 0 ELSE 1 END)
        ON CONFLICT(thread_id,day) DO UPDATE SET checks=checks+1, failures=failures+excluded.failures;
      END`;
  if (bots.has("recent_wakes_json"))
    yield* sql`CREATE TRIGGER IF NOT EXISTS t4_bot_wake_count AFTER UPDATE OF recent_wakes_json ON t4_bots
      WHEN NEW.recent_wakes_json IS NOT OLD.recent_wakes_json AND NEW.recent_wakes_json <> '[]'
      BEGIN
        INSERT INTO t4_bot_daily(thread_id,day,wakes)
        VALUES(NEW.thread_id,date(NEW.updated_at,'localtime'),1)
        ON CONFLICT(thread_id,day) DO UPDATE SET wakes=wakes+1;
      END`;
  yield* sql`CREATE TRIGGER IF NOT EXISTS t4_bot_daily_retention AFTER INSERT ON t4_bot_daily
      BEGIN DELETE FROM t4_bot_daily WHERE thread_id=NEW.thread_id AND day < date(NEW.day,'-7 days'); END`;
});

const migrateBotFollowUps = Effect.fn("T4Sqlite.migration.013_BotFollowUps")(function* (
  sql: SqlClient.SqlClient,
) {
  yield* sql`CREATE TABLE IF NOT EXISTS t4_bot_skipped_slots (
    task_id TEXT PRIMARY KEY, slot TEXT NOT NULL, next_run_at TEXT NOT NULL
  )`;
  yield* sql`CREATE TABLE IF NOT EXISTS t4_bot_follow_ups (
    source_key TEXT PRIMARY KEY,
    bot_thread_id TEXT NOT NULL REFERENCES t4_bots(thread_id) ON DELETE CASCADE,
    project_id TEXT NOT NULL, subject_thread_id TEXT,
    source_version TEXT NOT NULL, due_at TEXT, next_review_at TEXT,
    issue TEXT, incident_id TEXT, opened_at TEXT, notified_at TEXT, reviewed_at TEXT, settled_at TEXT,
    failures INTEGER NOT NULL DEFAULT 0, evidence_at TEXT, queued INTEGER NOT NULL DEFAULT 0,
    closed_at TEXT, checked_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_t4_bot_follow_ups_owner ON t4_bot_follow_ups(bot_thread_id,next_review_at) WHERE closed_at IS NULL`;
});

const migrateBotShortNames = Effect.fn("T4Sqlite.migration.014_BotShortNames")(function* (
  sql: SqlClient.SqlClient,
) {
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_bots)`;
  if (!columns.some((column) => column.name === "short_name")) {
    yield* sql`ALTER TABLE t4_bots ADD COLUMN short_name TEXT`;
  }
});

const migrateBotReporting = Effect.fn("T4Sqlite.migration.015_BotReporting")(function* (
  sql: SqlClient.SqlClient,
) {
  // Retire the old routine-digest instructions once, including on resumed native sessions.
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(t4_bots)`;
  if (columns.some((column) => column.name === "delivered_provider_thread_id")) {
    yield* sql`UPDATE t4_bots SET delivered_provider_thread_id = NULL WHERE delivered_provider_thread_id IS NOT NULL`;
  }
});

const T4_MIGRATIONS: ReadonlyArray<T4Migration> = [
  {
    id: 1,
    name: "001_ProjectTodos",
    up: migrateProjectTodos,
  },
  {
    id: 2,
    name: "002_SyncedComposerDrafts",
    up: migrateSyncedComposerDrafts,
  },
  { id: 3, name: "003_ThreadTasks", up: migrateThreadTasks },
  { id: 4, name: "004_ExternalWatches", up: migrateExternalWatches },
  { id: 5, name: "005_ProjectTodoDueDate", up: migrateProjectTodoDueDate },
  { id: 6, name: "006_ProactiveBots", up: migrateProactiveBots },
  { id: 7, name: "007_BotQuietChecks", up: migrateBotQuietChecks },
  { id: 8, name: "008_BotAvatarSpec", up: migrateBotAvatarSpec },
  { id: 9, name: "009_BotSlugs", up: migrateBotSlugs },
  { id: 10, name: "010_BotInboxResumeThread", up: migrateBotInboxResumeThread },
  { id: 11, name: "011_BotInboxTaskOwnership", up: migrateBotInboxTaskOwnership },
  { id: 12, name: "012_BotDutyTimers", up: migrateBotDutyTimers },
  { id: 13, name: "013_BotFollowUps", up: migrateBotFollowUps },
  { id: 14, name: "014_BotShortNames", up: migrateBotShortNames },
  { id: 15, name: "015_BotReporting", up: migrateBotReporting },
];

export class T4Sqlite extends Context.Service<
  T4Sqlite,
  {
    readonly getClient: Effect.Effect<SqlClient.SqlClient, ProjectTodoUnavailableError>;
  }
>()("t3/t4/persistence/T4Sqlite") {}

const configureAndMigrate = Effect.fn("T4Sqlite.configureAndMigrate")(function* (
  sql: SqlClient.SqlClient,
  isMemory: boolean,
) {
  yield* sql.unsafe(`PRAGMA busy_timeout = ${T4_SQLITE_BUSY_TIMEOUT_MS};`);
  yield* sql`PRAGMA foreign_keys = ON;`;
  if (!isMemory) {
    yield* sql`PRAGMA journal_mode = WAL;`;
    yield* sql`PRAGMA synchronous = NORMAL;`;
    yield* sql`PRAGMA temp_store = MEMORY;`;
    yield* sql.unsafe(`PRAGMA journal_size_limit = ${T4_WAL_SIZE_LIMIT_BYTES};`);
  }

  yield* sql`
    CREATE TABLE IF NOT EXISTS t4_schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `;

  const applied = yield* sql<{ readonly id: number; readonly name: string }>`
    SELECT id, name FROM t4_schema_migrations ORDER BY id ASC
  `;
  const appliedById = new Map(applied.map((row) => [Number(row.id), row.name]));

  for (const migration of T4_MIGRATIONS) {
    const existingName = appliedById.get(migration.id);
    if (existingName !== undefined) {
      if (existingName !== migration.name) {
        return yield* new T4SqliteMigrationMismatchError({
          id: migration.id,
          expected: migration.name,
          found: existingName,
        });
      }
      continue;
    }
    const appliedAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* migration.up(sql);
        yield* sql`
          INSERT INTO t4_schema_migrations (id, name, applied_at)
          VALUES (${migration.id}, ${migration.name}, ${appliedAt})
        `;
      }),
    );
  }
});

const openT4SqliteLayer = (options: { readonly filename: string; readonly isMemory: boolean }) =>
  Layer.effect(
    T4Sqlite,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* configureAndMigrate(sql, options.isMemory);
      return T4Sqlite.of({ getClient: Effect.succeed(sql) });
    }),
  ).pipe(
    // Private SqlClient stays inside T4Sqlite so upstream statev2.sqlite's SqlClient tag is untouched.
    Layer.provide(
      NodeSqliteClient.layer({
        filename: options.filename,
        ...(options.isMemory
          ? {}
          : {
              writerWorker: true,
              readerWorker: false,
              spanAttributes: {
                "db.name": "t4.sqlite",
                "service.name": "t3code-server",
              },
            }),
      }),
    ),
  );

export const layerMemory: Layer.Layer<T4Sqlite> = openT4SqliteLayer({
  filename: ":memory:",
  isMemory: true,
}).pipe(Layer.orDie);

export const layerFromPath = (
  dbPath: string,
): Layer.Layer<T4Sqlite, never, FileSystem.FileSystem | Path.Path> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = path.dirname(dbPath);
      const dirReady = yield* fs.makeDirectory(dir, { recursive: true }).pipe(
        Effect.as(true),
        Effect.catch((cause) =>
          Effect.logWarning("Failed to create T4 SQLite directory.", { dbPath, cause }).pipe(
            Effect.as(false),
          ),
        ),
      );
      if (!dirReady) {
        return Layer.succeed(
          T4Sqlite,
          T4Sqlite.of({
            getClient: Effect.fail(
              new ProjectTodoUnavailableError({
                detail: `Project todos database directory could not be initialized at ${dir}.`,
              }),
            ),
          }),
        );
      }

      return openT4SqliteLayer({ filename: dbPath, isMemory: false }).pipe(
        Layer.catch((cause) =>
          Layer.effect(
            T4Sqlite,
            Effect.logWarning("Project todos database failed to open; todos are unavailable.", {
              dbPath,
              cause,
            }).pipe(
              Effect.as(
                T4Sqlite.of({
                  getClient: Effect.fail(
                    new ProjectTodoUnavailableError({
                      detail: `Project todos database at ${dbPath} is unavailable. Check disk permissions or remove a damaged file and restart.`,
                    }),
                  ),
                }),
              ),
            ),
          ),
        ),
      );
    }),
  );

export const layerConfig: Layer.Layer<
  T4Sqlite,
  never,
  ServerConfig.ServerConfig | FileSystem.FileSystem | Path.Path
> = Layer.unwrap(
  Effect.gen(function* () {
    const { stateDir } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return layerFromPath(path.join(stateDir, "t4", "t4.sqlite"));
  }),
);
