import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2FallbackOrigin,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as SqlClient from "effect/sql/SqlClient";

export interface ProjectionFallbackRestoreCandidate {
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly fallbackOrigin: OrchestrationV2FallbackOrigin;
}

export interface ThreadPayloadRowLike {
  readonly payload_json: string;
  readonly updated_at: string;
}

export const queryFallbackRestoreCandidates = Effect.fn("t4.usage.queryFallbackRestoreCandidates")(
  function* <TRow extends ThreadPayloadRowLike, E>(
    sql: SqlClient.SqlClient,
    decodeThreadRow: (row: TRow) => Effect.Effect<OrchestrationV2AppThread, E>,
  ) {
    const rows = yield* sql<TRow>`
      SELECT t.payload_json, t.updated_at
      FROM orchestration_v2_projection_threads t
      WHERE t.deleted_at IS NULL
        AND t.archived_at IS NULL
        AND json_valid(t.payload_json)
        AND json_extract(t.payload_json, '$.fallbackOrigin') IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs run
          WHERE run.thread_id = t.thread_id
            AND run.status IN ('preparing', 'starting', 'running', 'waiting', 'queued')
        )
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests request
          WHERE request.thread_id = t.thread_id AND request.status = 'pending'
        )
      ORDER BY t.thread_id
    `;
    const candidates: Array<ProjectionFallbackRestoreCandidate> = [];
    for (const row of rows) {
      const thread = yield* decodeThreadRow(row).pipe(Effect.option);
      if (Option.isNone(thread) || thread.value.fallbackOrigin == null) continue;
      candidates.push({
        id: thread.value.id,
        projectId: thread.value.projectId,
        modelSelection: thread.value.modelSelection,
        fallbackOrigin: thread.value.fallbackOrigin,
      });
    }
    return candidates;
  },
);

export const queryFallbackRestoreWakeMs = (sql: SqlClient.SqlClient, nowIso: string) =>
  sql<{ readonly fallback_ms: number | null }>`
    SELECT
      MIN(CASE WHEN wake_jd > julianday(${nowIso})
        THEN (wake_jd - 2440587.5) * 86400000 END) AS fallback_ms
    FROM (
      SELECT CASE
        WHEN json_extract(payload_json, '$.fallbackOrigin.resetAt') IS NOT NULL
          THEN julianday(json_extract(payload_json, '$.fallbackOrigin.resetAt'))
        WHEN json_extract(payload_json, '$.fallbackOrigin.switchedAt') IS NOT NULL
          THEN julianday(json_extract(payload_json, '$.fallbackOrigin.switchedAt')) + (15.0 / 1440.0)
        END AS wake_jd
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND archived_at IS NULL
        AND json_valid(payload_json)
        AND json_extract(payload_json, '$.fallbackOrigin') IS NOT NULL
    )
  `.pipe(Effect.map((rows) => rows[0]?.fallback_ms ?? null));
