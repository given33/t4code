import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
import { assetUrlStateFromResult } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  classifySyncedDraftRpcFailure,
  createSyncedDraftClientId,
  createSyncedDraftEnvironmentAtoms,
  createSyncedDraftScheduler,
  emitSyncedDraftDiagnostic,
  isSyncedDraftEmpty,
  redactSyncedDraftThreadId,
  SYNCED_DRAFT_RETRY_DELAYS_MS,
  syncedDraftFingerprint,
  type SyncedDraftDiagnosticName,
  type SyncedDraftDiagnosticPayload,
  type SyncedDraftFlushOutcome,
  type SyncedDraftPayload,
  type SyncedDraftScheduler,
} from "@t3tools/client-runtime/t4/synced-drafts";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import {
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadDraftState,
} from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import {
  forgetAttachmentUploadLocal,
  readAttachmentUpload,
  seedReadyAttachmentUpload,
  useAttachmentUploadStore,
} from "../lib/attachmentUploadQueue";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "./assets";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";
import {
  environmentSession,
  readEnvironmentScope,
  readPreparedConnection,
  sessionHasScope,
} from "./session";

export const syncedDraftEnvironment = createSyncedDraftEnvironmentAtoms(connectionAtomRuntime);

const DEFAULT_HYDRATION_TIMEOUT_MS = 15_000;
const SNAPSHOT_HYDRATION_CONCURRENCY = 4;

const subscribableSyncedDraftEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const configs = get(environmentServerConfigsAtom);
  const ids: EnvironmentId[] = [];
  for (const [environmentId, config] of configs) {
    if (config?.environment.capabilities.syncedDrafts !== true) continue;
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    if (connection?.phase !== "connected") continue;
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationReadScope,
      )
    ) {
      continue;
    }
    ids.push(environmentId);
  }
  return ids;
}).pipe(Atom.withLabel("web:synced-draft-environments"));

const pushableSyncedDraftEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> => {
  const configs = get(environmentServerConfigsAtom);
  const ids: EnvironmentId[] = [];
  for (const [environmentId, config] of configs) {
    if (config?.environment.capabilities.syncedDrafts !== true) continue;
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    if (connection?.phase !== "connected") continue;
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationOperateScope,
      )
    ) {
      continue;
    }
    ids.push(environmentId);
  }
  return ids;
}).pipe(Atom.withLabel("web:synced-draft-pushable-environments"));

function extractWebSyncedAttachments(
  environmentId: EnvironmentId,
  draft: ComposerThreadDraftState,
): ReadonlyArray<SyncedComposerDraftAttachment> {
  const uploadsByImageId = useAttachmentUploadStore.getState().uploadsByImageId;
  const result: SyncedComposerDraftAttachment[] = [];
  for (const image of draft.images) {
    const upload = uploadsByImageId[image.id];
    // Preserve prior ready attachment id when transient pre-send verification marks upload as failed.
    const readyUpload =
      upload?.status === "ready" && upload.environmentId === environmentId
        ? upload
        : upload?.status === "failed" &&
            upload.previous?.status === "ready" &&
            upload.previous.environmentId === environmentId
          ? upload.previous
          : undefined;
    if (readyUpload) {
      result.push({
        id: image.id,
        type: "image",
        uploadedAttachmentId: readyUpload.attachmentId,
        name: image.name,
        mimeType: image.mimeType,
        sizeBytes: image.sizeBytes,
      });
    }
  }
  for (const file of draft.files) {
    const upload = uploadsByImageId[file.id];
    const readyUpload =
      upload?.status === "ready" && upload.environmentId === environmentId
        ? upload
        : upload?.status === "failed" &&
            upload.previous?.status === "ready" &&
            upload.previous.environmentId === environmentId
          ? upload.previous
          : undefined;
    const uploadedAttachmentId =
      readyUpload?.attachmentId ??
      (file.uploadEnvironmentId === environmentId ? file.uploadedAttachmentId : undefined);
    if (uploadedAttachmentId !== undefined) {
      result.push({
        id: file.id,
        type: "file",
        uploadedAttachmentId,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        ...(file.source ? { source: file.source } : {}),
      });
    }
  }
  return result;
}

function localContentSignature(draft: ComposerThreadDraftState | undefined): string {
  if (!draft) return "";
  return JSON.stringify([
    draft.prompt,
    draft.images.map((image) => image.id),
    draft.files.map((file) => file.id),
  ]);
}

