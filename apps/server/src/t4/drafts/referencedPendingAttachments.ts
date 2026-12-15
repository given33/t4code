// oxlint-disable effecttsgo/node-builtin-import -- synchronous best-effort read-only lookup for pending attachment sweep.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

export type ReadSyncedDraftPendingAttachmentsResult =
  | { readonly ok: true; readonly protectedIds: ReadonlySet<string> }
  | { readonly ok: false; readonly reason: string };

/**
 * Reads pending attachment IDs currently referenced by persisted synced composer drafts so the 24h
 * pending-upload sweep never deletes attachments belonging to active cross-device drafts.
 *
 * Fails closed (`ok: false`) whenever `t4.sqlite` exists but cannot be read cleanly (e.g.
 * `SQLITE_BUSY`, missing schema, or corrupted `attachments_json`), signaling callers to skip
 * completed pending attachment deletion rather than risking permanent data loss.
 */
export function readSyncedDraftPendingAttachmentIds(
  stateDir: string,
): ReadSyncedDraftPendingAttachmentsResult {
  const dbPath = NodePath.join(stateDir, "t4", "t4.sqlite");
  if (!NodeFS.existsSync(dbPath)) {
    return { ok: true, protectedIds: new Set() };
  }

  let db: NodeSqlite.DatabaseSync | null = null;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true, timeout: 1_000 });
    const rows = db
      .prepare(
        "SELECT attachments_json FROM t4_synced_composer_drafts WHERE attachments_json != '[]'",
      )
      .all() as ReadonlyArray<{ readonly attachments_json?: unknown }>;
    const protectedIds = new Set<string>();
    for (const row of rows) {
      if (typeof row.attachments_json !== "string" || row.attachments_json.length === 0) {
        return { ok: false, reason: "invalid_attachments_json_column" };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.attachments_json);
      } catch (error) {
        return {
          ok: false,
          reason: `corrupted_attachments_json: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
      if (!Array.isArray(parsed)) {
        return { ok: false, reason: "attachments_json_not_array" };
      }
      for (const item of parsed) {
        if (
          typeof item === "object" &&
          item !== null &&
          "uploadedAttachmentId" in item &&
          typeof (item as { readonly uploadedAttachmentId?: unknown }).uploadedAttachmentId ===
            "string"
        ) {
          protectedIds.add(
            (item as { readonly uploadedAttachmentId: string }).uploadedAttachmentId,
          );
        }
      }
    }
    return { ok: true, protectedIds };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors on read-only inspection handle.
    }
  }
}
