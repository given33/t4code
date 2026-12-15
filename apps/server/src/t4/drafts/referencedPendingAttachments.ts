// oxlint-disable effecttsgo/node-builtin-import -- synchronous best-effort read-only lookup for pending attachment sweep.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

/**
 * Reads pending attachment IDs currently referenced by persisted synced composer drafts so the 24h
 * pending-upload sweep never deletes attachments belonging to active cross-device drafts.
 */
export function readSyncedDraftPendingAttachmentIds(stateDir: string): ReadonlySet<string> {
  const dbPath = NodePath.join(stateDir, "t4", "t4.sqlite");
  if (!NodeFS.existsSync(dbPath)) {
    return new Set();
  }

  let db: NodeSqlite.DatabaseSync | null = null;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT attachments_json FROM t4_synced_composer_drafts WHERE attachments_json != '[]'",
      )
      .all() as ReadonlyArray<{ readonly attachments_json?: unknown }>;
    const protectedIds = new Set<string>();
    for (const row of rows) {
      if (typeof row.attachments_json !== "string" || row.attachments_json.length === 0) {
        continue;
      }
      try {
        const parsed = JSON.parse(row.attachments_json) as unknown;
        if (!Array.isArray(parsed)) continue;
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
      } catch {
        continue;
      }
    }
    return protectedIds;
  } catch {
    return new Set();
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors on read-only inspection handle.
    }
  }
}