function attachmentsFingerprint(attachments: ReadonlyArray<SyncedComposerDraftAttachment>): string {
  return syncedDraftFingerprint("", attachments);
}

function inspectWebPushAvailability(
  environmentId: EnvironmentId,
): "ok" | "offline" | "auth_denied" {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  if (config?.environment.capabilities.syncedDrafts !== true) return "offline";
  const connection = AsyncResult.getOrElse(
    appAtomRegistry.get(environmentCatalog.stateAtom(environmentId)),
    () => null,
  );
  if (connection?.phase !== "connected") return "offline";
  if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
    return "auth_denied";
  }
  return "ok";
}

function canPushSyncedDraft(environmentId: EnvironmentId): boolean {
  return inspectWebPushAvailability(environmentId) === "ok";
}

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

async function resolveAttachmentAssetUrl(
  environmentId: EnvironmentId,
  attachmentId: string,
): Promise<string | null> {
  if (!readPreparedConnection(environmentId)) return null;
  const result = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({
      environmentId,
      input: { resource: { _tag: "attachment", attachmentId } },
    }),
    { refresh: true, reportFailure: false, reportDefect: false },
  );
  // Re-read the active prepared connection after the query so Tailnet <-> Relay switches use the latest endpoint.
  const latestConnection = readPreparedConnection(environmentId);
  if (!latestConnection) return null;
  const state = assetUrlStateFromResult(result, latestConnection.httpBaseUrl);
  return state._tag === "Success" ? state.url : null;
}

interface ReadyUploadSeed {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
}

type WebHydrationFailureStage =
  | "resolve_url"
  | "fetch_http"
  | "fetch_network"
  | "blob"
  | "timeout"
  | "aborted";

type HydrateWebAttachmentsResult =
  | {
      readonly ok: true;
      readonly images: ReadonlyArray<ComposerImageAttachment>;
      readonly files: ReadonlyArray<ComposerFileAttachment>;
      readonly createdBlobUrls: ReadonlyArray<string>;
      readonly readyUploadsToSeed: ReadonlyArray<ReadyUploadSeed>;
    }
  | {
      readonly ok: false;
      readonly stage: WebHydrationFailureStage;
      readonly httpStatus?: number;
      readonly failedCount: number;
    };

function revokeBlobUrls(urls: ReadonlyArray<string>): void {
  for (const url of urls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore cleanup errors for synthetic or already-revoked object URLs.
    }
  }
}

