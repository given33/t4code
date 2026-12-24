import type { EnvironmentId, ThreadId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import type {
  ProviderApprovalFullAccessOverride,
  ProviderApprovalOption,
  ProviderApprovalPushHooks,
  ProviderApprovalDecision,
  ProviderRequestKind,
} from "@t3tools/contracts/providerPolicy";
import * as Atom from "effect/reactivity/Atom";
import { parseThreadKey, threadKey } from "./entities.ts";
import {
  getProjectionArrayReplacementIndex,
  replaceProjectionArrayItem,
} from "./orchestrationV2Projection.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { PendingUserInputDraftAnswer } from "./pendingUserInput.ts";
import * as DateTime from "effect/DateTime";
import type { AtomCommandResult } from "./runtime.ts";
import type { ThreadStructure, ThreadStructureVisibleTurnItem } from "./models.ts";
import { mSource, msg } from "gt-i18n";
import type { M, Msg } from "gt-i18n";

export type ApprovalResponder = (
  requestId: RuntimeRequestId,
  decision: ProviderApprovalDecision,
  feedback?: string,
) => Promise<AtomCommandResult<unknown, unknown> | undefined>;

/** Feedback belongs to the displayed request, which may be a native child's tool call. */
export async function sendApprovalFeedback(
  approval: ThreadPendingApproval,
  feedback: string,
  respond: ApprovalResponder,
): Promise<boolean> {
  if (!approval.supportsFeedback || approval.responseCapability !== "live" || !feedback.trim())
    return false;
  return (await respond(approval.requestId, "decline", feedback.trim()))?._tag === "Success";
}

/** Declines every approval a redirect replaces; any one still pending would block the agent. */
export async function declinePendingApprovals(
  approvals: ReadonlyArray<ThreadPendingApproval>,
  respond: ApprovalResponder,
): Promise<boolean> {
  for (const approval of approvals) {
    // A request the provider can no longer answer has nothing to decline.
    if (approval.responseCapability !== "live") continue;
    if ((await respond(approval.requestId, "decline"))?._tag !== "Success") return false;
  }
  return true;
}

export interface ThreadPendingApproval {
  readonly requestId: RuntimeRequestId;
  readonly requestKind: ProviderRequestKind;
  readonly createdAt: string;
  readonly detail?: string;
  readonly reason?: string;
  readonly fullAccessOverride?: ProviderApprovalFullAccessOverride;
  readonly appName?: string;
  /** Set when T4 Code itself asks to run a repository's push hooks; `detail` is the same in one sentence. */
  readonly pushHooks?: ProviderApprovalPushHooks;
  readonly options?: ReadonlyArray<ProviderApprovalOption>;
  readonly responseCapability: "live" | "not_resumable";
  readonly supportsFeedback?: boolean;
}

export const PUSH_HOOKS_APPROVAL_LABEL = msg("Push hooks approval");
export const PROJECT_APPROVAL_LABEL = msg("Always allow in this project");
export const PUSH_HOOKS_APPROVAL_QUESTION = msg("Run this repository's push hooks?");

export interface ApprovalDetailRow {
  readonly label: string;
  /** Plain text ahead of the code: a configured hook's name. */
  readonly name?: string;
  /** A branch, file path or command. */
  readonly code: string;
}

/** What a push hooks approval names: the branch, then each hook the push would run. */
export function pushHooksApprovalRows(
  pushHooks: ProviderApprovalPushHooks,
  resolve: M = mSource,
): ReadonlyArray<ApprovalDetailRow> {
  return [
    { label: resolve(msg({ context: "field label" })`Branch`), code: pushHooks.branch },
    ...pushHooks.files.map((file) => ({ label: resolve(msg("Hook file")), code: file })),
    ...pushHooks.commands.map(({ name, command }) => ({
      label: resolve(msg({ context: "a hook Git's configuration defines" })`Configured hook`),
      name,
      code: command,
    })),
  ];
}

export const FULL_ACCESS_OVERRIDE_QUESTION = msg("Why am I being asked this?");

const GENERIC_APPROVAL_DETAILS = new Set([
  "Ran command",
  "Run command",
  "Command",
  "Read file",
  "Changed files",
  "Tool",
]);

/** Drops generic past-tense/placeholder tool summaries so approval UIs show a real prompt or localized kind label. */
export function normalizeApprovalDetail(detail: string | undefined): string | undefined {
  const trimmed = detail?.trim();
  if (!trimmed || GENERIC_APPROVAL_DETAILS.has(trimmed)) return undefined;
  return trimmed;
}

const APPROVAL_KIND_LABELS: Record<ProviderRequestKind, string | Msg> = {
  command: msg("Command approval"),
  "file-change": msg("File change approval"),
  "file-read": msg("File read approval"),
  permission: msg("App permission approval"),
  "mcp-elicitation": msg("App access approval"),
};

export function approvalRequestKindLabel(
  requestKind: ProviderRequestKind,
  resolve: M = mSource,
): string {
  return resolve(APPROVAL_KIND_LABELS[requestKind]);
}

const STANDARD_APPROVAL_OPTION_LABELS: Readonly<Record<string, string | Msg>> = {
  "Allow once": msg({ context: "verb, approves an approval request once" })`Allow once`,
  "Allow for this thread": msg("Allow for this thread"),
  "Allow for this session": msg("Allow for this session"),
  "Always allow this session": msg("Always allow this session"),
  "Allow all edits this session": msg("Allow all edits this session"),
  "Allow session": msg("Allow session"),
  Approve: msg({ context: "verb, response to an approval request" })`Approve`,
  Deny: msg({ context: "verb, response to an approval request" })`Deny`,
  Decline: msg({ context: "verb, response to an approval request" })`Decline`,
  Reject: msg({ context: "verb, response to an approval request" })`Reject`,
  Cancel: msg({ context: "verb, response to an approval request" })`Cancel`,
};

/** Translates standard server-authored approval option labels while preserving dynamic/custom provider labels. */
export function localizeApprovalOptionLabel(label: string, resolve: M = mSource): string {
  const entry = Object.hasOwn(STANDARD_APPROVAL_OPTION_LABELS, label)
    ? STANDARD_APPROVAL_OPTION_LABELS[label]
    : undefined;
  return entry !== undefined ? resolve(entry) : label;
}

export function localizeApprovalOptions(
  options: ReadonlyArray<ProviderApprovalOption>,
  resolve: M = mSource,
): ReadonlyArray<ProviderApprovalOption> {
  return options.map((option) => {
    const label = localizeApprovalOptionLabel(option.label, resolve);
    return label === option.label ? option : { ...option, label };
  });
}

export function fullAccessOverrideExplanation(
  override: ProviderApprovalFullAccessOverride,
  resolve: M = mSource,
): string {
  return override === "ask_rule"
    ? resolve(
        msg(
          "Full access skips approvals, but an ask rule in the agent's own settings matches this action, so it still asks. Remove or narrow that rule to stop these prompts.",
        ),
      )
    : resolve(
        msg(
          "Full access skips approvals, but the agent still stops for a few safety checks of its own that no setting can skip, such as a delete whose path it can't verify. T4 Code can't turn these off, so check the request and approve it if it's what you expect.",
        ),
      );
}

export interface ThreadUserInputQuestion extends Omit<
  OrchestrationV2UserInputQuestion,
  "multiSelect"
> {
  readonly multiSelect: boolean;
}

export interface ThreadPendingUserInput {
  readonly requestId: RuntimeRequestId;
  readonly createdAt: string;
  readonly questions: ReadonlyArray<ThreadUserInputQuestion>;
  readonly responseCapability: OrchestrationV2RuntimeRequest["responseCapability"]["type"];
  readonly responseMode?: "message";
  readonly dismissible: boolean;
}

export function questionAnswerModel(
  request: ThreadPendingUserInput,
  saved: ModelSelection | undefined,
  pick: ModelSelection | undefined,
) {
  return request.responseCapability === "message" &&
    saved &&
    pick &&
    pick.instanceId !== saved.instanceId
    ? { modelSelection: pick }
    : {};
}

export interface PendingThreadRequests {
  readonly approvals: ReadonlyArray<ThreadPendingApproval>;
  readonly userInputs: ReadonlyArray<ThreadPendingUserInput>;
}

export function seedUserInputDraftAnswers<Draft extends { readonly customAnswer?: string }>(
  questions: ReadonlyArray<
    Pick<OrchestrationV2UserInputQuestion, "id" | "allowCustomAnswer" | "initialAnswer">
  >,
  drafts: Record<string, Draft>,
): Record<string, Draft | { customAnswer: string }> {
  // Entries, not assignment, so an id such as `__proto__` becomes an own draft.
  const seeds = questions.flatMap((question) =>
    question.initialAnswer === undefined ||
    question.allowCustomAnswer === false ||
    Object.hasOwn(drafts, question.id)
      ? []
      : [[question.id, { customAnswer: question.initialAnswer }] as const],
  );
  return seeds.length === 0 ? drafts : { ...drafts, ...Object.fromEntries(seeds) };
}

/** Keys a user-input draft by thread so a thread's resolved requests can be pruned together. */
export function userInputDraftKey(
  environmentId: string,
  threadId: string | null,
  requestId: string | undefined,
): string {
  return JSON.stringify([environmentId, threadId, requestId]);
}

/**
 * Drops the thread's drafts for requests outside `pendingRequestIds`, leaving
 * other threads alone. Returns the input itself when nothing is dropped.
 */
export function pruneResolvedUserInputDrafts<T>(
  draftsByRequestKey: Record<string, T>,
  environmentId: string,
  threadId: string,
  pendingRequestIds: ReadonlyArray<string>,
): Record<string, T> {
  const threadPrefix = JSON.stringify([environmentId, threadId]).slice(0, -1);
  const pendingKeys = new Set(
    pendingRequestIds.map((requestId) => userInputDraftKey(environmentId, threadId, requestId)),
  );
  const retained = Object.entries(draftsByRequestKey).filter(
    ([key]) => !key.startsWith(threadPrefix) || pendingKeys.has(key),
  );
  return retained.length === Object.keys(draftsByRequestKey).length
    ? draftsByRequestKey
    : Object.fromEntries(retained);
}

/** Custom answers typed for `unansweredRequestIds`, which closed unsent. */
export function unsentCustomAnswers(
  draftsByRequestKey: Record<string, Record<string, PendingUserInputDraftAnswer>>,
  environmentId: string,
  threadId: string,
  unansweredRequestIds: ReadonlyArray<string>,
): string[] {
  return unansweredRequestIds.flatMap((requestId) =>
    Object.values(draftsByRequestKey[userInputDraftKey(environmentId, threadId, requestId)] ?? {})
      .map((draft) => draft.customAnswer?.trim() ?? "")
      .filter((answer) => answer.length > 0),
  );
}

/** Typed answer text an option selection replaced, which belongs in the thread's draft; "" when none. */
export function displacedCustomAnswer(
  before: PendingUserInputDraftAnswer | undefined,
  after: PendingUserInputDraftAnswer,
): string {
  const text = before?.customAnswer?.trim() ?? "";
  return text.length > 0 && after.customAnswer !== before?.customAnswer ? text : "";
}

/** The composer text with unsent answers after it, each in its own paragraph. */
export function appendUnsentAnswers(draftText: string, answers: ReadonlyArray<string>): string {
  const text = draftText.trimEnd();
  return [...(text ? [text] : []), ...answers].join("\n\n");
}

/**
 * Question attachment drafts are keyed `<thread prefix><encoded [requestId, questionId]>`.
 * Returns the keys under `threadPrefix` whose request is outside `pendingRequestIds`.
 */
export function resolvedQuestionDraftKeys(
  keys: Iterable<string>,
  threadPrefix: string,
  pendingRequestIds: ReadonlyArray<string>,
): string[] {
  // encodeURIComponent is per character, so an encoded JSON prefix prefixes the encoded key.
  const pendingPrefixes = pendingRequestIds.map(
    (requestId) =>
      `${threadPrefix}${encodeURIComponent(`${JSON.stringify([requestId]).slice(0, -1)},`)}`,
  );
  const resolved: string[] = [];
  for (const key of keys) {
    if (key.startsWith(threadPrefix) && !pendingPrefixes.some((prefix) => key.startsWith(prefix)))
      resolved.push(key);
  }
  return resolved;
}

export interface ThreadRequestsResolved {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Every request the thread still waits on; drafts for any other request are stale. */
  readonly pendingRequestIds: ReadonlyArray<RuntimeRequestId>;
  /** Requests that closed without an answer (stopped, expired or dismissed), so typed drafts were never sent. */
  readonly unansweredRequestIds: ReadonlyArray<RuntimeRequestId>;
}

const threadRequestsResolvedListeners = new Set<(event: ThreadRequestsResolved) => void>();

/**
 * Clients register draft pruners once at module level. Thread state announces
 * when its synchronized projection first lands and whenever a request leaves
 * pending, wherever the resolution came from (another device, interrupt, turn end).
 */
export function onThreadRequestsResolved(
  listener: (event: ThreadRequestsResolved) => void,
): () => void {
  threadRequestsResolvedListeners.add(listener);
  return () => threadRequestsResolvedListeners.delete(listener);
}

function notifyThreadRequestsResolved(event: ThreadRequestsResolved): void {
  for (const listener of threadRequestsResolvedListeners) {
    try {
      listener(event);
    } catch (error) {
      // A failing pruner must neither stop the others nor break thread sync.
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

/**
 * Tracks one thread's announced pending requests. Feed it the runtime requests
 * of each authoritative projection; it notifies on the first one and whenever an
 * announced request is no longer pending. New requests alone stay quiet.
 */
export function makeThreadRequestsResolvedAnnouncer(
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  let announced: ReadonlySet<RuntimeRequestId> | null = null;
  let lastRuntimeRequests: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["runtimeRequests"][number], "id" | "status" | "answers">
  > | null = null;
  return (
    runtimeRequests: ReadonlyArray<
      Pick<OrchestrationV2ThreadProjection["runtimeRequests"][number], "id" | "status" | "answers">
    >,
  ) => {
    if (announced !== null && runtimeRequests === lastRuntimeRequests) return;
    lastRuntimeRequests = runtimeRequests;
    const pendingRequestIds = runtimeRequests.flatMap((request) =>
      request.status === "pending" ? [request.id] : [],
    );
    const pending = new Set(pendingRequestIds);
    const resolvedSome = announced === null || [...announced].some((id) => !pending.has(id));
    announced = pending;
    if (!resolvedSome) return;
    const unansweredRequestIds = runtimeRequests.flatMap((request) =>
      request.status !== "pending" && request.answers === undefined ? [request.id] : [],
    );
    notifyThreadRequestsResolved({
      environmentId,
      threadId,
      pendingRequestIds,
      unansweredRequestIds,
    });
  };
}

export function derivePendingThreadRequests(
  projection: Pick<ThreadStructure, "runtimeRequests" | "turnItems">,
): PendingThreadRequests {
  const approvals: ThreadPendingApproval[] = [];
  const userInputs: ThreadPendingUserInput[] = [];

  for (const request of projection.runtimeRequests) {
    if (request.status !== "pending") continue;
    const responseCapability = request.responseCapability.type;
    if (request.kind === "user_input") {
      const item = projection.turnItems.findLast(
        (candidate) =>
          candidate.type === "user_input_request" && candidate.requestId === request.id,
      );
      if (item === undefined || item.type !== "user_input_request") continue;
      userInputs.push({
        requestId: request.id,
        createdAt: DateTime.formatIso(request.createdAt),
        questions: item.questions.map((question) => ({
          ...question,
          multiSelect: question.multiSelect ?? false,
        })),
        responseCapability,
        dismissible: item.responseMode === "message" || responseCapability === "message",
        ...(item.responseMode === "message" || responseCapability === "message"
          ? { responseMode: "message" as const }
          : {}),
      });
      continue;
    }

    if (request.kind === "auth_refresh" || request.kind === "dynamic_tool_call") continue;
    const item = projection.turnItems.findLast(
      (candidate) => candidate.type === "approval_request" && candidate.requestId === request.id,
    );
    approvals.push({
      requestId: request.id,
      requestKind: request.kind,
      createdAt: DateTime.formatIso(request.createdAt),
      ...(item?.type === "approval_request" && item.prompt ? { detail: item.prompt } : {}),
      ...(item?.type === "approval_request" && item.reason ? { reason: item.reason } : {}),
      ...(item?.type === "approval_request" && item.fullAccessOverride
        ? { fullAccessOverride: item.fullAccessOverride }
        : {}),
      ...(item?.type === "approval_request" && item.appName ? { appName: item.appName } : {}),
      ...(item?.type === "approval_request" && item.pushHooks ? { pushHooks: item.pushHooks } : {}),
      ...(item?.type === "approval_request" && item.options !== undefined
        ? { options: item.options }
        : {}),
      responseCapability: responseCapability === "live" ? "live" : "not_resumable",
      ...(request.responseCapability.type === "live" && request.responseCapability.supportsFeedback
        ? { supportsFeedback: true }
        : {}),
    });
  }

  return { approvals, userInputs };
}

export function createQuestionHistoryProjector<
  Row extends ThreadStructureVisibleTurnItem =
    OrchestrationV2ThreadProjection["visibleTurnItems"][number],
>() {
  type Rows = ReadonlyArray<Row>;
  type Requests = OrchestrationV2ThreadProjection["runtimeRequests"];
  let previousRows: Rows | undefined;
  let previousRequests: Requests | undefined;
  let previousResult: Rows | undefined;
  let byId = new Map<RuntimeRequestId, Requests[number]>();
  const cache = new WeakMap<Row, { request: Requests[number]; row: Row }>();
  const projectRow = (row: Row): Row => {
    const item = row.item;
    if (item.type !== "user_input_request" || item.questionAnswer) return row;
    const request = byId.get(item.requestId);
    if (request?.status !== "resolved" || request.answers === undefined) return row;
    const cached = cache.get(row);
    const next: Row =
      cached?.request === request
        ? cached.row
        : {
            ...row,
            item: {
              ...item,
              questionAnswer: {
                requestId: request.id,
                answers: request.answers,
                attachmentsByQuestionId: {},
                questionTextById: Object.fromEntries(
                  item.questions.map((question) => [question.id, question.question]),
                ),
              },
            },
          };
    cache.set(row, { request, row: next });
    return next;
  };
  const projectRows = (rows: Rows): Rows => {
    let result: Row[] | undefined;
    for (const [index, row] of rows.entries()) {
      const next = projectRow(row);
      if (next !== row) result ??= rows.slice(0, index);
      result?.push(next);
    }
    return result ?? rows;
  };
  return (projection: {
    readonly visibleTurnItems: Rows;
    readonly runtimeRequests: Requests;
  }): Rows => {
    const { visibleTurnItems: rows, runtimeRequests: requests } = projection;
    const sameRequests = requests === previousRequests;
    if (rows === previousRows && sameRequests && previousResult) return previousResult;
    if (!sameRequests) byId = new Map(requests.map((request) => [request.id, request]));
    // Re-project only the replaced row and pass the hint on, so streaming past an answered
    // question does not rescan the timeline downstream.
    const replacedIndex =
      sameRequests && previousRows !== undefined && previousResult !== undefined
        ? getProjectionArrayReplacementIndex(previousRows, rows)
        : undefined;
    if (replacedIndex !== undefined) {
      const row = rows[replacedIndex]!;
      const nextRow = projectRow(row);
      const result =
        nextRow === previousResult![replacedIndex]
          ? previousResult!
          : previousResult === previousRows && nextRow === row
            ? rows
            : replaceProjectionArrayItem(previousResult!, replacedIndex, nextRow);
      previousRows = rows;
      previousRequests = requests;
      previousResult = result;
      return result;
    }
    previousRows = rows;
    previousRequests = requests;
    previousResult = projectRows(rows);
    return previousResult;
  };
}

export interface ChildThreadApproval {
  readonly thread: ScopedThreadRef;
  readonly title: string;
  readonly approval: ThreadPendingApproval;
}

export function createChildThreadApprovalsAtom(input: {
  readonly childThreadInputsAtom: (
    ref: ScopedThreadRef,
  ) => Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly pendingRequestsAtom: (ref: ScopedThreadRef) => Atom.Atom<PendingThreadRequests | null>;
}) {
  const family = Atom.family((key: string) => {
    let previous: ReadonlyArray<ChildThreadApproval> = [];
    return Atom.make((get) => {
      const next = get(input.childThreadInputsAtom(parseThreadKey(key))).flatMap((child) => {
        if (!child.hasPendingApprovals) return [];
        const thread = { environmentId: child.environmentId, threadId: child.id };
        // Only children asking for approval need a detail subscription.
        return (get(input.pendingRequestsAtom(thread))?.approvals ?? []).map((approval) => ({
          thread,
          title: child.title,
          approval,
        }));
      });
      if (
        next.length === previous.length &&
        next.every((entry, index) => {
          const old = previous[index]!;
          return (
            old.approval === entry.approval &&
            old.title === entry.title &&
            threadKey(old.thread) === threadKey(entry.thread)
          );
        })
      )
        return previous;
      previous = next;
      return next;
    });
  });
  const empty = Atom.make<ReadonlyArray<ChildThreadApproval>>([]);
  return (ref: ScopedThreadRef | null) => (ref === null ? empty : family(threadKey(ref)));
}
