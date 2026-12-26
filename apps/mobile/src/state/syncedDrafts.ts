import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  SyncedComposerDraft,
  SyncedComposerDraftAttachment,
  SyncedDraftEvent,
} from "@t3tools/contracts/t4/syncedDraft";
import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  classifySyncedDraftRpcFailure,
  createSyncedDraftClientId,
  createSyncedDraftEnvironmentAtoms,
  createSyncedDraftScheduler,
  emitSyncedDraftDiagnostic,
  isSyncedDraftEmpty,
  redactSyncedDraftThreadId,
  syncedDraftFingerprint,
  type SyncedDraftDiagnosticName,
  type SyncedDraftDiagnosticPayload,
  type SyncedDraftFlushOutcome,
  type SyncedDraftPayload,
  type SyncedDraftScheduler,
} from "@t3tools/client-runtime/t4/synced-drafts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { AppState, type AppStateStatus } from "react-native";

import { connectionAtomRuntime } from "../connection/runtime";
import type { DraftComposerAttachment } from "../lib/composerImages";
import { refreshAssetUrl } from "./assets";
import { appAtomRegistry } from "./atom-registry";
import { isNewTaskDraftKey } from "./new-task-draft-key";
import { isQueuedEditDraftKey } from "./queued-edit-draft-key";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "./session";
import {
  applyRemoteSyncedComposerDraft,
  clearComposerDraftSyncPending,
  composerDraftsAtom,
  ensureComposerDraftsLoaded,
  isHydratingPersistedComposerDrafts,
  type ComposerDraft,
} from "./use-composer-drafts";
import { workspaceConnections } from "./workspace";

export const syncedDraftEnvironment = createSyncedDraftEnvironmentAtoms(connectionAtomRuntime);

const subscribableSyncedDraftEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const environments = get(workspaceConnections.environmentsAtom);
  const configs = get(environmentServerConfigsAtom);
  const ids: EnvironmentId[] = [];
  for (const environment of environments) {
    if (environment.connectionState !== "connected") continue;
    const config = configs.get(environment.environmentId);
    if (config?.environment.capabilities.syncedDrafts !== true) continue;
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environment.environmentId)),
        AuthOrchestrationReadScope,
      )
    ) {
      continue;
    }
    ids.push(environment.environmentId);
  }
  return ids;
}).pipe(Atom.withLabel("mobile:synced-draft-environments"));

const pushableSyncedDraftEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const environments = get(workspaceConnections.environmentsAtom);
  const configs = get(environmentServerConfigsAtom);
  const ids: EnvironmentId[] = [];
  for (const environment of environments) {
    if (environment.connectionState !== "connected") continue;
    const config = configs.get(environment.environmentId);
    if (config?.environment.capabilities.syncedDrafts !== true) continue;
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environment.environmentId)),
        AuthOrchestrationOperateScope,
      )
    ) {
      continue;
    }
    ids.push(environment.environmentId);
  }
  return ids;
}).pipe(Atom.withLabel("mobile:synced-draft-pushable-environments"));

function extractMobileSyncedAttachments(
  environmentId: EnvironmentId,
  draft: ComposerDraft,
): ReadonlyArray<SyncedComposerDraftAttachment> {
  const result: SyncedComposerDraftAttachment[] = [];
  for (const attachment of draft.attachments) {
    if (
      attachment.uploadedAttachmentId === undefined ||
      attachment.uploadEnvironmentId !== environmentId
    ) {
      continue;
    }
    if (attachment.type === "image") {
      result.push({
        id: attachment.id,
        type: "image",
        uploadedAttachmentId: attachment.uploadedAttachmentId,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      });
    } else {
      result.push({
        id: attachment.id,
        type: "file",
        uploadedAttachmentId: attachment.uploadedAttachmentId,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        ...(attachment.source ? { source: attachment.source } : {}),
      });
    }
  }
  return result;
}

function attachmentsFingerprint(attachments: ReadonlyArray<SyncedComposerDraftAttachment>): string {
  return syncedDraftFingerprint("", attachments);
}

function inspectMobilePushAvailability(
  environmentId: EnvironmentId,
): "ok" | "offline" | "auth_denied" {
  const environment = appAtomRegistry
    .get(workspaceConnections.environmentsAtom)
    .find((candidate) => candidate.environmentId === environmentId);
  if (environment?.connectionState !== "connected") return "offline";
  const config = appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId);
  if (config?.environment.capabilities.syncedDrafts !== true) return "offline";
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    return "auth_denied";
  }
  return "ok";
}

function canPushSyncedDraft(environmentId: EnvironmentId): boolean {
  return inspectMobilePushAvailability(environmentId) === "ok";
}