async function hydrateWebRemoteAttachments(
  environmentId: EnvironmentId,
  existingDraft: ComposerThreadDraftState | undefined,
  remoteAttachments: ReadonlyArray<SyncedComposerDraftAttachment>,
  resolveUrl: (environmentId: EnvironmentId, attachmentId: string) => Promise<string | null>,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<HydrateWebAttachmentsResult> {
  const images: ComposerImageAttachment[] = [];
  const files: ComposerFileAttachment[] = [];
  const createdBlobUrls: string[] = [];
  const readyUploadsToSeed: ReadyUploadSeed[] = [];

  const attemptController = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => attemptController.abort();
  if (signal.aborted) {
    return { ok: false, stage: "aborted", failedCount: remoteAttachments.length };
  }
  signal.addEventListener("abort", onExternalAbort, { once: true });
  const timeoutTimer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          attemptController.abort();
        }, timeoutMs)
      : null;

  const fail = (
    stage: WebHydrationFailureStage,
    httpStatus?: number,
  ): HydrateWebAttachmentsResult => {
    revokeBlobUrls(createdBlobUrls);
    return {
      ok: false,
      stage,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      failedCount: 1,
    };
  };

  try {
    for (const attachment of remoteAttachments) {
      if (attemptController.signal.aborted) {
        return fail(timedOut ? "timeout" : "aborted");
      }

      if (attachment.type === "image") {
        const existing = existingDraft?.images.find((candidate) => candidate.id === attachment.id);
        const existingUpload = existing ? readAttachmentUpload(existing.id) : undefined;
        if (
          existing &&
          existingUpload?.status === "ready" &&
          existingUpload.environmentId === environmentId &&
          existingUpload.attachmentId === attachment.uploadedAttachmentId
        ) {
          images.push(existing);
          continue;
        }

        let assetUrl: string | null;
        try {
          assetUrl = await awaitWithAbort(
            resolveUrl(environmentId, attachment.uploadedAttachmentId),
            attemptController.signal,
          );
        } catch {
          return fail(
            timedOut ? "timeout" : attemptController.signal.aborted ? "aborted" : "resolve_url",
          );
        }
        if (attemptController.signal.aborted) {
          return fail(timedOut ? "timeout" : "aborted");
        }
        if (!assetUrl) {
          return fail("resolve_url");
        }

        let response: Response;
        try {
          response = await fetchImpl(assetUrl, { signal: attemptController.signal });
        } catch {
          return fail(
            timedOut ? "timeout" : attemptController.signal.aborted ? "aborted" : "fetch_network",
          );
        }
        if (attemptController.signal.aborted) {
          return fail(timedOut ? "timeout" : "aborted");
        }
        if (!response.ok) {
          return fail("fetch_http", response.status);
        }

        try {
          const blob = await response.blob();
          if (attemptController.signal.aborted) {
            return fail(timedOut ? "timeout" : "aborted");
          }
          const file = new File([blob], attachment.name, { type: attachment.mimeType });
          const previewUrl = URL.createObjectURL(file);
          createdBlobUrls.push(previewUrl);
          readyUploadsToSeed.push({
            id: attachment.id,
            environmentId,
            attachmentId: attachment.uploadedAttachmentId,
          });
          images.push({
            type: "image",
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
            previewUrl,
            file,
          });
        } catch {
          return fail(timedOut ? "timeout" : attemptController.signal.aborted ? "aborted" : "blob");
        }
        continue;
      }

      const existingFile = existingDraft?.files.find((candidate) => candidate.id === attachment.id);
      readyUploadsToSeed.push({
        id: attachment.id,
        environmentId,
        attachmentId: attachment.uploadedAttachmentId,
      });
      if (
        existingFile &&
        existingFile.uploadEnvironmentId === environmentId &&
        existingFile.uploadedAttachmentId === attachment.uploadedAttachmentId
      ) {
        files.push(existingFile);
        continue;
      }
      files.push({
        type: "file",
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        file: null,
        uploadedAttachmentId: attachment.uploadedAttachmentId,
        uploadEnvironmentId: environmentId,
        ...(attachment.source ? { source: attachment.source } : {}),
      });
    }

    return { ok: true, images, files, createdBlobUrls, readyUploadsToSeed };
  } finally {
    if (timeoutTimer !== null) {
      clearTimeout(timeoutTimer);
    }
    signal.removeEventListener("abort", onExternalAbort);
  }
}

async function runWithBoundedConcurrency<T>(
  items: ReadonlyArray<T>,
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);
  const runners: Array<Promise<void>> = [];
  for (let i = 0; i < workerCount; i += 1) {
    runners.push(
      (async () => {
        while (nextIndex < items.length) {
          const item = items[nextIndex]!;
          nextIndex += 1;
          try {
            await worker(item);
          } catch {
            // Isolate individual draft failures so the rest of the snapshot always settles.
          }
        }
      })(),
    );
  }
  await Promise.all(runners);
}

export interface WebSyncedDraftBridgeOptions {
  readonly selfClientId?: string;
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
  readonly retryDelaysMs?: ReadonlyArray<number>;
  readonly jitterRatio?: number;
  readonly hydrationTimeoutMs?: number;
  readonly hydrationRetryDelaysMs?: ReadonlyArray<number>;
  readonly onDiagnostic?: (
    name: SyncedDraftDiagnosticName,
    payload: SyncedDraftDiagnosticPayload,
  ) => void;
  readonly fetchImpl?: typeof fetch;
  readonly resolveAssetUrl?: (
    environmentId: EnvironmentId,
    attachmentId: string,
  ) => Promise<string | null>;
  readonly canPush?: (environmentId: EnvironmentId) => boolean;
  readonly onFlush?: (
    payload: SyncedDraftPayload,
    sourceClientId: string,
  ) => SyncedDraftFlushOutcome | boolean | void | Promise<SyncedDraftFlushOutcome | boolean | void>;
}

let activeFlushAll: (() => void) | null = null;

export function flushWebSyncedComposerDrafts(): void {
  activeFlushAll?.();
}

