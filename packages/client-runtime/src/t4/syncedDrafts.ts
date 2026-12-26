import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  SyncedComposerDraft,
  SyncedComposerDraftAttachment,
  SyncedDraftEvent,
} from "@t3tools/contracts/t4/syncedDraft";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { subscribe } from "../rpc/client.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
} from "../state/runtime.ts";

export const SYNCED_DRAFT_DEBOUNCE_MS = 1_500;
export const SYNCED_DRAFT_MAX_WAIT_MS = 8_000;
export const SYNCED_DRAFT_RETRY_DELAYS_MS: ReadonlyArray<number> = [
  2_000, 4_000, 8_000, 16_000, 30_000,
];
const DEFAULT_RETRY_JITTER_RATIO = 0.15;

export function createSyncedDraftClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Ephemeral client id constructed outside an Effect runtime.
    return crypto.randomUUID();
  }
  // oxlint-disable-next-line effecttsgo/global-date, effecttsgo/global-random -- Fallback id outside an Effect runtime.
  return `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface SyncedDraftPayload {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments: ReadonlyArray<SyncedComposerDraftAttachment>;
}

export type SyncedDraftDiagnosticName =
  | "draft.sync.subscribe.failed"
  | "draft.sync.snapshot.received"
  | "draft.sync.flush.failed"
  | "draft.sync.flush.recovered"
  | "draft.sync.remote.skipped"
  | "draft.sync.hydration.failed"
  | "draft.sync.hydration.recovered";

export interface SyncedDraftDiagnosticPayload {
  readonly environmentId: EnvironmentId;
  readonly threadIdRedacted?: string;
  readonly sourceClientId?: string | null;
  readonly eventType?: string;
  readonly revision?: number;
  readonly attachmentCount?: number;
  readonly stage?: string;
  readonly httpStatus?: number;
  readonly attempt?: number;
  readonly exhausted?: boolean;
  readonly reason?: string;
  readonly draftCount?: number;
}

export function redactSyncedDraftThreadId(threadId: string): string {
  if (threadId.length <= 8) return threadId;
  return `…${threadId.slice(-8)}`;
}

export function emitSyncedDraftDiagnostic(
  name: SyncedDraftDiagnosticName,
  payload: SyncedDraftDiagnosticPayload,
): void {
  if (typeof console === "undefined") return;
  const isFailure = name.endsWith(".failed");
  if (isFailure) {
    // oxlint-disable-next-line effecttsgo/global-console -- Local client diagnostic outside an Effect runtime.
    console.warn(`[${name}]`, payload);
  } else if (name.endsWith(".recovered")) {
    // oxlint-disable-next-line effecttsgo/global-console -- Local client diagnostic outside an Effect runtime.
    console.info(`[${name}]`, payload);
  }
}

function normalizeAttachmentTuple(attachment: SyncedComposerDraftAttachment) {
  return [
    attachment.id,
    attachment.type,
    attachment.uploadedAttachmentId,
    attachment.name,
    attachment.mimeType,
    attachment.sizeBytes,
    attachment.source?._tag ?? null,
  ] as const;
}

export function syncedDraftFingerprint(
  text: string,
  attachments: ReadonlyArray<SyncedComposerDraftAttachment>,
): string {
  // Sort attachment tuples so Web ([...images, ...files]) and Mobile (mixed order) agree on identity.
  const normalizedAttachments = attachments.map(normalizeAttachmentTuple).sort((left, right) => {
    for (let i = 0; i < left.length; i += 1) {
      const a = String(left[i] ?? "");
      const b = String(right[i] ?? "");
      if (a < b) return -1;
      if (a > b) return 1;
    }
    return 0;
  });
  return JSON.stringify([text, normalizedAttachments]);
}

export function isSyncedDraftEmpty(
  text: string,
  attachments: ReadonlyArray<SyncedComposerDraftAttachment>,
): boolean {
  return text.trim().length === 0 && attachments.length === 0;
}

export interface SyncedDraftSequencedEvent {
  readonly seq: number;
  readonly event: SyncedDraftEvent;
}

export interface SyncedDraftStreamEnvelope {
  readonly seq: number;
  readonly subscriptionId: number;
  readonly event: SyncedDraftEvent;
  /** True when the undrained buffer exceeded its cap and dropped intermediate deltas before a snapshot. */
  readonly overflowed: boolean;
  /**
   * Drains every buffered event produced since the previous drain in exact causal order.
   * Prevents Effect Atom chunk-tailing or synchronous multi-chunk coalescing from dropping events.
   */
  readonly drainEvents: () => ReadonlyArray<SyncedDraftSequencedEvent>;
}

const MAX_BUFFERED_STREAM_EVENTS = 2_000;

export function bufferSyncedDraftStream<E, R>(
  stream: Stream.Stream<SyncedDraftEvent, E, R>,
  subscriptionId: number,
  nextSeq: () => number,
): Stream.Stream<SyncedDraftStreamEnvelope, E, R> {
  return Stream.unwrap(
    Effect.sync(() => {
      const buffer: Array<SyncedDraftSequencedEvent> = [];
      let overflowed = false;
      const drainEvents = (): ReadonlyArray<SyncedDraftSequencedEvent> => {
        overflowed = false;
        return buffer.length === 0 ? [] : buffer.splice(0, buffer.length);
      };

      return stream.pipe(
        // Rechunk to 1 and buffer every item so neither chunk-tailing nor synchronous Atom coalescing can drop an event.
        Stream.rechunk(1),
        Stream.map((event): SyncedDraftStreamEnvelope => {
          const seq = nextSeq();
          if (event.type === "snapshot") {
            // An authoritative snapshot supersedes any older undrained events from the same stream.
            buffer.length = 0;
            overflowed = false;
          } else if (buffer.length >= MAX_BUFFERED_STREAM_EVENTS) {
            buffer.shift();
            overflowed = true;
          }
          buffer.push({ seq, event });
          return { seq, subscriptionId, event, overflowed, drainEvents };
        }),
      );
    }),
  );
}

export function createSyncedDraftEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  let seq = 0;
  let nextSubscriptionId = 0;
  const nextSeq = () => {
    seq += 1;
    return seq;
  };
  return {
    upsert: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:synced-drafts:upsert",
      tag: WS_METHODS.syncedDraftsUpsert,
      concurrency: {
        mode: "latest",
        key: (target) => `${target.environmentId}:${target.input.threadId}`,
      },
    }),
    clear: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:synced-drafts:clear",
      tag: WS_METHODS.syncedDraftsClear,
      concurrency: {
        mode: "latest",
        key: (target) => `${target.environmentId}:${target.input.threadId}`,
      },
    }),
    subscribe: createEnvironmentSubscriptionAtomFamily(runtime, {
      label: "environment-subscription:synced-drafts",
      idleTtlMs: 0,
      subscribe: (generation: number | undefined, environmentId: EnvironmentId) =>
        Stream.unwrap(
          Effect.sync(() => {
            const subscriptionId = generation ?? ++nextSubscriptionId;
            return bufferSyncedDraftStream(
              subscribe(WS_METHODS.syncedDraftsSubscribe, undefined, {
                onExpectedFailure: (cause) =>
                  Effect.logWarning("draft.sync.subscribe.failed", {
                    environmentId,
                    subscriptionId,
                    cause: Cause.pretty(cause),
                  }),
                retryExpectedFailureAfter: "2 seconds",
              }),
              subscriptionId,
              nextSeq,
            );
          }),
        ),
    }),
  };
}

export type SyncedDraftFlushOutcome =
  | "ok"
  | "dispatch_guarded"
  | "transient_failure"
  | "offline"
  | "auth_denied"
  | "permanent_failure"
  | "unknown";

export function classifySyncedDraftRpcFailure(
  cause: Cause.Cause<unknown>,
): SyncedDraftFlushOutcome {
  for (const reason of cause.reasons) {
    if (reason._tag !== "Fail") continue;
    const error = reason.error;
    if (typeof error === "object" && error !== null && "_tag" in error) {
      const tag = String((error as { readonly _tag?: unknown })._tag ?? "");
      if (tag === "SyncedDraftValidationError") {
        return "permanent_failure";
      }
      if (
        tag === "EnvironmentAuthorizationError" ||
        tag === "EnvironmentRpcUnauthorizedError" ||
        tag === "AuthForbiddenError" ||
        tag === "AuthUnauthorizedError" ||
        tag === "PermissionDeniedError"
      ) {
        return "auth_denied";
      }
    }
  }
  return "transient_failure";
}

interface PendingEntry {
  payload: SyncedDraftPayload;
  fingerprint: string;
  readyToFlush: boolean;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  maxWaitTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
}

interface InFlightEntry {
  readonly payload: SyncedDraftPayload;
  readonly fingerprint: string;
  readonly epoch: number;
  readonly isClear: boolean;
}

export interface SyncedDraftSchedulerOptions {
  readonly selfClientId: string;
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
  readonly retryDelaysMs?: ReadonlyArray<number>;
  readonly jitterRatio?: number;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly onDiagnostic?: (
    name: SyncedDraftDiagnosticName,
    payload: SyncedDraftDiagnosticPayload,
  ) => void;
  /**
   * Return a classified outcome or `false` (or reject) when the push could not be delivered so the
   * scheduler keeps the draft dirty and retries with bounded backoff or on reconnect.
   */
  readonly onFlush: (
    payload: SyncedDraftPayload,
    sourceClientId: string,
  ) => SyncedDraftFlushOutcome | boolean | void | Promise<SyncedDraftFlushOutcome | boolean | void>;
}

export interface SyncedDraftScheduleOptions {
  readonly immediate?: boolean;
  readonly isExplicitClear?: boolean;
}

export interface SyncedDraftScheduler {
  readonly schedule: (
    key: string,
    payload: SyncedDraftPayload,
    options?: SyncedDraftScheduleOptions,
  ) => void;
  readonly recordOfflineDraft: (key: string, payload: SyncedDraftPayload) => void;
  readonly recordOfflineClear: (key: string, payload: SyncedDraftPayload) => void;
  readonly flushKey: (key: string) => void;
  readonly flushEnvironment: (
    environmentId: EnvironmentId,
    filter?: (key: string) => boolean,
  ) => void;
  readonly flushAll: () => void;
  readonly isDirty: (key: string) => boolean;
  readonly shouldApplyRemote: (
    key: string,
    sourceClientId: string | null,
    remoteUpdatedAtIso: string,
  ) => boolean;
  readonly shouldApplyRemoteClear: (key: string, sourceClientId: string | null) => boolean;
  readonly markRemoteApplied: (
    key: string,
    draft: Pick<SyncedComposerDraft, "text" | "attachments"> | null,
  ) => void;
  readonly forgetKey: (key: string) => void;
  readonly withRemoteSuppression: <T>(key: string, fn: () => T) => T;
  readonly isSuppressed: (key: string) => boolean;
  readonly dispose: () => void;
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function normalizeFlushOutcome(
  value: SyncedDraftFlushOutcome | boolean | void,
): SyncedDraftFlushOutcome {
  if (value === undefined || value === true || value === "ok") return "ok";
  if (value === false) return "transient_failure";
  return value;
}

export function createSyncedDraftScheduler(
  options: SyncedDraftSchedulerOptions,
): SyncedDraftScheduler {
  const debounceMs = options.debounceMs ?? SYNCED_DRAFT_DEBOUNCE_MS;
  const maxWaitMs = options.maxWaitMs ?? SYNCED_DRAFT_MAX_WAIT_MS;
  const retryDelaysMs = options.retryDelaysMs ?? SYNCED_DRAFT_RETRY_DELAYS_MS;
  const jitterRatio = options.jitterRatio ?? DEFAULT_RETRY_JITTER_RATIO;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const reportDiagnostic = options.onDiagnostic ?? emitSyncedDraftDiagnostic;

  const pendingByKey = new Map<string, PendingEntry>();
  const inFlightByKey = new Map<string, InFlightEntry>();
  const epochByKey = new Map<string, number>();
  const retryCountByKey = new Map<string, number>();
  const hadFailureByKey = new Set<string>();
  const permanentFailureByKey = new Set<string>();
  const lastAckedFingerprintByKey = new Map<string, string>();
  const dirtySinceMsByKey = new Map<string, number>();
  const lastLocalClearMsByKey = new Map<string, number>();
  const suppressedKeys = new Set<string>();
  let disposed = false;

  const bumpEpoch = (key: string): number => {
    const next = (epochByKey.get(key) ?? 0) + 1;
    epochByKey.set(key, next);
    return next;
  };

  const clearTimers = (entry: PendingEntry) => {
    if (entry.debounceTimer !== null) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    if (entry.maxWaitTimer !== null) {
      clearTimeout(entry.maxWaitTimer);
      entry.maxWaitTimer = null;
    }
    if (entry.retryTimer !== null) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
  };

  const retryDelayForAttempt = (attemptIndex: number): number | null => {
    if (attemptIndex < 0 || attemptIndex >= retryDelaysMs.length) return null;
    const base = retryDelaysMs[attemptIndex];
    if (base === undefined) return null;
    if (jitterRatio <= 0 || base <= 0) return base;
    const offset = (random() * 2 - 1) * jitterRatio;
    return Math.max(0, Math.round(base * (1 + offset)));
  };

  const armRetryTimer = (key: string, entry: PendingEntry, outcome: SyncedDraftFlushOutcome) => {
    if (entry.retryTimer !== null) return;
    const attemptIndex = retryCountByKey.get(key) ?? 0;
    const delayMs = retryDelayForAttempt(attemptIndex);
    const isFirstFailure = !hadFailureByKey.has(key);
    hadFailureByKey.add(key);

    if (delayMs === null) {
      reportDiagnostic("draft.sync.flush.failed", {
        environmentId: entry.payload.environmentId,
        threadIdRedacted: redactSyncedDraftThreadId(entry.payload.threadId),
        attachmentCount: entry.payload.attachments.length,
        stage: outcome,
        attempt: attemptIndex,
        exhausted: true,
      });
      return;
    }

    if (isFirstFailure) {
      reportDiagnostic("draft.sync.flush.failed", {
        environmentId: entry.payload.environmentId,
        threadIdRedacted: redactSyncedDraftThreadId(entry.payload.threadId),
        attachmentCount: entry.payload.attachments.length,
        stage: outcome,
        attempt: attemptIndex + 1,
        exhausted: false,
      });
    }

    retryCountByKey.set(key, attemptIndex + 1);
    // oxlint-disable-next-line effecttsgo/global-timers -- Synchronous retry backoff outside an Effect runtime.
    entry.retryTimer = setTimeout(() => {
      const current = pendingByKey.get(key);
      if (!current || current !== entry) return;
      current.retryTimer = null;
      executeFlush(key);
    }, delayMs);
  };

  const executeFlush = (key: string) => {
    const entry = pendingByKey.get(key);
    if (!entry) return;

    // Serialize flushes per thread so a clear/upsert pair can never overtake each other in flight.
    if (inFlightByKey.has(key)) {
      clearTimers(entry);
      entry.readyToFlush = true;
      return;
    }

    clearTimers(entry);
    pendingByKey.delete(key);

    if (lastAckedFingerprintByKey.get(key) === entry.fingerprint) {
      dirtySinceMsByKey.delete(key);
      retryCountByKey.delete(key);
      hadFailureByKey.delete(key);
      return;
    }

    const inFlight: InFlightEntry = {
      payload: entry.payload,
      fingerprint: entry.fingerprint,
      epoch: epochByKey.get(key) ?? 0,
      isClear: isSyncedDraftEmpty(entry.payload.text, entry.payload.attachments),
    };
    inFlightByKey.set(key, inFlight);

    const finalize = (rawOutcome: SyncedDraftFlushOutcome | boolean | void) => {
      const outcome = normalizeFlushOutcome(rawOutcome);
      if (inFlightByKey.get(key) === inFlight) {
        inFlightByKey.delete(key);
      }
      if (disposed || (epochByKey.get(key) ?? 0) !== inFlight.epoch) {
        return;
      }

      if (outcome === "ok") {
        permanentFailureByKey.delete(key);
        lastAckedFingerprintByKey.set(key, inFlight.fingerprint);
        if (inFlight.isClear) {
          lastLocalClearMsByKey.set(key, now());
        } else {
          lastLocalClearMsByKey.delete(key);
        }

        const priorAttempts = retryCountByKey.get(key) ?? 0;
        const recovered = hadFailureByKey.delete(key);
        retryCountByKey.delete(key);
        if (recovered) {
          reportDiagnostic("draft.sync.flush.recovered", {
            environmentId: inFlight.payload.environmentId,
            threadIdRedacted: redactSyncedDraftThreadId(inFlight.payload.threadId),
            attachmentCount: inFlight.payload.attachments.length,
            attempt: priorAttempts,
          });
        }

        const queued = pendingByKey.get(key);
        if (queued) {
          if (queued.readyToFlush) {
            executeFlush(key);
          }
        } else {
          dirtySinceMsByKey.delete(key);
        }
        return;
      }

      const queued = pendingByKey.get(key);
      if (outcome === "dispatch_guarded") {
        // Server dropped a stale upsert matching a just-dispatched message: do NOT mark the
        // non-empty payload as acked (so a genuine future re-type still syncs) and do NOT retry it.
        permanentFailureByKey.delete(key);
        retryCountByKey.delete(key);
        hadFailureByKey.delete(key);
        if (queued) {
          if (queued.readyToFlush) {
            executeFlush(key);
          }
        } else {
          dirtySinceMsByKey.delete(key);
        }
        return;
      }

      if (outcome === "permanent_failure") {
        reportDiagnostic("draft.sync.flush.failed", {
          environmentId: inFlight.payload.environmentId,
          threadIdRedacted: redactSyncedDraftThreadId(inFlight.payload.threadId),
          attachmentCount: inFlight.payload.attachments.length,
          stage: outcome,
          exhausted: true,
        });
        retryCountByKey.delete(key);
        hadFailureByKey.delete(key);
        if (queued) {
          permanentFailureByKey.delete(key);
          if (queued.readyToFlush) {
            executeFlush(key);
          }
        } else {
          // Stop automatic retries, but retain local dirty protection so an empty snapshot does not wipe the draft.
          permanentFailureByKey.add(key);
          dirtySinceMsByKey.delete(key);
        }
        return;
      }

      // Delivery failed or outcome is unknown: server state may have diverged from lastAcked,
      // so invalidate lastAcked when the request actually hit transport and preserve dirty state.
      if (outcome === "transient_failure" || outcome === "unknown") {
        lastAckedFingerprintByKey.delete(key);
      }
      if (!dirtySinceMsByKey.has(key)) {
        dirtySinceMsByKey.set(key, now());
      }

      const retryable = outcome === "transient_failure" || outcome === "unknown";
      if (queued) {
        if (retryable && queued.readyToFlush && queued.debounceTimer === null) {
          armRetryTimer(key, queued, outcome);
        }
        return;
      }

      const requeued: PendingEntry = {
        payload: inFlight.payload,
        fingerprint: inFlight.fingerprint,
        readyToFlush: true,
        debounceTimer: null,
        maxWaitTimer: null,
        retryTimer: null,
      };
      pendingByKey.set(key, requeued);
      if (retryable) {
        armRetryTimer(key, requeued, outcome);
      }
    };

    try {
      const result = options.onFlush(inFlight.payload, options.selfClientId);
      if (isPromiseLike<SyncedDraftFlushOutcome | boolean | void>(result)) {
        void Promise.resolve(result).then(
          (resolved) => finalize(resolved),
          () => finalize("transient_failure"),
        );
      } else {
        finalize(result);
      }
    } catch {
      finalize("transient_failure");
    }
  };

  const recordOfflineClear = (key: string, payload: SyncedDraftPayload) => {
    if (suppressedKeys.has(key)) return;
    permanentFailureByKey.delete(key);
    const existing = pendingByKey.get(key);
    if (existing) {
      clearTimers(existing);
      pendingByKey.delete(key);
    }
    retryCountByKey.delete(key);
    const clearTime = now();
    lastLocalClearMsByKey.set(key, clearTime);
    const lastAcked = lastAckedFingerprintByKey.get(key);
    const emptyFp = syncedDraftFingerprint("", []);
    if (lastAcked === undefined && !inFlightByKey.has(key)) {
      dirtySinceMsByKey.delete(key);
      hadFailureByKey.delete(key);
      return;
    }
    if (lastAcked === emptyFp && !inFlightByKey.has(key)) {
      dirtySinceMsByKey.delete(key);
      hadFailureByKey.delete(key);
      return;
    }
    if (!dirtySinceMsByKey.has(key)) {
      dirtySinceMsByKey.set(key, clearTime);
    }
    // Park silently with no timers until the environment reconnects and calls flushEnvironment.
    pendingByKey.set(key, {
      payload,
      fingerprint: emptyFp,
      readyToFlush: true,
      debounceTimer: null,
      maxWaitTimer: null,
      retryTimer: null,
    });
  };

  const recordOfflineDraft = (key: string, payload: SyncedDraftPayload) => {
    if (suppressedKeys.has(key)) return;
    permanentFailureByKey.delete(key);
    if (isSyncedDraftEmpty(payload.text, payload.attachments)) {
      recordOfflineClear(key, payload);
      return;
    }
    const fingerprint = syncedDraftFingerprint(payload.text, payload.attachments);
    if (!inFlightByKey.has(key) && lastAckedFingerprintByKey.get(key) === fingerprint) {
      const existing = pendingByKey.get(key);
      if (existing) {
        clearTimers(existing);
        pendingByKey.delete(key);
      }
      dirtySinceMsByKey.delete(key);
      retryCountByKey.delete(key);
      hadFailureByKey.delete(key);
      return;
    }
    lastLocalClearMsByKey.delete(key);
    if (!dirtySinceMsByKey.has(key)) {
      dirtySinceMsByKey.set(key, now());
    }
    const existing = pendingByKey.get(key);
    if (existing) {
      if (existing.fingerprint === fingerprint && existing.readyToFlush) {
        return;
      }
      clearTimers(existing);
    }
    pendingByKey.set(key, {
      payload,
      fingerprint,
      readyToFlush: true,
      debounceTimer: null,
      maxWaitTimer: null,
      retryTimer: null,
    });
  };

  return {
    schedule: (key, payload, scheduleOptions) => {
      if (suppressedKeys.has(key)) return;
      permanentFailureByKey.delete(key);
      const fingerprint = syncedDraftFingerprint(payload.text, payload.attachments);
      const lastAcked = lastAckedFingerprintByKey.get(key);
      const inFlight = inFlightByKey.get(key);
      const empty = isSyncedDraftEmpty(payload.text, payload.attachments);

      // If the latest target matches what is already acked (with nothing else in flight), cancel any pending timer.
      if (!inFlight && fingerprint === lastAcked) {
        const existing = pendingByKey.get(key);
        const cancelledNonEmptyPending =
          existing !== undefined &&
          !isSyncedDraftEmpty(existing.payload.text, existing.payload.attachments);
        if (existing) {
          clearTimers(existing);
          pendingByKey.delete(key);
        }
        dirtySinceMsByKey.delete(key);
        retryCountByKey.delete(key);
        hadFailureByKey.delete(key);
        if (empty && (cancelledNonEmptyPending || scheduleOptions?.isExplicitClear === true)) {
          lastLocalClearMsByKey.set(key, now());
        }
        return;
      }

      // Never push an initial empty draft for a thread that has neither been synced nor has an upsert in flight,
      // AND ALWAYS cancel any armed debounce timer so a sent/cleared draft cannot fire later and resurrect!
      if (lastAcked === undefined && !inFlight && empty) {
        const existing = pendingByKey.get(key);
        const cancelledNonEmptyPending =
          existing !== undefined &&
          !isSyncedDraftEmpty(existing.payload.text, existing.payload.attachments);
        if (existing) {
          clearTimers(existing);
          pendingByKey.delete(key);
        }
        dirtySinceMsByKey.delete(key);
        retryCountByKey.delete(key);
        hadFailureByKey.delete(key);
        if (cancelledNonEmptyPending || scheduleOptions?.isExplicitClear === true) {
          lastLocalClearMsByKey.set(key, now());
        }
        return;
      }

      if (!empty) {
        lastLocalClearMsByKey.delete(key);
      }

      if (!dirtySinceMsByKey.has(key)) {
        dirtySinceMsByKey.set(key, now());
      }

      const existing = pendingByKey.get(key);
      if (existing && existing.fingerprint === fingerprint && existing.retryTimer !== null) {
        // Identical payload already has an active retry timer; do not reset backoff.
        if (scheduleOptions?.immediate === true) {
          clearTimers(existing);
          retryCountByKey.delete(key);
          executeFlush(key);
        }
        return;
      }

      if (scheduleOptions?.immediate === true) {
        if (existing) clearTimers(existing);
        retryCountByKey.delete(key);
        pendingByKey.set(key, {
          payload,
          fingerprint,
          readyToFlush: true,
          debounceTimer: null,
          maxWaitTimer: null,
          retryTimer: null,
        });
        executeFlush(key);
        return;
      }

      if (existing) {
        if (existing.fingerprint === fingerprint && existing.readyToFlush) {
          // Already parked waiting for reconnect/in-flight completion; never re-arm timers on identical state.
          return;
        }
        if (existing.fingerprint !== fingerprint) {
          retryCountByKey.delete(key);
        }
        existing.payload = payload;
        existing.fingerprint = fingerprint;
        existing.readyToFlush = false;
        if (existing.retryTimer !== null) {
          clearTimeout(existing.retryTimer);
          existing.retryTimer = null;
        }
        if (existing.debounceTimer !== null) {
          clearTimeout(existing.debounceTimer);
        }
        // oxlint-disable-next-line effecttsgo/global-timers -- Synchronous UI debounce outside an Effect runtime.
        existing.debounceTimer = setTimeout(() => executeFlush(key), debounceMs);
        if (existing.maxWaitTimer === null) {
          // oxlint-disable-next-line effecttsgo/global-timers -- Synchronous UI max-wait cap outside an Effect runtime.
          existing.maxWaitTimer = setTimeout(() => executeFlush(key), maxWaitMs);
        }
        return;
      }

      const entry: PendingEntry = {
        payload,
        fingerprint,
        readyToFlush: false,
        // oxlint-disable-next-line effecttsgo/global-timers -- Synchronous UI debounce outside an Effect runtime.
        debounceTimer: setTimeout(() => executeFlush(key), debounceMs),
        // oxlint-disable-next-line effecttsgo/global-timers -- Synchronous UI max-wait cap outside an Effect runtime.
        maxWaitTimer: setTimeout(() => executeFlush(key), maxWaitMs),
        retryTimer: null,
      };
      pendingByKey.set(key, entry);
    },

    recordOfflineDraft,
    recordOfflineClear,

    flushKey: (key) => {
      retryCountByKey.delete(key);
      executeFlush(key);
    },

    flushEnvironment: (environmentId, filter) => {
      for (const [key, entry] of Array.from(pendingByKey.entries())) {
        if (
          entry.payload.environmentId === environmentId &&
          (filter === undefined || filter(key))
        ) {
          retryCountByKey.delete(key);
          executeFlush(key);
        }
      }
    },

    flushAll: () => {
      for (const key of Array.from(pendingByKey.keys())) {
        retryCountByKey.delete(key);
        executeFlush(key);
      }
    },

    isDirty: (key) =>
      dirtySinceMsByKey.has(key) ||
      pendingByKey.has(key) ||
      inFlightByKey.has(key) ||
      permanentFailureByKey.has(key),

    shouldApplyRemote: (key, sourceClientId, remoteUpdatedAtIso) => {
      if (sourceClientId !== null && sourceClientId === options.selfClientId) {
        return false;
      }
      const remoteMs = Date.parse(remoteUpdatedAtIso);
      const dirtySince = dirtySinceMsByKey.get(key);
      if (dirtySince !== undefined) {
        if (!Number.isNaN(remoteMs) && remoteMs <= dirtySince) {
          return false;
        }
      }
      const lastLocalClearMs = lastLocalClearMsByKey.get(key);
      if (
        lastLocalClearMs !== undefined &&
        !Number.isNaN(remoteMs) &&
        remoteMs <= lastLocalClearMs
      ) {
        return false;
      }
      return true;
    },

    shouldApplyRemoteClear: (_key, sourceClientId) => {
      return sourceClientId === null || sourceClientId !== options.selfClientId;
    },

    markRemoteApplied: (key, draft) => {
      bumpEpoch(key);
      const existing = pendingByKey.get(key);
      if (existing) {
        clearTimers(existing);
        pendingByKey.delete(key);
      }
      inFlightByKey.delete(key);
      dirtySinceMsByKey.delete(key);
      retryCountByKey.delete(key);
      hadFailureByKey.delete(key);
      permanentFailureByKey.delete(key);
      if (draft === null) {
        lastAckedFingerprintByKey.set(key, syncedDraftFingerprint("", []));
      } else {
        lastLocalClearMsByKey.delete(key);
        lastAckedFingerprintByKey.set(key, syncedDraftFingerprint(draft.text, draft.attachments));
      }
    },

    forgetKey: (key) => {
      bumpEpoch(key);
      const existing = pendingByKey.get(key);
      if (existing) {
        clearTimers(existing);
        pendingByKey.delete(key);
      }
      inFlightByKey.delete(key);
      dirtySinceMsByKey.delete(key);
      retryCountByKey.delete(key);
      hadFailureByKey.delete(key);
      permanentFailureByKey.delete(key);
      lastLocalClearMsByKey.delete(key);
      lastAckedFingerprintByKey.delete(key);
    },

    withRemoteSuppression: (key, fn) => {
      suppressedKeys.add(key);
      try {
        return fn();
      } finally {
        suppressedKeys.delete(key);
      }
    },

    isSuppressed: (key) => suppressedKeys.has(key),

    dispose: () => {
      disposed = true;
      for (const entry of pendingByKey.values()) {
        clearTimers(entry);
      }
      pendingByKey.clear();
      inFlightByKey.clear();
      epochByKey.clear();
      retryCountByKey.clear();
      hadFailureByKey.clear();
      permanentFailureByKey.clear();
      dirtySinceMsByKey.clear();
      lastLocalClearMsByKey.clear();
      suppressedKeys.clear();
    },
  };
}

export interface DraftPromotionRouteState {
  readonly routeThreadKey: string | null;
  readonly activeThreadPromoted: boolean;
}

export const INITIAL_DRAFT_PROMOTION_ROUTE_STATE: DraftPromotionRouteState = {
  routeThreadKey: null,
  activeThreadPromoted: false,
};

/**
 * Keeps a freshly opened draftless thread in place while editing; promotes on leave,
 * holds already-promoted threads when re-entered, and disarms if cleared to empty.
 */
export function advanceDraftPromotionRouteState(
  previous: DraftPromotionRouteState,
  routeThreadKey: string | null,
  draftThreadKeys: ReadonlySet<string>,
): DraftPromotionRouteState {
  const hasDraftOnRoute = routeThreadKey !== null && draftThreadKeys.has(routeThreadKey);
  if (previous.routeThreadKey !== routeThreadKey) {
    return { routeThreadKey, activeThreadPromoted: hasDraftOnRoute };
  }
  if (previous.activeThreadPromoted && !hasDraftOnRoute) {
    return { routeThreadKey, activeThreadPromoted: false };
  }
  return previous;
}

/**
 * Filters `draftThreadKeys` to only those currently eligible to float to the top of the list.
 */
export function resolvePromotedDraftThreadKeys(
  draftThreadKeys: ReadonlySet<string>,
  routeState: DraftPromotionRouteState,
): ReadonlySet<string> {
  if (draftThreadKeys.size === 0) return draftThreadKeys;
  if (
    routeState.routeThreadKey !== null &&
    !routeState.activeThreadPromoted &&
    draftThreadKeys.has(routeState.routeThreadKey)
  ) {
    const filtered = new Set(draftThreadKeys);
    filtered.delete(routeState.routeThreadKey);
    return filtered;
  }
  return draftThreadKeys;
}

/**
 * Stably floats threads with a promoted unsent draft to the top of a sorted list
 * while preserving relative order among drafted threads and among non-draft threads.
 */
export function promoteDraftThreadsFirst<
  T extends { readonly id: string; readonly environmentId: string },
>(
  threads: readonly T[],
  promotedDraftKeys?: ReadonlySet<string>,
  predicate?: (thread: T) => boolean,
): T[] {
  if (!promotedDraftKeys || promotedDraftKeys.size === 0 || threads.length <= 1) {
    return [...threads];
  }
  const withDraft: T[] = [];
  const withoutDraft: T[] = [];
  for (const thread of threads) {
    if (
      promotedDraftKeys.has(`${thread.environmentId}:${thread.id}`) &&
      (predicate === undefined || predicate(thread))
    ) {
      withDraft.push(thread);
    } else {
      withoutDraft.push(thread);
    }
  }
  return withDraft.length === 0 || withoutDraft.length === 0
    ? [...threads]
    : [...withDraft, ...withoutDraft];
}