async function hydrateMobileRemoteAttachments(
  environmentId: EnvironmentId,
  existingDraft: ComposerDraft | undefined,
  remoteAttachments: ReadonlyArray<SyncedComposerDraftAttachment>,
  resolveImageUrl: (environmentId: EnvironmentId, attachmentId: string) => Promise<string | null>,
): Promise<{
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  readonly missingPreviewCount: number;
}> {
  const hydrated: DraftComposerAttachment[] = [];
  let missingPreviewCount = 0;
  for (const attachment of remoteAttachments) {
    const existing = existingDraft?.attachments.find((candidate) => candidate.id === attachment.id);
    if (
      existing &&
      existing.type === attachment.type &&
      existing.uploadEnvironmentId === environmentId &&
      existing.uploadedAttachmentId === attachment.uploadedAttachmentId &&
      (existing.type !== "image" || existing.previewUri.length > 0)
    ) {
      hydrated.push(existing);
      continue;
    }

    if (attachment.type === "image") {
      const previewUri =
        (await resolveImageUrl(environmentId, attachment.uploadedAttachmentId).catch(() => null)) ??
        "";
      if (previewUri.length === 0) {
        missingPreviewCount += 1;
      }
      hydrated.push({
        id: attachment.id,
        type: "image",
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        previewUri,
        uploadedAttachmentId: attachment.uploadedAttachmentId,
        uploadEnvironmentId: environmentId,
      });
    } else {
      hydrated.push({
        id: attachment.id,
        type: "file",
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        ...(attachment.source ? { source: attachment.source } : {}),
        uploadedAttachmentId: attachment.uploadedAttachmentId,
        uploadEnvironmentId: environmentId,
      });
    }
  }
  return { attachments: hydrated, missingPreviewCount };
}

function hasNewReadyAttachmentUpload(
  environmentId: EnvironmentId,
  previous: ComposerDraft | undefined,
  next: ComposerDraft | undefined,
): boolean {
  if (!next || next.attachments.length === 0) return false;
  const prevReadyIds = new Set<string>();
  if (previous) {
    for (const attachment of previous.attachments) {
      if (
        attachment.uploadedAttachmentId !== undefined &&
        attachment.uploadEnvironmentId === environmentId
      ) {
        prevReadyIds.add(`${attachment.id}:${attachment.uploadedAttachmentId}`);
      }
    }
  }
  for (const attachment of next.attachments) {
    if (
      attachment.uploadedAttachmentId !== undefined &&
      attachment.uploadEnvironmentId === environmentId &&
      !prevReadyIds.has(`${attachment.id}:${attachment.uploadedAttachmentId}`)
    ) {
      return true;
    }
  }
  return false;
}

export interface MobileSyncedDraftBridgeOptions {
  readonly selfClientId?: string;
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
  /** Coalesces rapid typing/IME updates off the synchronous keystroke hot path. */
  readonly scanCoalesceMs?: number;
  readonly scanMaxWaitMs?: number;
  readonly retryDelaysMs?: ReadonlyArray<number>;
  readonly jitterRatio?: number;
  readonly onDiagnostic?: (
    name: SyncedDraftDiagnosticName,
    payload: SyncedDraftDiagnosticPayload,
  ) => void;
  readonly resolveImageUrl?: (
    environmentId: EnvironmentId,
    attachmentId: string,
  ) => Promise<string | null>;
  readonly onFlush?: (
    payload: SyncedDraftPayload,
    sourceClientId: string,
  ) => SyncedDraftFlushOutcome | boolean | void | Promise<SyncedDraftFlushOutcome | boolean | void>;
  readonly canPush?: (environmentId: EnvironmentId) => boolean;
}

const DEFAULT_MOBILE_SCAN_COALESCE_MS = 250;
const DEFAULT_MOBILE_SCAN_MAX_WAIT_MS = 1_000;
const LOCAL_EDIT_QUIET_WINDOW_MS = 3_000;
const PREVIEW_RETRY_DELAYS_MS: ReadonlyArray<number> = [2_000, 5_000, 12_000];

let activeFlushAll: (() => void) | null = null;

export function flushMobileSyncedComposerDrafts(): void {
  activeFlushAll?.();
}