export function createWebSyncedDraftBridge(options: WebSyncedDraftBridgeOptions = {}) {
  const selfClientId = options.selfClientId ?? createSyncedDraftClientId();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const resolveUrl = options.resolveAssetUrl ?? resolveAttachmentAssetUrl;
  const canPush = options.canPush ?? canPushSyncedDraft;
  const hydrationTimeoutMs = options.hydrationTimeoutMs ?? DEFAULT_HYDRATION_TIMEOUT_MS;
  const hydrationRetryDelaysMs = options.hydrationRetryDelaysMs ?? SYNCED_DRAFT_RETRY_DELAYS_MS;
  const reportDiagnostic = options.onDiagnostic ?? emitSyncedDraftDiagnostic;

  const previousAttachmentFpByKey = new Map<string, string>();
  const lastLocalContentSigByKey = new Map<string, string>();
  // Tracks pre-existing localStorage drafts at cold start so unedited cache never overwrites server state before first snapshot.
  const coldStartCachedSigByKey = new Map<string, string>();
  const trackedNonEmptyKeys = new Set<string>();
  const applyGenerationByKey = new Map<string, number>();
  const inFlightHydrationAbortByKey = new Map<string, AbortController>();
  const pendingRemoteHydrationByKey = new Map<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly draft: SyncedComposerDraft;
      readonly sourceClientId: string | null;
      readonly baselineContentSig: string;
      readonly generation: number;
      attempt: number;
      retryTimer: ReturnType<typeof setTimeout> | null;
    }
  >();
  const snapshotReceivedEnvs = new Set<EnvironmentId>();
  let disposed = false;

  const initialDrafts = useComposerDraftStore.getState().draftsByThreadKey;
  for (const [key, draft] of Object.entries(initialDrafts)) {
    const sig = localContentSignature(draft);
    lastLocalContentSigByKey.set(key, sig);
    const threadRef = parseScopedThreadKey(key);
    if (
      threadRef &&
      useComposerDraftStore.getState().draftThreadsByThreadKey[key] === undefined &&
      !key.startsWith("queued-edit:")
    ) {
      const initialAttachments = extractWebSyncedAttachments(threadRef.environmentId, draft);
      previousAttachmentFpByKey.set(key, attachmentsFingerprint(initialAttachments));
      if (!isSyncedDraftEmpty(draft.prompt, initialAttachments)) {
        coldStartCachedSigByKey.set(key, sig);
        trackedNonEmptyKeys.add(key);
      }
    }
  }

  const bumpApplyGeneration = (key: string): number => {
    const controller = inFlightHydrationAbortByKey.get(key);
    if (controller) {
      inFlightHydrationAbortByKey.delete(key);
      controller.abort();
    }
    const next = (applyGenerationByKey.get(key) ?? 0) + 1;
    applyGenerationByKey.set(key, next);
    return next;
  };

  const cancelPendingHydration = (key: string) => {
    const pending = pendingRemoteHydrationByKey.get(key);
    if (pending) {
      if (pending.retryTimer !== null) {
        clearTimeout(pending.retryTimer);
      }
      pendingRemoteHydrationByKey.delete(key);
    }
  };

  const cancelEnvHydrations = (environmentId: EnvironmentId) => {
    for (const [key, pending] of Array.from(pendingRemoteHydrationByKey.entries())) {
      if (pending.environmentId === environmentId) {
        cancelPendingHydration(key);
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
        : inspectWebPushAvailability(payload.environmentId);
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

  const scheduler: SyncedDraftScheduler = createSyncedDraftScheduler({
    selfClientId,
    ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
    ...(options.maxWaitMs !== undefined ? { maxWaitMs: options.maxWaitMs } : {}),
    ...(options.retryDelaysMs !== undefined ? { retryDelaysMs: options.retryDelaysMs } : {}),
    ...(options.jitterRatio !== undefined ? { jitterRatio: options.jitterRatio } : {}),
    onDiagnostic: reportDiagnostic,
    onFlush: (payload, sourceClientId) => {
      if (!canPush(payload.environmentId)) {
        return options.canPush !== undefined
          ? "offline"
          : inspectWebPushAvailability(payload.environmentId);
      }
      return (options.onFlush ?? defaultFlush)(payload, sourceClientId);
    },
  });

  const scanOutbound = (filterEnvironmentId?: EnvironmentId) => {
    const store = useComposerDraftStore.getState();
    const seenKeys = new Set<string>();

    for (const [key, draft] of Object.entries(store.draftsByThreadKey)) {
      if (store.draftThreadsByThreadKey[key] !== undefined) continue;
      if (key.startsWith("queued-edit:")) continue;
      const threadRef = parseScopedThreadKey(key);
      if (!threadRef) continue;
      if (filterEnvironmentId !== undefined && threadRef.environmentId !== filterEnvironmentId) {
        continue;
      }
      if (scheduler.isSuppressed(key)) continue;

      seenKeys.add(key);
      const nextContentSig = localContentSignature(draft);
      const prevContentSig = lastLocalContentSigByKey.get(key) ?? "";
      const localContentChanged = nextContentSig !== prevContentSig;

      const attachments = extractWebSyncedAttachments(threadRef.environmentId, draft);
      const hasLocalAttachments = draft.images.length > 0 || draft.files.length > 0;
      const nextAttachmentFp = attachmentsFingerprint(attachments);
      const prevAttachmentFp = previousAttachmentFpByKey.get(key);
      const attachmentsChanged =
        prevAttachmentFp === undefined
          ? attachments.length > 0
          : prevAttachmentFp !== nextAttachmentFp;

      // Do not push unedited cold-start localStorage cache before the server's first snapshot arrives.
      const coldStartSig = coldStartCachedSigByKey.get(key);
      if (coldStartSig !== undefined) {
        if (nextContentSig === coldStartSig && !attachmentsChanged) {
          continue;
        }
        coldStartCachedSigByKey.delete(key);
      }

      // While a remote image hydration is pending retry, ignore unrelated scans unless the user actually edited locally.
      const pendingHydration = pendingRemoteHydrationByKey.get(key);
      if (pendingHydration) {
        if (nextContentSig === pendingHydration.baselineContentSig && !attachmentsChanged) {
          continue;
        }
        cancelPendingHydration(key);
        bumpApplyGeneration(key);
      } else if (localContentChanged || attachmentsChanged) {
        bumpApplyGeneration(key);
      }

      lastLocalContentSigByKey.set(key, nextContentSig);
      previousAttachmentFpByKey.set(key, nextAttachmentFp);

      const empty = isSyncedDraftEmpty(draft.prompt, attachments);
      const wasTrackedNonEmpty = trackedNonEmptyKeys.has(key);

      // Local images/files are still uploading: never mistake this transient state for a user clear.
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
        text: draft.prompt,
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

    // Handle locally deleted drafts (e.g. sent or cleared cleanly out of draftsByThreadKey).
    const keysToCheckRemoved = new Set<string>([
      ...trackedNonEmptyKeys,
      ...lastLocalContentSigByKey.keys(),
    ]);
    for (const key of keysToCheckRemoved) {
      if (seenKeys.has(key)) continue;
      if (store.draftsByThreadKey[key] !== undefined) continue;
      const threadRef = parseScopedThreadKey(key);
      if (!threadRef) {
        trackedNonEmptyKeys.delete(key);
        lastLocalContentSigByKey.delete(key);
        continue;
      }
      if (filterEnvironmentId !== undefined && threadRef.environmentId !== filterEnvironmentId) {
        continue;
      }
      if (scheduler.isSuppressed(key)) continue;

      const prevSig = lastLocalContentSigByKey.get(key) ?? "";
      lastLocalContentSigByKey.delete(key);
      coldStartCachedSigByKey.delete(key);

      const pendingHydration = pendingRemoteHydrationByKey.get(key);
      if (pendingHydration && prevSig === pendingHydration.baselineContentSig) {
        continue;
      }

      if (prevSig !== "") {
        cancelPendingHydration(key);
        bumpApplyGeneration(key);
      }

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
    }
  };

  const scheduleHydrationRetry = (
    key: string,
    environmentId: EnvironmentId,
    draft: SyncedComposerDraft,
    sourceClientId: string | null,
    baselineContentSig: string,
    generation: number,
    failureStage: WebHydrationFailureStage,
    httpStatus?: number,
  ) => {
    const existing = pendingRemoteHydrationByKey.get(key);
    const sameTarget =
      existing !== undefined &&
      existing.generation === generation &&
      existing.draft.revision === draft.revision &&
      existing.draft.updatedAt === draft.updatedAt;
    const attempt = sameTarget ? existing.attempt : 0;
    if (existing?.retryTimer !== null && existing?.retryTimer !== undefined) {
      clearTimeout(existing.retryTimer);
    }

    const delayMs = hydrationRetryDelaysMs[attempt];
    if (attempt === 0 || delayMs === undefined) {
      reportDiagnostic("draft.sync.hydration.failed", {
        environmentId,
        threadIdRedacted: redactSyncedDraftThreadId(draft.threadId),
        sourceClientId,
        revision: draft.revision,
        attachmentCount: draft.attachments.length,
        stage: failureStage,
        ...(httpStatus !== undefined ? { httpStatus } : {}),
        attempt: attempt + (delayMs === undefined ? 0 : 1),
        exhausted: delayMs === undefined,
      });
    }

    if (delayMs === undefined) {
      pendingRemoteHydrationByKey.set(key, {
        environmentId,
        draft,
        sourceClientId,
        baselineContentSig,
        generation,
        attempt,
        retryTimer: null,
      });
      return;
    }

    const entry = {
      environmentId,
      draft,
      sourceClientId,
      baselineContentSig,
      generation,
      attempt: attempt + 1,
      retryTimer: null as ReturnType<typeof setTimeout> | null,
    };
    entry.retryTimer = setTimeout(() => {
      if (
        disposed ||
        pendingRemoteHydrationByKey.get(key) !== entry ||
        applyGenerationByKey.get(key) !== entry.generation
      ) {
        return;
      }
      entry.retryTimer = null;
      void applyRemoteUpsert(
        entry.environmentId,
        entry.draft,
        entry.sourceClientId,
        entry.generation,
      );
    }, delayMs);
    pendingRemoteHydrationByKey.set(key, entry);
  };

  const retryPendingHydrations = (filterEnvironmentId?: EnvironmentId) => {
    for (const [key, entry] of Array.from(pendingRemoteHydrationByKey.entries())) {
      if (filterEnvironmentId !== undefined && entry.environmentId !== filterEnvironmentId) {
        continue;
      }
      if (applyGenerationByKey.get(key) !== entry.generation) {
        cancelPendingHydration(key);
        continue;
      }
      if (entry.retryTimer !== null) {
        clearTimeout(entry.retryTimer);
        entry.retryTimer = null;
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
    const threadRef: ScopedThreadRef = scopeThreadRef(environmentId, draft.threadId);
    const key = scopedThreadKey(threadRef);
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

    const currentDraft = useComposerDraftStore.getState().draftsByThreadKey[key];
    const initialContentSig = localContentSignature(currentDraft);
    const currentSyncedAttachments = currentDraft
      ? extractWebSyncedAttachments(environmentId, currentDraft)
      : [];
    const currentFp = syncedDraftFingerprint(currentDraft?.prompt ?? "", currentSyncedAttachments);
    const remoteFp = syncedDraftFingerprint(draft.text, draft.attachments);
    if (currentFp === remoteFp) {
      if (expectedGeneration === undefined) {
        bumpApplyGeneration(key);
      }
      cancelPendingHydration(key);
      coldStartCachedSigByKey.delete(key);
      scheduler.markRemoteApplied(key, draft);
      previousAttachmentFpByKey.set(key, attachmentsFingerprint(draft.attachments));
      if (isSyncedDraftEmpty(draft.text, draft.attachments)) {
        trackedNonEmptyKeys.delete(key);
      } else {
        trackedNonEmptyKeys.add(key);
      }
      return;
    }

    if (expectedGeneration === undefined) {
      // A newer live remote upsert supersedes any older retry timer immediately.
      cancelPendingHydration(key);
    }
    const generation = expectedGeneration ?? bumpApplyGeneration(key);
    const abortController = new AbortController();
    inFlightHydrationAbortByKey.set(key, abortController);

    const hydrated = await hydrateWebRemoteAttachments(
      environmentId,
      currentDraft,
      draft.attachments,
      resolveUrl,
      fetchImpl,
      abortController.signal,
      hydrationTimeoutMs,
    );

    if (inFlightHydrationAbortByKey.get(key) === abortController) {
      inFlightHydrationAbortByKey.delete(key);
    }

    if (disposed || applyGenerationByKey.get(key) !== generation) {
      if (hydrated.ok) {
        revokeBlobUrls(hydrated.createdBlobUrls);
      }
      return;
    }

    const latestDraft = useComposerDraftStore.getState().draftsByThreadKey[key];
    const latestContentSig = localContentSignature(latestDraft);
    if (
      latestContentSig !== initialContentSig ||
      !scheduler.shouldApplyRemote(key, sourceClientId, draft.updatedAt)
    ) {
      if (hydrated.ok) {
        revokeBlobUrls(hydrated.createdBlobUrls);
      }
      return;
    }

    if (!hydrated.ok) {
      if (hydrated.stage === "aborted") {
        return;
      }
      // Atomic failure handling: never commit partial/empty draft or ACK full remote fingerprint.
      scheduleHydrationRetry(
        key,
        environmentId,
        draft,
        sourceClientId,
        latestContentSig,
        generation,
        hydrated.stage,
        hydrated.httpStatus,
      );
      return;
    }

    // Preserve locally-uploading attachments not yet ready on the server so remote text edits never drop them.
    const uploadsByImageId = useAttachmentUploadStore.getState().uploadsByImageId;
    const hydratedImageIds = new Set(hydrated.images.map((image) => image.id));
    const hydratedFileIds = new Set(hydrated.files.map((file) => file.id));
    const localUploadingImages =
      latestDraft?.images.filter((image) => {
        if (hydratedImageIds.has(image.id)) return false;
        const upload = uploadsByImageId[image.id];
        return upload === undefined || upload.status !== "ready";
      }) ?? [];
    const localUploadingFiles =
      latestDraft?.files.filter((file) => {
        if (hydratedFileIds.has(file.id)) return false;
        const upload = uploadsByImageId[file.id];
        const isReady =
          (upload?.status === "ready" && upload.environmentId === environmentId) ||
          (file.uploadEnvironmentId === environmentId && file.uploadedAttachmentId !== undefined);
        return !isReady;
      }) ?? [];
    const finalImages =
      localUploadingImages.length > 0
        ? [...hydrated.images, ...localUploadingImages]
        : hydrated.images;
    const finalFiles =
      localUploadingFiles.length > 0 ? [...hydrated.files, ...localUploadingFiles] : hydrated.files;
    const retainedIds = new Set([
      ...finalImages.map((image) => image.id),
      ...finalFiles.map((file) => file.id),
    ]);

    const recoveredFromPending = pendingRemoteHydrationByKey.has(key);
    cancelPendingHydration(key);
    coldStartCachedSigByKey.delete(key);

    scheduler.withRemoteSuppression(key, () => {
      if (latestDraft) {
        for (const image of latestDraft.images) {
          if (!retainedIds.has(image.id)) forgetAttachmentUploadLocal(image.id);
        }
        for (const file of latestDraft.files) {
          if (!retainedIds.has(file.id)) forgetAttachmentUploadLocal(file.id);
        }
      }
      for (const seed of hydrated.readyUploadsToSeed) {
        seedReadyAttachmentUpload(seed.id, seed.environmentId, seed.attachmentId);
      }
      useComposerDraftStore.getState().applySyncedDraft(threadRef, {
        prompt: draft.text,
        images: finalImages,
        files: finalFiles,
      });
      lastLocalContentSigByKey.set(
        key,
        localContentSignature(useComposerDraftStore.getState().draftsByThreadKey[key]),
      );
      scheduler.markRemoteApplied(key, draft);
      previousAttachmentFpByKey.set(key, attachmentsFingerprint(draft.attachments));
      if (isSyncedDraftEmpty(draft.text, draft.attachments)) {
        trackedNonEmptyKeys.delete(key);
      } else {
        trackedNonEmptyKeys.add(key);
      }
    });

    if (recoveredFromPending) {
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
    const threadRef = scopeThreadRef(environmentId, threadId);
    const key = scopedThreadKey(threadRef);
    if (!scheduler.shouldApplyRemoteClear(key, sourceClientId)) {
      return;
    }
    cancelPendingHydration(key);
    coldStartCachedSigByKey.delete(key);
    bumpApplyGeneration(key);

    const existingDraft = useComposerDraftStore.getState().draftsByThreadKey[key];
    scheduler.withRemoteSuppression(key, () => {
      if (existingDraft) {
        for (const image of existingDraft.images) forgetAttachmentUploadLocal(image.id);
        for (const file of existingDraft.files) forgetAttachmentUploadLocal(file.id);
      }
      useComposerDraftStore.getState().applySyncedDraft(threadRef, null);
      const updated = useComposerDraftStore.getState().draftsByThreadKey[key];
      if (updated) {
        lastLocalContentSigByKey.set(key, localContentSignature(updated));
      } else {
        lastLocalContentSigByKey.delete(key);
      }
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
        snapshotReceivedEnvs.add(environmentId);
        const snapshotKeys = new Set(
          event.drafts.map((draft) =>
            scopedThreadKey(scopeThreadRef(environmentId, draft.threadId)),
          ),
        );
        // Cancel any in-flight or pending hydration for keys absent from the authoritative snapshot.
        for (const key of Array.from(
          new Set([...applyGenerationByKey.keys(), ...pendingRemoteHydrationByKey.keys()]),
        )) {
          if (snapshotKeys.has(key)) continue;
          const ref = parseScopedThreadKey(key);
          if (ref?.environmentId === environmentId) {
            cancelPendingHydration(key);
            bumpApplyGeneration(key);
          }
        }
        for (const key of Array.from(trackedNonEmptyKeys)) {
          if (snapshotKeys.has(key) || scheduler.isDirty(key)) continue;
          const threadRef = parseScopedThreadKey(key);
          if (!threadRef || threadRef.environmentId !== environmentId) continue;
          applyRemoteClear(environmentId, threadRef.threadId, null);
        }
        // Synchronously assign a generation to every snapshot entry before bounded-concurrency
        // hydration begins so later live `upserted`/`cleared` events always supersede queued workers.
        const snapshotTasks = event.drafts.map((draft) => {
          const key = scopedThreadKey(scopeThreadRef(environmentId, draft.threadId));
          cancelPendingHydration(key);
          const expectedGeneration = bumpApplyGeneration(key);
          return { draft, expectedGeneration };
        });
        void runWithBoundedConcurrency(
          snapshotTasks,
          SNAPSHOT_HYDRATION_CONCURRENCY,
          ({ draft, expectedGeneration }) =>
            applyRemoteUpsert(environmentId, draft, null, expectedGeneration),
        ).then(() => {
          if (disposed) return;
          scheduler.flushEnvironment(environmentId, (key) => !pendingRemoteHydrationByKey.has(key));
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
        snapshotReceivedEnvs.delete(envId);
        cancelEnvHydrations(envId);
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
      scheduler.flushEnvironment(envId, (key) => !pendingRemoteHydrationByKey.has(key));
      if (snapshotReceivedEnvs.has(envId)) {
        scanOutbound(envId);
      }
      retryPendingHydrations(envId);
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
  const unsubscribeDraftStore = useComposerDraftStore.subscribe(() => {
    scanOutbound();
  });
  const unsubscribeUploadStore = useAttachmentUploadStore.subscribe(() => {
    scanOutbound();
  });

  const onVisibilityChange = () => {
    if (typeof document === "undefined") return;
    if (document.visibilityState === "hidden") {
      scheduler.flushAll();
    } else if (document.visibilityState === "visible") {
      retryPendingHydrations();
      scheduler.flushAll();
    }
  };
  const onPageHide = () => {
    scheduler.flushAll();
  };
  const onOnline = () => {
    retryPendingHydrations();
    scheduler.flushAll();
  };

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("online", onOnline);
  }

  activeFlushAll = scheduler.flushAll;

  return {
    selfClientId,
    handleEvent,
    scanOutbound,
    flushAll: scheduler.flushAll,
    retryPendingHydrations,
    dispose: () => {
      disposed = true;
      if (activeFlushAll === scheduler.flushAll) {
        activeFlushAll = null;
      }
      scheduler.flushAll();
      scheduler.dispose();
      for (const controller of inFlightHydrationAbortByKey.values()) {
        controller.abort();
      }
      inFlightHydrationAbortByKey.clear();
      for (const pending of pendingRemoteHydrationByKey.values()) {
        if (pending.retryTimer !== null) clearTimeout(pending.retryTimer);
      }
      pendingRemoteHydrationByKey.clear();
      unsubscribeEnvs();
      unsubscribePushableEnvs();
      unsubscribeDraftStore();
      unsubscribeUploadStore();
      for (const dispose of streamDisposers.values()) dispose();
      streamDisposers.clear();
      subscriptionGenByEnv.clear();
      lastSeqByEnv.clear();
      knownPushableEnvs.clear();
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("pagehide", onPageHide);
        window.removeEventListener("online", onOnline);
      }
    },
  };
}

export function installWebSyncedDrafts(): () => void {
  return createWebSyncedDraftBridge().dispose;
}
