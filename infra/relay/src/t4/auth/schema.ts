import type { PgClient } from "@effect/sql-pg/PgClient";
import { boolean, index, integer, pgTable, primaryKey, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import * as Effect from "effect/Effect";

export const t4RelayAuthIdentities = pgTable(
  "t4_relay_auth_identities",
  {
    provider: varchar("provider", { length: 32 }).notNull(),
    subject: varchar("subject", { length: 255 }).notNull(),
    userId: varchar("user_id", { length: 191 }).notNull(),
    email: varchar("email", { length: 320 }),
    emailVerified: boolean("email_verified").notNull().default(false),
    verifiedEmailDigest: varchar("verified_email_digest", { length: 128 }),
    displayName: text("display_name"),
    pictureUrl: text("picture_url"),
    disabledAt: varchar("disabled_at", { length: 64 }),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    lastLoginAt: varchar("last_login_at", { length: 64 }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.subject] }),
    index("idx_t4_relay_auth_identities_user_id").on(table.userId),
    index("idx_t4_relay_auth_identities_email_digest").on(table.verifiedEmailDigest),
  ],
);

export const t4RelayAuthSessions = pgTable(
  "t4_relay_auth_sessions",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    userId: varchar("user_id", { length: 191 }).notNull(),
    clientId: varchar("client_id", { length: 64 }).notNull(),
    deviceLabel: text("device_label"),
    refreshHash: varchar("refresh_hash", { length: 64 }).notNull(),
    previousHash: varchar("previous_hash", { length: 64 }),
    rotatedAt: varchar("rotated_at", { length: 64 }),
    dpopJkt: varchar("dpop_jkt", { length: 128 }),
    generation: integer("generation").notNull().default(1),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    lastUsedAt: varchar("last_used_at", { length: 64 }).notNull(),
    idleExpiresAt: varchar("idle_expires_at", { length: 64 }).notNull(),
    absoluteExpiresAt: varchar("absolute_expires_at", { length: 64 }).notNull(),
    revokedAt: varchar("revoked_at", { length: 64 }),
    revokedReason: varchar("revoked_reason", { length: 64 }),
  },
  (table) => [
    uniqueIndex("idx_t4_relay_auth_sessions_refresh_hash").on(table.refreshHash),
    index("idx_t4_relay_auth_sessions_previous_hash").on(table.previousHash),
    index("idx_t4_relay_auth_sessions_user_id").on(table.userId, table.revokedAt),
    index("idx_t4_relay_auth_sessions_idle_expires").on(table.idleExpiresAt),
  ],
);

export const t4RelayAuthFlows = pgTable(
  "t4_relay_auth_flows",
  {
    id: varchar("id", { length: 128 }).primaryKey(),
    clientId: varchar("client_id", { length: 64 }).notNull(),
    redirectUri: text("redirect_uri").notNull(),
    clientState: text("client_state").notNull(),
    codeChallenge: varchar("code_challenge", { length: 128 }).notNull(),
    dpopJkt: varchar("dpop_jkt", { length: 128 }),
    deviceLabel: text("device_label"),
    googleVerifier: varchar("google_verifier", { length: 128 }).notNull(),
    googleNonce: varchar("google_nonce", { length: 128 }).notNull(),
    browserBindingHash: varchar("browser_binding_hash", { length: 64 }).notNull(),
    consentTokenHash: varchar("consent_token_hash", { length: 64 }),
    codeHash: varchar("code_hash", { length: 64 }),
    userId: varchar("user_id", { length: 191 }),
    deviceUserCode: varchar("device_user_code", { length: 32 }),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    expiresAt: varchar("expires_at", { length: 64 }).notNull(),
    consumedAt: varchar("consumed_at", { length: 64 }),
  },
  (table) => [
    uniqueIndex("idx_t4_relay_auth_flows_code_hash").on(table.codeHash),
    index("idx_t4_relay_auth_flows_expires_at").on(table.expiresAt),
  ],
);

export const t4RelayAuthDeviceCodes = pgTable(
  "t4_relay_auth_device_codes",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    deviceCodeHash: varchar("device_code_hash", { length: 64 }).notNull(),
    userCode: varchar("user_code", { length: 32 }).notNull(),
    clientId: varchar("client_id", { length: 64 }).notNull(),
    deviceLabel: text("device_label"),
    status: varchar("status", { length: 32 }).notNull().default("pending"),
    approvedUserId: varchar("approved_user_id", { length: 191 }),
    intervalSeconds: integer("interval_seconds").notNull().default(5),
    nextPollAt: varchar("next_poll_at", { length: 64 }),
    createdAt: varchar("created_at", { length: 64 }).notNull(),
    expiresAt: varchar("expires_at", { length: 64 }).notNull(),
    consumedAt: varchar("consumed_at", { length: 64 }),
  },
  (table) => [
    uniqueIndex("idx_t4_relay_auth_device_codes_device_hash").on(table.deviceCodeHash),
    uniqueIndex("idx_t4_relay_auth_device_codes_user_code").on(table.userCode),
    index("idx_t4_relay_auth_device_codes_expires_at").on(table.expiresAt),
  ],
);

const T4_AUTH_MIGRATION_V1_ID = "0001_t4_relay_auth_initial";