export function createMobileSyncedDraftBridge(options: MobileSyncedDraftBridgeOptions = {}) {
  ensureComposerDraftsLoaded();
  const selfClientId = options.selfClientId ?? createSyncedDraftClientId();
  const canPush = options.canPush ?? canPushSyncedDraft;
  const scanCoalesceMs = options.scanCoalesceMs ?? DEFAULT_MOBILE_SCAN_COALESCE_MS;
  const scanMaxWaitMs = options.scanMaxWaitMs ?? DEFAULT_MOBILE_SCAN_MAX_WAIT_MS;
  const reportDiagnostic = options.onDiagnostic ?? emitSyncedDraftDiagnostic;
  const resolveImageUrl =
    options.resolveImageUrl ??
    ((environmentId: EnvironmentId, attachmentId: string) =>
      refreshAssetUrl(environmentId, { _tag: "attachment", attachmentId }));

  const previousAttachmentFpByKey = new Map<string, string>();
  const trackedNonEmptyKeys = new Set<string>();
  const applyGenerationByKey = new Map<string, number>();
  const lastLocalEditMsByKey = new Map<string, number>();
  const lastObservedDraftByKey = new Map<string, ComposerDraft | undefined>();
  const lastScannedDraftByKey = new Map<string, ComposerDraft | undefined>();
  const pendingDirtyKeys = new Set<string>();
  const deferredRemoteByKey = new Map<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly draft: SyncedComposerDraft;
      readonly sourceClientId: string | null;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const previewRetryByKey = new Map<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly draft: SyncedComposerDraft;
      readonly sourceClientId: string | null;
      readonly generation: number;
      attempt: number;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();

  let pendingScanTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingScanMaxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const bumpApplyGeneration = (key: string): number => {
    const next = (applyGenerationByKey.get(key) ?? 0) + 1;
    applyGenerationByKey.set(key, next);
    return next;
  };

  const cancelDeferredRemote = (key: string) => {
    const deferred = deferredRemoteByKey.get(key);
    if (deferred) {
      clearTimeout(deferred.timer);
      deferredRemoteByKey.delete(key);
    }
  };

  const cancelPreviewRetry = (key: string) => {
    const retry = previewRetryByKey.get(key);
    if (retry) {
      if (retry.timer !== null) {
        clearTimeout(retry.timer);
      }
      previewRetryByKey.delete(key);
    }
  };

  const clearEnvTimers = (environmentId: EnvironmentId) => {
    for (const [key, deferred] of Array.from(deferredRemoteByKey.entries())) {
      if (deferred.environmentId === environmentId) {
        clearTimeout(deferred.timer);
        deferredRemoteByKey.delete(key);
      }
    }
    for (const [key, retry] of Array.from(previewRetryByKey.entries())) {
      if (retry.environmentId === environmentId) {
        if (retry.timer !== null) clearTimeout(retry.timer);
        previewRetryByKey.delete(key);
      }
    }
    for (const key of Array.from(applyGenerationByKey.keys())) {
      const ref = parseScopedThreadKey(key);
      if (ref?.environmentId === environmentId) {
        bumpApplyGeneration(key);
      }
    }
  };

  const defaultFlush = async (
    payload: SyncedDraftPayload,
    sourceClientId: string,
  ): Promise<SyncedDraftFlushOutcome> => {
    const availability =
      options.canPush !== undefined
        ? options.canPush(payload.environmentId)
          ? "ok"
          : "offline"
        : inspectMobilePushAvailability(payload.environmentId);
    if (availability !== "ok") return availability;

    if (isSyncedDraftEmpty(payload.text, payload.attachments)) {
      const result = await runAtomCommand(
        appAtomRegistry,
        syncedDraftEnvironment.clear,
        {
          environmentId: payload.environmentId,
          input: { threadId: payload.threadId, sourceClientId },
        },
        { reportFailure: false, reportDefect: false },
      );
      if (AsyncResult.isSuccess(result)) return "ok";
      return AsyncResult.isFailure(result)
        ? classifySyncedDraftRpcFailure(result.cause)
        : "transient_failure";
    }
    const result = await runAtomCommand(
      appAtomRegistry,
      syncedDraftEnvironment.upsert,
      {
        environmentId: payload.environmentId,
        input: {
          threadId: payload.threadId,
          text: payload.text,
          attachments: payload.attachments,
          sourceClientId,
        },
      },
      { reportFailure: false, reportDefect: false },
    );
    if (AsyncResult.isSuccess(result)) {
      return result.value.draft === null ? "dispatch_guarded" : "ok";
    }
    return AsyncResult.isFailure(result)
      ? classifySyncedDraftRpcFailure(result.cause)
      : "transient_failure";
  };

  const effectiveDebounceMs =
    options.debounceMs !== undefined
      ? Math.max(0, options.debounceMs - scanCoalesceMs)
      : Math.max(0, 2_000 - scanCoalesceMs);

  const markLocalDraftSettled = (payload: SyncedDraftPayload) => {
    const key = scopedThreadKey(scopeThreadRef(payload.environmentId, payload.threadId));
    const current = appAtomRegistry.get(composerDraftsAtom)[key];
    if (!current || current.syncPending !== true) return;
    const currentAttachments = extractMobileSyncedAttachments(payload.environmentId, current);
    if (
      syncedDraftFingerprint(current.text, currentAttachments) !==
      syncedDraftFingerprint(payload.text, payload.attachments)
    ) {
      return;
    }
    scheduler.withRemoteSuppression(key, () => {
      clearComposerDraftSyncPending(key);
      const updated = appAtomRegistry.get(composerDraftsAtom)[key];
      lastObservedDraftByKey.set(key, updated);
      lastScannedDraftByKey.set(key, updated);
    });
  };

  const scheduler: SyncedDraftScheduler = createSyncedDraftScheduler({
    selfClientId,
    debounceMs: effectiveDebounceMs,
    maxWaitMs: options.maxWaitMs ?? 15_000,
    ...(options.retryDelaysMs !== undefined ? { retryDelaysMs: options.retryDelaysMs } : {}),
    ...(options.jitterRatio !== undefined ? { jitterRatio: options.jitterRatio } : {}),
    onDiagnostic: reportDiagnostic,
    onFlush: (payload, sourceClientId) => {
      if (!canPush(payload.environmentId)) {
        return options.canPush !== undefined
          ? "offline"
          : inspectMobilePushAvailability(payload.environmentId);
      }
      const outcomeOrPromise = (options.onFlush ?? defaultFlush)(payload, sourceClientId);
      const handleSettled = (
        outcome: SyncedDraftFlushOutcome | boolean | void,
      ): SyncedDraftFlushOutcome | boolean | void => {
        if (outcome === undefined || outcome === true || outcome === "ok") {
          markLocalDraftSettled(payload);
        }
        return outcome;
      };
      if (
        typeof outcomeOrPromise === "object" &&
        outcomeOrPromise !== null &&
        "then" in outcomeOrPromise
      ) {
        return Promise.resolve(outcomeOrPromise).then(handleSettled);
      }
      return handleSettled(outcomeOrPromise);
    },
  });

  const seedPersistedDraft = (key: string, draft: ComposerDraft | undefined) => {
    lastObservedDraftByKey.set(key, draft);
    lastScannedDraftByKey.set(key, draft);
    if (!draft) return;
    const threadRef = parseScopedThreadKey(key);
    if (!threadRef) return;
    const syncedAttachments = extractMobileSyncedAttachments(threadRef.environmentId, draft);
    previousAttachmentFpByKey.set(key, attachmentsFingerprint(syncedAttachments));
    if (isSyncedDraftEmpty(draft.text, syncedAttachments)) return;
    trackedNonEmptyKeys.add(key);
    if (draft.syncPending === true) {
      // Preserve unsynced offline edits across app restarts so an empty snapshot cannot wipe them.
      scheduler.recordOfflineDraft(key, {
        environmentId: threadRef.environmentId,
        threadId: threadRef.threadId,
        text: draft.text,
        attachments: syncedAttachments,
      });
    }
  };

  const initialDrafts = appAtomRegistry.get(composerDraftsAtom);
  for (const key in initialDrafts) {
    seedPersistedDraft(key, initialDrafts[key]);
  }

  const scanOutbound = (filterEnvironmentId?: EnvironmentId) => {
    const drafts = appAtomRegistry.get(composerDraftsAtom);
    const candidateKeys = new Set<string>(pendingDirtyKeys);
    for (const key in drafts) {
      if (lastScannedDraftByKey.get(key) !== drafts[key]) {
        candidateKeys.add(key);
      }
    }
    for (const key of trackedNonEmptyKeys) {
      if (drafts[key] === undefined) {
        candidateKeys.add(key);
      }
    }

    for (const key of candidateKeys) {
      if (isNewTaskDraftKey(key) || isQueuedEditDraftKey(key) || key.startsWith("pending-task:")) {
        pendingDirtyKeys.delete(key);
        lastScannedDraftByKey.set(key, drafts[key]);
        continue;
      }
      const threadRef = parseScopedThreadKey(key);
      if (!threadRef) {
        pendingDirtyKeys.delete(key);
        trackedNonEmptyKeys.delete(key);
        continue;
      }
      if (filterEnvironmentId !== undefined && threadRef.environmentId !== filterEnvironmentId) {
        continue;
      }
      if (scheduler.isSuppressed(key)) continue;

      const draft = drafts[key];
      pendingDirtyKeys.delete(key);
      lastScannedDraftByKey.set(key, draft);

      if (!draft) {
        const wasTrackedNonEmpty = trackedNonEmptyKeys.has(key);
        trackedNonEmptyKeys.delete(key);
        previousAttachmentFpByKey.set(key, attachmentsFingerprint([]));
        if (!wasTrackedNonEmpty && !scheduler.isDirty(key)) {
          continue;
        }
        const emptyPayload: SyncedDraftPayload = {
          environmentId: threadRef.environmentId,
          threadId: threadRef.threadId,
          text: "",
          attachments: [],
        };
        if (!canPush(threadRef.environmentId)) {
          scheduler.recordOfflineClear(key, emptyPayload);
          continue;
        }
        scheduler.schedule(key, emptyPayload, { immediate: true, isExplicitClear: true });
        continue;
      }

      const attachments = extractMobileSyncedAttachments(threadRef.environmentId, draft);
      const hasLocalAttachments = draft.attachments.length > 0;
      const nextAttachmentFp = attachmentsFingerprint(attachments);
      const prevAttachmentFp = previousAttachmentFpByKey.get(key);
      const attachmentsChanged =
        prevAttachmentFp === undefined
          ? attachments.length > 0
          : prevAttachmentFp !== nextAttachmentFp;
      previousAttachmentFpByKey.set(key, nextAttachmentFp);

      const empty = isSyncedDraftEmpty(draft.text, attachments);
      const wasTrackedNonEmpty = trackedNonEmptyKeys.has(key);

      // Attachments are still uploading (no ready upload id yet): do not mistake this for a user clear.
      if (empty && hasLocalAttachments) {
        continue;
      }

      if (!empty) {
        trackedNonEmptyKeys.add(key);
      } else {
        trackedNonEmptyKeys.delete(key);
      }

      const payload: SyncedDraftPayload = {
        environmentId: threadRef.environmentId,
        threadId: threadRef.threadId,
        text: draft.text,
        attachments,
      };

      if (!canPush(threadRef.environmentId)) {
        if (!empty) {
          scheduler.recordOfflineDraft(key, payload);
        } else if (wasTrackedNonEmpty) {
          scheduler.recordOfflineClear(key, {
            environmentId: threadRef.environmentId,
            threadId: threadRef.threadId,
            text: "",
            attachments: [],
          });
        }
        continue;
      }

      const isExplicitClear = empty && wasTrackedNonEmpty;
      scheduler.schedule(key, payload, {
        immediate: attachmentsChanged || isExplicitClear,
        isExplicitClear,
      });
    }
  };

  const clearPendingScanTimers = () => {
    if (pendingScanTimer !== null) {
      clearTimeout(pendingScanTimer);
      pendingScanTimer = null;
    }
    if (pendingScanMaxWaitTimer !== null) {
      clearTimeout(pendingScanMaxWaitTimer);
      pendingScanMaxWaitTimer = null;
    }
  };

  const flushPendingScan = () => {
    const hadTimer = pendingScanTimer !== null || pendingScanMaxWaitTimer !== null;
    clearPendingScanTimers();
    if (hadTimer || pendingDirtyKeys.size > 0) {
      scanOutbound();
    }
  };

  const scheduleOutboundScan = (immediate = false) => {
    if (immediate || scanCoalesceMs <= 0) {
      clearPendingScanTimers();
      scanOutbound();
      return;
    }
    if (pendingScanTimer !== null) {
      clearTimeout(pendingScanTimer);
    }
    pendingScanTimer = setTimeout(() => {
      clearPendingScanTimers();
      scanOutbound();
    }, scanCoalesceMs);
    if (pendingScanMaxWaitTimer === null && scanMaxWaitMs > scanCoalesceMs) {
      pendingScanMaxWaitTimer = setTimeout(() => {
        clearPendingScanTimers();
        scanOutbound();
      }, scanMaxWaitMs);
    }
  };

  const schedulePreviewRetry = (
    key: string,
    environmentId: EnvironmentId,
    draft: SyncedComposerDraft,
    sourceClientId: string | null,
    generation: number,
  ) => {
    const existing = previewRetryByKey.get(key);
    const attempt = existing && existing.generation === generation ? existing.attempt : 0;
    if (existing?.timer !== null && existing?.timer !== undefined) {
      clearTimeout(existing.timer);
    }
    const delayMs = PREVIEW_RETRY_DELAYS_MS[attempt];
    if (delayMs === undefined) {
      previewRetryByKey.set(key, {
        environmentId,
        draft,
        sourceClientId,
        generation,
        attempt,
        timer: null,
      });
      return;
    }
    const entry = {
      environmentId,
      draft,
      sourceClientId,
      generation,
      attempt: attempt + 1,
      timer: null as ReturnType<typeof setTimeout> | null,
    };
    entry.timer = setTimeout(() => {
      if (
        disposed ||
        previewRetryByKey.get(key) !== entry ||
        applyGenerationByKey.get(key) !== entry.generation
      ) {
        return;
      }
      entry.timer = null;
      void applyRemoteUpsert(
        entry.environmentId,
        entry.draft,
        entry.sourceClientId,
        entry.generation,
      );
    }, delayMs);
    previewRetryByKey.set(key, entry);
  };

  const retryMissingPreviews = (filterEnvironmentId?: EnvironmentId) => {
    for (const [key, entry] of Array.from(previewRetryByKey.entries())) {
      if (filterEnvironmentId !== undefined && entry.environmentId !== filterEnvironmentId) {
        continue;
      }
      if (applyGenerationByKey.get(key) !== entry.generation) {
        cancelPreviewRetry(key);
        continue;
      }
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      entry.attempt = 0;
      void applyRemoteUpsert(
        entry.environmentId,
        entry.draft,
        entry.sourceClientId,
        entry.generation,
      );
    }
  };

  const applyRemoteUpsert = async (
    environmentId: EnvironmentId,
    draft: SyncedComposerDraft,
    sourceClientId: string | null,
    expectedGeneration?: number,
  ) => {
    const key = scopedThreadKey(scopeThreadRef(environmentId, draft.threadId));
    if (expectedGeneration !== undefined && applyGenerationByKey.get(key) !== expectedGeneration) {
      return;
    }
    if (!scheduler.shouldApplyRemote(key, sourceClientId, draft.updatedAt)) {
      reportDiagnostic("draft.sync.remote.skipped", {
        environmentId,
        threadIdRedacted: redactSyncedDraftThreadId(draft.threadId),
        sourceClientId,
        eventType: "upserted",
        revision: draft.revision,
        attachmentCount: draft.attachments.length,
        reason: "scheduler_rejected",
      });
      return;
    }

    const lastLocalEditMs = lastLocalEditMsByKey.get(key);
    const remoteMs = Date.parse(draft.updatedAt);
    // Reject remote updates older than the latest local edit even after the local edit has already acked,
    // preventing a deferred pre-edit event from rolling back the editor 3s later.
    if (lastLocalEditMs !== undefined && !Number.isNaN(remoteMs) && remoteMs <= lastLocalEditMs) {
      cancelDeferredRemote(key);
      return;
    }

    const currentDraft = appAtomRegistry.get(composerDraftsAtom)[key];
    const currentSyncedAttachments = currentDraft
      ? extractMobileSyncedAttachments(environmentId, currentDraft)
      : [];
    const currentFp = syncedDraftFingerprint(currentDraft?.text ?? "", currentSyncedAttachments);
    const remoteFp = syncedDraftFingerprint(draft.text, draft.attachments);
    const hasMissingPreview =
      currentDraft?.attachments.some(
        (attachment) =>
          attachment.type === "image" &&
          attachment.uploadEnvironmentId === environmentId &&
          attachment.uploadedAttachmentId !== undefined &&
          attachment.previewUri.length === 0,
      ) ?? false;

    if (currentFp === remoteFp && !hasMissingPreview) {
      if (expectedGeneration === undefined) {
        bumpApplyGeneration(key);
      }
      cancelDeferredRemote(key);
      cancelPreviewRetry(key);
      scheduler.markRemoteApplied(key, draft);
      previousAttachmentFpByKey.set(key, attachmentsFingerprint(draft.attachments));
      if (isSyncedDraftEmpty(draft.text, draft.attachments)) {
        trackedNonEmptyKeys.delete(key);
      } else {
        trackedNonEmptyKeys.add(key);
      }
      return;
    }

    // Never interrupt active typing/IME/dictation with a remote reset; defer until the draft settles.
    if (lastLocalEditMs !== undefined) {
      const elapsed = Date.now() - lastLocalEditMs;
      if (elapsed < LOCAL_EDIT_QUIET_WINDOW_MS) {
        cancelDeferredRemote(key);
        const timer = setTimeout(() => {
          const entry = deferredRemoteByKey.get(key);
          if (entry && entry.timer === timer) {
            deferredRemoteByKey.delete(key);
            void applyRemoteUpsert(entry.environmentId, entry.draft, entry.sourceClientId);
          }
        }, LOCAL_EDIT_QUIET_WINDOW_MS - elapsed);
        deferredRemoteByKey.set(key, { environmentId, draft, sourceClientId, timer });
        return;
      }
    }
    cancelDeferredRemote(key);
    if (expectedGeneration === undefined) {
      cancelPreviewRetry(key);
    }

    const generation = expectedGeneration ?? bumpApplyGeneration(key);

    const hydrated = await hydrateMobileRemoteAttachments(
      environmentId,
      currentDraft,
      draft.attachments,
      resolveImageUrl,
    );

    if (disposed) return;

    // Abort if local keystrokes arrived during async attachment hydration so we never clobber active input.
    const postAwaitDraft = appAtomRegistry.get(composerDraftsAtom)[key];
    const postAwaitAttachments = postAwaitDraft
      ? extractMobileSyncedAttachments(environmentId, postAwaitDraft)
      : [];
    const postAwaitFp = syncedDraftFingerprint(postAwaitDraft?.text ?? "", postAwaitAttachments);
    if (
      postAwaitFp !== currentFp ||
      lastLocalEditMsByKey.get(key) !== lastLocalEditMs ||
      applyGenerationByKey.get(key) !== generation ||
      !scheduler.shouldApplyRemote(key, sourceClientId, draft.updatedAt)
    ) {
      return;
    }

    // Preserve any locally-uploading attachments not yet known to the server so remote text updates never drop them.
    const hydratedIds = new Set(hydrated.attachments.map((attachment) => attachment.id));
    const localUploadingAttachments =
      postAwaitDraft?.attachments.filter(
        (attachment) =>
          attachment.uploadedAttachmentId === undefined && !hydratedIds.has(attachment.id),
      ) ?? [];
    const mergedAttachments =
      localUploadingAttachments.length > 0
        ? [...hydrated.attachments, ...localUploadingAttachments]
        : hydrated.attachments;

    scheduler.withRemoteSuppression(key, () => {
      applyRemoteSyncedComposerDraft(key, {
        text: draft.text,
        attachments: mergedAttachments,
      });
      const updatedDraft = appAtomRegistry.get(composerDraftsAtom)[key];
      // Update only this thread's scan baseline so concurrent local changes on other threads are never masked.
      lastObservedDraftByKey.set(key, updatedDraft);
      lastScannedDraftByKey.set(key, updatedDraft);
      pendingDirtyKeys.delete(key);
      scheduler.markRemoteApplied(key, draft);
      previousAttachmentFpByKey.set(key, attachmentsFingerprint(draft.attachments));
      if (isSyncedDraftEmpty(draft.text, draft.attachments)) {
        trackedNonEmptyKeys.delete(key);
      } else {
        trackedNonEmptyKeys.add(key);
      }
    });

    if (hydrated.missingPreviewCount > 0) {
      reportDiagnostic("draft.sync.hydration.failed", {
        environmentId,
        threadIdRedacted: redactSyncedDraftThreadId(draft.threadId),
        sourceClientId,
        revision: draft.revision,
        attachmentCount: hydrated.missingPreviewCount,
        stage: "mobile_preview_url",
      });
      schedulePreviewRetry(key, environmentId, draft, sourceClientId, generation);
    } else if (previewRetryByKey.has(key)) {
      cancelPreviewRetry(key);
      reportDiagnostic("draft.sync.hydration.recovered", {
        environmentId,
        threadIdRedacted: redactSyncedDraftThreadId(draft.threadId),
        revision: draft.revision,
        attachmentCount: draft.attachments.length,
      });
    }
  };

  const applyRemoteClear = (
    environmentId: EnvironmentId,
    threadId: SyncedComposerDraft["threadId"],
    sourceClientId: string | null,
  ) => {
    const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
    if (!scheduler.shouldApplyRemoteClear(key, sourceClientId)) {
      return;
    }
    // Reconnect snapshots (sourceClientId === null) must not clear a draft actively being typed.
    if (sourceClientId === null) {
      const lastLocalEditMs = lastLocalEditMsByKey.get(key);
      if (
        lastLocalEditMs !== undefined &&
        Date.now() - lastLocalEditMs < LOCAL_EDIT_QUIET_WINDOW_MS
      ) {
        return;
      }
    }
    cancelDeferredRemote(key);
    cancelPreviewRetry(key);
    bumpApplyGeneration(key);

    scheduler.withRemoteSuppression(key, () => {
      applyRemoteSyncedComposerDraft(key, null);
      const updatedDraft = appAtomRegistry.get(composerDraftsAtom)[key];
      lastObservedDraftByKey.set(key, updatedDraft);
      lastScannedDraftByKey.set(key, updatedDraft);
      pendingDirtyKeys.delete(key);
      scheduler.markRemoteApplied(key, null);
      previousAttachmentFpByKey.set(key, attachmentsFingerprint([]));
      trackedNonEmptyKeys.delete(key);
    });
  };

  const handleEvent = (environmentId: EnvironmentId, event: SyncedDraftEvent) => {
    switch (event.type) {
      case "snapshot": {
        reportDiagnostic("draft.sync.snapshot.received", {
          environmentId,
          eventType: "snapshot",
          draftCount: event.drafts.length,
        });
        flushPendingScan();
        const snapshotKeys = new Set(
          event.drafts.map((draft) =>
            scopedThreadKey(scopeThreadRef(environmentId, draft.threadId)),
          ),
        );
        // Cancel any in-flight hydration or retry for keys absent from the authoritative snapshot.
        for (const key of Array.from(applyGenerationByKey.keys())) {
          if (snapshotKeys.has(key)) continue;
          const ref = parseScopedThreadKey(key);
          if (ref?.environmentId === environmentId) {
            bumpApplyGeneration(key);
            cancelDeferredRemote(key);
            cancelPreviewRetry(key);
          }
        }
        for (const key of Array.from(trackedNonEmptyKeys)) {
          if (snapshotKeys.has(key) || scheduler.isDirty(key)) continue;
          const threadRef = parseScopedThreadKey(key);
          if (!threadRef || threadRef.environmentId !== environmentId) continue;
          applyRemoteClear(environmentId, threadRef.threadId, null);
        }
        // Synchronously allocate generations for every snapshot draft before async preview hydration.
        const snapshotApplies = event.drafts.map((draft) => {
          const key = scopedThreadKey(scopeThreadRef(environmentId, draft.threadId));
          cancelPreviewRetry(key);
          const expectedGeneration = bumpApplyGeneration(key);
          return applyRemoteUpsert(environmentId, draft, null, expectedGeneration).catch(
            () => undefined,
          );
        });
        void Promise.allSettled(snapshotApplies).then(() => {
          if (disposed) return;
          scheduler.flushEnvironment(environmentId);
          scanOutbound(environmentId);
        });
        return;
      }
      case "upserted": {
        void applyRemoteUpsert(environmentId, event.draft, event.draft.sourceClientId);
        return;
      }
      case "cleared": {
        applyRemoteClear(environmentId, event.threadId, event.sourceClientId);
        return;
      }
    }
  };

  const streamDisposers = new Map<EnvironmentId, () => void>();
  const lastSeqByEnv = new Map<EnvironmentId, number>();
  const subscriptionGenByEnv = new Map<EnvironmentId, number>();
  let nextSubscriptionGen = 0;

  const resubscribeEnvironment = (envId: EnvironmentId) => {
    const existingDispose = streamDisposers.get(envId);
    if (existingDispose) {
      existingDispose();
      streamDisposers.delete(envId);
    }
    lastSeqByEnv.delete(envId);
    const generation = ++nextSubscriptionGen;
    subscriptionGenByEnv.set(envId, generation);
    const streamAtom = syncedDraftEnvironment.subscribe({
      environmentId: envId,
      input: generation,
    });
    const unsubscribe = appAtomRegistry.subscribe(
      streamAtom,
      (result) => {
        if (disposed || subscriptionGenByEnv.get(envId) !== generation) return;
        if (!AsyncResult.isSuccess(result)) return;
        const { subscriptionId, overflowed, drainEvents } = result.value;
        if (subscriptionId !== generation) return;
        if (overflowed) {
          drainEvents();
          resubscribeEnvironment(envId);
          return;
        }
        for (const item of drainEvents()) {
          if ((lastSeqByEnv.get(envId) ?? 0) >= item.seq) continue;
          lastSeqByEnv.set(envId, item.seq);
          handleEvent(envId, item.event);
        }
      },
      { immediate: true },
    );
    streamDisposers.set(envId, unsubscribe);
  };

  const syncSubscriptions = (environmentIds: ReadonlyArray<EnvironmentId>) => {
    const activeSet = new Set(environmentIds);
    for (const [envId, dispose] of Array.from(streamDisposers.entries())) {
      if (!activeSet.has(envId)) {
        dispose();
        streamDisposers.delete(envId);
        lastSeqByEnv.delete(envId);
        subscriptionGenByEnv.delete(envId);
        clearEnvTimers(envId);
      }
    }
    for (const envId of environmentIds) {
      if (streamDisposers.has(envId)) continue;
      resubscribeEnvironment(envId);
    }
  };

  const knownPushableEnvs = new Set<EnvironmentId>();
  const syncPushableEnvironments = (environmentIds: ReadonlyArray<EnvironmentId>) => {
    const nextSet = new Set(environmentIds);
    for (const envId of Array.from(knownPushableEnvs)) {
      if (!nextSet.has(envId)) {
        knownPushableEnvs.delete(envId);
      }
    }
    for (const envId of environmentIds) {
      if (knownPushableEnvs.has(envId)) continue;
      knownPushableEnvs.add(envId);
      flushPendingScan();
      scheduler.flushEnvironment(envId);
      scanOutbound(envId);
      retryMissingPreviews(envId);
    }
  };

  const unsubscribeEnvs = appAtomRegistry.subscribe(
    subscribableSyncedDraftEnvironmentIdsAtom,
    syncSubscriptions,
    { immediate: true },
  );
  const unsubscribePushableEnvs = appAtomRegistry.subscribe(
    pushableSyncedDraftEnvironmentIdsAtom,
    syncPushableEnvironments,
    { immediate: true },
  );

  const unsubscribeDrafts = appAtomRegistry.subscribe(composerDraftsAtom, (drafts) => {
    // Stamp locally edited keys synchronously before the 250ms coalesce window so a concurrent
    // remote upsert or reconnect snapshot cannot reset the native editor mid-composition.
    const hydratingPersisted = isHydratingPersistedComposerDrafts();
    const now = Date.now();
    let anyLocalChange = false;
    let needsImmediateScan = false;

    for (const key in drafts) {
      const nextDraft = drafts[key];
      const prevDraft = lastObservedDraftByKey.get(key);
      if (nextDraft === prevDraft) continue;
      lastObservedDraftByKey.set(key, nextDraft);
      if (scheduler.isSuppressed(key)) continue;

      if (hydratingPersisted) {
        // Cold-start disk load preserves unsynced offline drafts (syncPending) without stamping local edit quiet window.
        seedPersistedDraft(key, nextDraft);
        continue;
      }

      anyLocalChange = true;
      pendingDirtyKeys.add(key);
      lastLocalEditMsByKey.set(key, now);
      cancelDeferredRemote(key);
      cancelPreviewRetry(key);
      bumpApplyGeneration(key);

      const threadRef = parseScopedThreadKey(key);
      if (threadRef && hasNewReadyAttachmentUpload(threadRef.environmentId, prevDraft, nextDraft)) {
        needsImmediateScan = true;
      }
    }

    for (const [key, prevDraft] of Array.from(lastObservedDraftByKey.entries())) {
      if (prevDraft === undefined || drafts[key] !== undefined) continue;
      lastObservedDraftByKey.delete(key);
      if (scheduler.isSuppressed(key)) continue;

      anyLocalChange = true;
      pendingDirtyKeys.add(key);
      lastLocalEditMsByKey.delete(key);
      cancelDeferredRemote(key);
      cancelPreviewRetry(key);
      bumpApplyGeneration(key);
      needsImmediateScan = true;
    }

    if (anyLocalChange) {
      scheduleOutboundScan(needsImmediateScan);
    }
  });

  const flushAll = () => {
    flushPendingScan();
    scheduler.flushAll();
  };

  const appStateSubscription =
    typeof AppState?.addEventListener === "function"
      ? AppState.addEventListener("change", (nextState: AppStateStatus) => {
          if (nextState !== "active") {
            flushAll();
          } else {
            flushPendingScan();
            retryMissingPreviews();
            scheduler.flushAll();
          }
        })
      : null;

  activeFlushAll = flushAll;

  return {
    selfClientId,
    handleEvent,
    scanOutbound,
    flushAll,
    dispose: () => {
      disposed = true;
      if (activeFlushAll === flushAll) {
        activeFlushAll = null;
      }
      flushAll();
      clearPendingScanTimers();
      for (const deferred of deferredRemoteByKey.values()) {
        clearTimeout(deferred.timer);
      }
      deferredRemoteByKey.clear();
      for (const retry of previewRetryByKey.values()) {
        if (retry.timer !== null) clearTimeout(retry.timer);
      }
      previewRetryByKey.clear();
      scheduler.dispose();
      unsubscribeEnvs();
      unsubscribePushableEnvs();
      unsubscribeDrafts();
      appStateSubscription?.remove();
      for (const dispose of streamDisposers.values()) dispose();
      streamDisposers.clear();
      subscriptionGenByEnv.clear();
      lastSeqByEnv.clear();
      knownPushableEnvs.clear();
    },
  };
}

export function installMobileSyncedDrafts(): () => void {
  return createMobileSyncedDraftBridge().dispose;
}