const T4_AUTH_MIGRATION_V1_STATEMENTS: ReadonlyArray<string> = [
  `CREATE TABLE IF NOT EXISTS t4_relay_auth_identities (
    provider varchar(32) NOT NULL,
    subject varchar(255) NOT NULL,
    user_id varchar(191) NOT NULL,
    email varchar(320),
    email_verified boolean NOT NULL DEFAULT false,
    verified_email_digest varchar(128),
    display_name text,
    picture_url text,
    disabled_at varchar(64),
    created_at varchar(64) NOT NULL,
    last_login_at varchar(64) NOT NULL,
    PRIMARY KEY (provider, subject)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_t4_relay_auth_identities_user_id ON t4_relay_auth_identities (user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_t4_relay_auth_identities_email_digest ON t4_relay_auth_identities (verified_email_digest)`,
  `CREATE TABLE IF NOT EXISTS t4_relay_auth_sessions (
    id varchar(64) PRIMARY KEY,
    user_id varchar(191) NOT NULL,
    client_id varchar(64) NOT NULL,
    device_label text,
    refresh_hash varchar(64) NOT NULL,
    previous_hash varchar(64),
    rotated_at varchar(64),
    dpop_jkt varchar(128),
    generation integer NOT NULL DEFAULT 1,
    created_at varchar(64) NOT NULL,
    last_used_at varchar(64) NOT NULL,
    idle_expires_at varchar(64) NOT NULL,
    absolute_expires_at varchar(64) NOT NULL,
    revoked_at varchar(64),
    revoked_reason varchar(64)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_relay_auth_sessions_refresh_hash ON t4_relay_auth_sessions (refresh_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_t4_relay_auth_sessions_previous_hash ON t4_relay_auth_sessions (previous_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_t4_relay_auth_sessions_user_id ON t4_relay_auth_sessions (user_id, revoked_at)`,
  `CREATE INDEX IF NOT EXISTS idx_t4_relay_auth_sessions_idle_expires ON t4_relay_auth_sessions (idle_expires_at)`,
  `CREATE TABLE IF NOT EXISTS t4_relay_auth_flows (
    id varchar(128) PRIMARY KEY,
    client_id varchar(64) NOT NULL,
    redirect_uri text NOT NULL,
    client_state text NOT NULL,
    code_challenge varchar(128) NOT NULL,
    dpop_jkt varchar(128),
    device_label text,
    google_verifier varchar(128) NOT NULL,
    google_nonce varchar(128) NOT NULL,
    browser_binding_hash varchar(64) NOT NULL,
    consent_token_hash varchar(64),
    code_hash varchar(64),
    user_id varchar(191),
    device_user_code varchar(32),
    created_at varchar(64) NOT NULL,
    expires_at varchar(64) NOT NULL,
    consumed_at varchar(64)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_relay_auth_flows_code_hash ON t4_relay_auth_flows (code_hash)`,
  `CREATE INDEX IF NOT EXISTS idx_t4_relay_auth_flows_expires_at ON t4_relay_auth_flows (expires_at)`,
  `CREATE TABLE IF NOT EXISTS t4_relay_auth_device_codes (
    id varchar(64) PRIMARY KEY,
    device_code_hash varchar(64) NOT NULL,
    user_code varchar(32) NOT NULL,
    client_id varchar(64) NOT NULL,
    device_label text,
    status varchar(32) NOT NULL DEFAULT 'pending',
    approved_user_id varchar(191),
    interval_seconds integer NOT NULL DEFAULT 5,
    next_poll_at varchar(64),
    created_at varchar(64) NOT NULL,
    expires_at varchar(64) NOT NULL,
    consumed_at varchar(64)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_relay_auth_device_codes_device_hash ON t4_relay_auth_device_codes (device_code_hash)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_t4_relay_auth_device_codes_user_code ON t4_relay_auth_device_codes (user_code)`,
  `CREATE INDEX IF NOT EXISTS idx_t4_relay_auth_device_codes_expires_at ON t4_relay_auth_device_codes (expires_at)`,
];

/**
 * Isolated idempotent T4 schema bootstrap using its own `__t4_migrations` ledger
 * so upstream Drizzle migrations never conflict with T4 auth tables.
 */
export const ensureT4AuthSchema = Effect.fn("t4.auth.ensureSchema")(function* (pgClient: PgClient) {
  yield* pgClient`
    CREATE TABLE IF NOT EXISTS __t4_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  const applied = yield* pgClient<{ id: string }>`SELECT id FROM __t4_migrations`;
  const appliedSet = new Set(applied.map((row) => row.id));
  if (appliedSet.has(T4_AUTH_MIGRATION_V1_ID)) {
    return;
  }
  yield* Effect.logInfo(`Applying T4 auth migration: ${T4_AUTH_MIGRATION_V1_ID}`);
  yield* pgClient.withTransaction(
    Effect.gen(function* () {
      for (const statement of T4_AUTH_MIGRATION_V1_STATEMENTS) {
        yield* pgClient.unsafe(statement).unprepared;
      }
      yield* pgClient`
        INSERT INTO __t4_migrations (id)
        VALUES (${T4_AUTH_MIGRATION_V1_ID})
        ON CONFLICT (id) DO NOTHING
      `;
    }),
  );
});
