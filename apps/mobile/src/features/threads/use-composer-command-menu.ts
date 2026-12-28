import { threadPullRequestKeyOf } from "@t3tools/client-runtime/thread-pull-requests";
import {
  composerSearchQuery,
  type ComposerTriggerSnapshot,
  continueComposerTrigger,
  sameComposerTrigger,
  settleComposerSearch,
} from "@t3tools/client-runtime/composer-editor/trigger-continuation";
import * as Dialog from "../../components/ui/Dialog";
import { classifyIdentitiesRealm } from "@t3tools/contracts/t4/realm";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import {
  type ComposerEnvironmentCandidate,
  type ComposerProjectCandidate,
  fileMentionQuery,
  matchComposerBotItems,
  matchComposerEnvironmentItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
} from "@t3tools/client-runtime/composerThreadItems";
import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import type { ForkLatest } from "@t3tools/client-runtime/state/composer-dispatch";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

const EMPTY_THREAD_SHELLS: ReadonlyArray<EnvironmentThreadShell> = [];
const EMPTY_ENVIRONMENTS: ReadonlyArray<ComposerEnvironmentCandidate> = [];
const EMPTY_PROJECTS: ReadonlyArray<ComposerProjectCandidate> = [];
const NO_LINKED_ENVIRONMENTS: ReadonlyMap<EnvironmentId, string> = new Map();
import {
  formatComposerContextReference,
  isInsideMarkdownCode,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import {
  assistantCitationDraftWithinLimit,
  environmentComposerContext,
  pullRequestComposerContext,
} from "../../lib/composerContext";
import { uuidv4 } from "../../lib/uuid";
import {
  type ComposerDraftInsertion,
  getComposerDraftSnapshot,
  composerContextImportsAtom,
  setComposerContextImporting,
  setComposerDraftContext,
  useComposerDraftSelection,
} from "../../state/use-composer-drafts";
import { foldSearchText } from "@t3tools/shared/path";
import { USAGE_LIMITS_COMMAND } from "@t3tools/shared/usageLimits";
import {
  detectComposerTrigger,
  isTriggerAtPromptStart,
  replaceTextRange,
  serializeComposerFileLink,
  withCjkTriggerLeadingSpace,
  type ComposerTrigger,
} from "@t3tools/shared/composerTrigger";
import {
  insertRankedSearchResult,
  normalizeSearchQuery,
  scoreQueryMatch,
} from "@t3tools/shared/searchRanking";
import {
  providerSkillHasFile,
  providerSkillInstructions,
  dedupeProviderSkillsByName,
  dedupeSlashMenuItems,
  getProviderSkillsForSlashMenu,
  getProviderSlashCommandsForSlashMenu,
  isProviderSkillUserInvocable,
  providerSkillSearchText,
  resolveProviderSkillsForCwd,
  resolveProviderSlashCommandsForCwd,
} from "@t3tools/client-runtime/providerSkills";
import { formatComposerModelMention } from "@t3tools/client-runtime/composer-model-mentions";
import { selectComposerModelMentions } from "@t3tools/client-runtime/t4/composer-model-mentions";
import {
  DEFAULT_MOBILE_MENTION_MENU_SETTINGS,
  type MentionMenuSettings,
  type MentionModelMode,
} from "@t3tools/contracts/settings";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { COMPOSER_CONTEXT_MAX_RECORDS } from "@t3tools/contracts/composerContext";
import { mSource, msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { providerWorkspaceSnapshotRefresh } from "../../state/provider-workspace-snapshot-refresh";
import {
  useComposerPathSearch,
  useComposerPullRequestSearch,
  useThreadSearch,
} from "../../state/queries";
import { useProjects } from "../../state/entities";
import { useMobileScopedBotsIndex } from "../../state/proactiveBots";
import { threadOpens } from "../../state/threadOpens";
import type { ModelOption } from "../../lib/modelOptions";
import { modelFavoriteKey } from "./thread-settings-sheet-state";
import type { MessageResolver } from "../../i18n/messages";
import type { ComposerCommandItem } from "./ComposerCommandPopover";
import { scoreSlashSkillQuery } from "./composerSlashSkillSearch";
import { awaitAtomResult, settleAsyncResult } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { appAtomRegistry } from "../../state/atom-registry";
import { projectEnvironment } from "../../state/projects";
import { useStableCallback } from "../../lib/useStableCallback";
import { startComposerDraftOperation } from "../../state/composerDraftOperations";

const idleWorkspaceSnapshotRefreshAtom: Atom.Atom<unknown> = Atom.make<void>(undefined).pipe(
  Atom.withLabel("mobile:provider-workspace-snapshot-refresh:idle"),
);
const EMPTY_VISIBLE_THREAD_SHELLS_ATOM = Atom.make<ReadonlyArray<EnvironmentThreadShell>>(
  EMPTY_THREAD_SHELLS,
).pipe(Atom.withLabel("mobile:composer-command-menu:empty-thread-shells"));

function composerSelectionAtEnd(draftMessage: string): ComposerEditorSelection {
  return { start: draftMessage.length, end: draftMessage.length };
}

/**
 * A caret placed by an insertion (chips, pasted context) wins while the draft
 * still has the text it was placed in. Otherwise the composer's own caret is
 * clamped to the draft, and a caret from another owner starts at the end.
 */
export function detectComposerMenuTrigger(
  text: string,
  cursor: number,
  previous?: ComposerTriggerSnapshot | null,
) {
  const trigger =
    previous === undefined
      ? detectComposerTrigger(text, cursor)
      : continueComposerTrigger({ previous, text, cursor });
  return trigger && !isInsideMarkdownCode(text, cursor) ? trigger : null;
}

export function resolveComposerMenuSelection(input: {
  readonly draftMessage: string;
  readonly ownerKey: string | null;
  readonly inserted: ComposerEditorSelection | null;
  readonly local: {
    readonly ownerKey: string | null;
    readonly start: number;
    readonly end: number;
  };
}): ComposerEditorSelection {
  if (input.inserted) return input.inserted;
  if (input.local.ownerKey !== input.ownerKey) return composerSelectionAtEnd(input.draftMessage);
  const length = input.draftMessage.length;
  return { start: Math.min(input.local.start, length), end: Math.min(input.local.end, length) };
}

const PULL_REQUEST_STATE_LABELS = {
  open: msg({ context: "pull request state" })`open`,
  closed: msg({ context: "pull request state" })`closed`,
  merged: msg({ context: "pull request state" })`merged`,
} as const;

export function buildComposerSlashCommandItems(
  input: {
    readonly query: string;
    readonly atMessageStart: boolean;
    readonly hasThread: boolean;
    readonly hasCompactableConversation?: boolean;
    readonly offersUsageLimits?: boolean;
    /** T3's `/clear` replaces the provider's, which would clear a session T3 still treats as live. */
    readonly offersFreshSession?: boolean;
    readonly offersFork?: boolean;
    readonly offersSideChat?: boolean;
    readonly offersSecret?: boolean;
    readonly offersWrapped?: boolean;
    readonly selectedProviderStatus: Pick<ServerProvider, "driver" | "slashCommands"> | null;
  },
  resolve: MessageResolver = mSource,
): ComposerCommandItem[] {
  const query = foldSearchText(input.query);
  const items: ComposerCommandItem[] = "model".includes(query)
    ? [
        {
          id: "cmd:model",
          type: "slash-command",
          command: "model",
          label: "/model",
          description: resolve(msg("Switch model")),
        },
      ]
    : [];

  if (input.offersWrapped && "wrapped".includes(query)) {
    items.push({
      id: "cmd:wrapped",
      type: "slash-command",
      command: "wrapped",
      label: "/wrapped",
      description: resolve(msg("Open your T4 Code Wrapped 2026")),
    });
  }

  if (input.offersSecret && "secret".includes(query)) {
    items.push({
      id: "cmd:secret",
      type: "slash-command",
      command: "secret",
      label: "/secret",
      description: resolve(msg("Add a key or password, kept out of chat")),
    });
  }

  // Only the model picker and /secret work inside a message.
  if (!input.atMessageStart) return items;
  if (input.offersSideChat) {
    for (const [command, description] of [
      ["side", resolve(msg("Ask a side question in a new side chat"))],
      ["btw", resolve(msg("Same as /side"))],
    ] as const) {
      if (!command.includes(query)) continue;
      items.push({
        id: `cmd:${command}`,
        type: "slash-command",
        command,
        label: `/${command}`,
        description,
      });
    }
  }
  if (input.offersFork && "fork".includes(query)) {
    items.push({
      id: "cmd:fork",
      type: "slash-command",
      command: "fork",
      label: "/fork",
      description: resolve(msg("Fork from the last response")),
    });
  }
  if (input.offersFreshSession && "clear".includes(query)) {
    items.push({
      id: "cmd:clear",
      type: "slash-command",
      command: "clear",
      label: "/clear",
      description: resolve(msg("Start a fresh session")),
    });
  }
  for (const command of input.selectedProviderStatus?.slashCommands ?? []) {
    if (!foldSearchText(command.name).includes(query)) continue;
    if (command.name.toLowerCase() === "fork") continue;
    if (command.name === "clear" && input.offersFreshSession) continue;
    if (command.name === "compact" && !input.hasCompactableConversation) continue;
    if (command.name === USAGE_LIMITS_COMMAND.name && input.offersUsageLimits && !input.hasThread) {
      continue;
    }
    if (
      !input.hasThread &&
      input.selectedProviderStatus?.driver === "codex" &&
      command.name === "feedback"
    ) {
      continue;
    }
    items.push({
      id: `pcmd:${command.name}`,
      type: "provider-slash-command",
      command,
      label: `/${command.name}`,
      description: command.description ?? "",
    });
  }
  return items;
}

export function buildComposerModelItems(
  modelOptions: ReadonlyArray<ModelOption>,
  query: string,
  providers: ReadonlyArray<ServerProvider>,
  options?: {
    readonly mode?: MentionModelMode;
    readonly favoriteOrderKeys?: ReadonlyArray<string>;
  },
): ComposerCommandItem[] {
  const favoriteRank = new Map<string, number>();
  for (const [index, key] of (options?.favoriteOrderKeys ?? []).entries()) {
    if (!favoriteRank.has(key)) favoriteRank.set(key, index);
  }
  // The picker retains saved selections even when their provider is no longer usable.
  const readyProviderIds = new Set(
    providers
      .filter(
        (provider) =>
          provider.installed &&
          provider.status === "ready" &&
          provider.auth.status !== "unauthenticated" &&
          provider.availability !== "unavailable",
      )
      .map((provider) => provider.instanceId),
  );
  const candidates = modelOptions
    .map((option) => {
      const favoriteKey = modelFavoriteKey(option.selection.instanceId, option.selection.model);
      return { option, favoriteKey, isFavorite: favoriteRank.has(favoriteKey) };
    })
    .filter(
      ({ option, isFavorite }) =>
        readyProviderIds.has(option.selection.instanceId) &&
        !option.isUnavailable &&
        !option.isHidden &&
        (!option.isLegacy || isFavorite),
    );
  return selectComposerModelMentions(
    candidates,
    query,
    ({ option }) => ({
      name: option.label,
      slug: option.slug,
      ...(option.subtitle ? { subProvider: option.subtitle } : {}),
      driverKind: option.providerDriver,
      providerDisplayName: option.providerLabel,
    }),
    {
      ...(options?.mode === undefined ? {} : { mode: options.mode }),
      isFavorite: ({ isFavorite }) => isFavorite,
      favoriteOrder: ({ favoriteKey }) => favoriteRank.get(favoriteKey) ?? Number.MAX_SAFE_INTEGER,
    },
  ).map(({ option, isFavorite }) => ({
    id: `model:${option.key}`,
    type: "model",
    option,
    label: option.label,
    description: option.subtitle
      ? `${option.providerLabel} · ${option.subtitle}`
      : option.providerLabel,
    isFavorite,
    modelSearchText: foldSearchText(
      [
        option.label,
        option.slug,
        option.subtitle,
        option.providerDriver,
        option.providerLabel,
      ].join(" "),
    ),
  }));
}

export function resolveComposerCommandSelection(input: {
  readonly draftMessage: string;
  readonly trigger: Pick<ComposerTrigger, "rangeStart" | "rangeEnd">;
  readonly item: ComposerCommandItem;
}): { readonly text: string; readonly cursor: number } {
  const { draftMessage, trigger, item } = input;
  let replacement = "";
  if (item.type === "path") {
    replacement = withCjkTriggerLeadingSpace(
      draftMessage,
      trigger.rangeStart,
      `${serializeComposerFileLink(item.path)} `,
    );
  } else if (item.type === "skill") {
    replacement = `$${item.skill.name} `;
  } else if (item.type === "slash-command") {
    replacement = `/${item.command} `;
  } else if (item.type === "provider-slash-command") {
    replacement = `/${item.command.name} `;
  } else if (item.type === "model") {
    replacement = withCjkTriggerLeadingSpace(
      draftMessage,
      trigger.rangeStart,
      `${formatComposerModelMention(item.option.selection.instanceId, item.option.selection.model)} `,
    );
  }
  return replaceTextRange(draftMessage, trigger.rangeStart, trigger.rangeEnd, replacement);
}

export function useComposerCommandMenu({
  draftMessage,
  ownerKey,
  environmentId,
  threadShells,
  threadShellsAtom,
  projects = EMPTY_PROJECTS,
  environments = EMPTY_ENVIRONMENTS,
  linkedEnvironments = NO_LINKED_ENVIRONMENTS,
  currentThreadId = null,
  projectCwd,
  pullRequestProjectId = null,
  pullRequestRepository = null,
  threadPullRequests,
  selectedProviderStatus,
  hasThread,
  hasCompactableConversation,
  offersUsageLimits = false,
  enabled = true,
  onChangeDraftMessage,
  onUsageLimits,
  onOpenModelPicker,
  onOpenWrapped,
  modelOptions,
  modelProviders,
  onFreshSession,
  onForkLatest,
  offersSideChat = false,
  mentionMenu = DEFAULT_MOBILE_MENTION_MENU_SETTINGS,
  favoriteModelOrderKeys = [],
  onAddSecret,
}: {
  readonly draftMessage: string;
  readonly ownerKey: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly threadShells?: ReadonlyArray<EnvironmentThreadShell>;
  /** Subscribed on demand only while `@` mention search is active. */
  readonly threadShellsAtom?: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly projects?: ReadonlyArray<ComposerProjectCandidate>;
  readonly environments?: ReadonlyArray<ComposerEnvironmentCandidate>;
  /** The machines `environmentId` links to, by name, whose threads the picker also offers. */
  readonly linkedEnvironments?: ReadonlyMap<EnvironmentId, string>;
  readonly currentThreadId?: ThreadId | null;
  readonly projectCwd: string | null;
  readonly pullRequestProjectId?: ProjectId | null;
  readonly pullRequestRepository?: string | null;
  readonly threadPullRequests?: ReadonlyArray<ThreadPullRequestLink>;
  readonly selectedProviderStatus: ServerProvider | null;
  readonly hasThread: boolean;
  readonly hasCompactableConversation: boolean;
  readonly offersUsageLimits?: boolean;
  readonly enabled?: boolean;
  readonly onChangeDraftMessage: (value: string) => void;
  readonly onUsageLimits?: () => void;
  /** `/model` opens this picker instead of inserting text. */
  readonly onOpenModelPicker: () => void;
  /** `/wrapped` opens the Wrapped story instead of inserting text. */
  readonly onOpenWrapped?: () => void;
  readonly modelOptions?: ReadonlyArray<ModelOption>;
  readonly modelProviders?: ReadonlyArray<ServerProvider>;
  /** Arms a fresh session for the next message; absent where `/clear` is unavailable. */
  readonly onFreshSession?: () => void;
  readonly onForkLatest?: ForkLatest | undefined;
  readonly offersSideChat?: boolean;
  readonly mentionMenu?: MentionMenuSettings;
  readonly favoriteModelOrderKeys?: ReadonlyArray<string>;
  /** `/secret` opens the add-secret sheet, which inserts where the command was typed. */
  readonly onAddSecret?: (target: ComposerDraftInsertion) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const allProjects = useProjects();
  const { allBots: mobileBots, botsByThreadKey: mobileBotsByKey } = useMobileScopedBotsIndex();
  const [localSelection, setLocalSelection] = useState(() => ({
    ownerKey,
    ...composerSelectionAtEnd(draftMessage),
  }));
  // Thread mentions rank by recency as of when the composer mounted.
  const [now] = useState(() => Date.now());
  const insertedSelection = useComposerDraftSelection(ownerKey, draftMessage);
  const selection = resolveComposerMenuSelection({
    draftMessage,
    ownerKey,
    inserted: insertedSelection,
    local: localSelection,
  });
  const setSelection = (next: ComposerEditorSelection) =>
    setLocalSelection({ ownerKey, start: next.start, end: next.end });

  const skills = selectedProviderStatus
    ? resolveProviderSkillsForCwd(selectedProviderStatus, projectCwd)
    : [];
  const selectedProviderInstanceId = selectedProviderStatus?.instanceId;
  const refreshWorkspaceSnapshot = useAtomRefresh(
    environmentId && projectCwd && selectedProviderInstanceId
      ? providerWorkspaceSnapshotRefresh({
          environmentId,
          instanceId: selectedProviderInstanceId,
          cwd: projectCwd,
        })
      : idleWorkspaceSnapshotRefreshAtom,
  );
  // Held only while an `@` search is open, so other typing never renders again to store it.
  const [previousMenu, setPreviousMenu] = useState<{
    readonly ownerKey: string | null;
    readonly selectionEnd: number;
    readonly snapshot: ComposerTriggerSnapshot;
  } | null>(null);
  const previous = previousMenu?.ownerKey === ownerKey ? previousMenu : null;
  // React Native reports `onChangeText` before `onSelectionChange`; move the caret with edits made
  // at it and hold it until selection catches up, so a typed space keeps `@` open.
  const triggerCursor = (() => {
    if (previous === null || selection.end !== previous.selectionEnd) return selection.end;
    const { text, cursor, trigger: active } = previous.snapshot;
    if (text === draftMessage) return cursor;
    return text !== null && active !== null && draftMessage.endsWith(text.slice(cursor))
      ? cursor + draftMessage.length - text.length
      : selection.end;
  })();
  const detectedTrigger =
    !enabled || selection.start !== selection.end
      ? null
      : detectComposerMenuTrigger(draftMessage, triggerCursor, previous?.snapshot ?? null);
  const trigger =
    previous !== null && sameComposerTrigger(previous.snapshot.trigger, detectedTrigger)
      ? previous.snapshot.trigger
      : detectedTrigger;
  if (trigger?.kind !== "path") {
    if (previousMenu !== null) setPreviousMenu(null);
  } else if (
    previous === null ||
    previous.selectionEnd !== selection.end ||
    previous.snapshot.text !== draftMessage ||
    previous.snapshot.cursor !== triggerCursor ||
    previous.snapshot.trigger !== trigger
  ) {
    setPreviousMenu({
      ownerKey,
      selectionEnd: selection.end,
      snapshot: { text: draftMessage, cursor: triggerCursor, trigger },
    });
  }
  const pathQuery = trigger?.kind === "path" ? composerSearchQuery(trigger) : "";
  const isPathTrigger = trigger?.kind === "path";
  const shouldSearchThreads = isPathTrigger && mentionMenu.threads !== "off";
  const fileQuery = fileMentionQuery(mentionMenu.files, isPathTrigger ? pathQuery : null);
  const shouldSearchFiles = fileQuery !== null;
  // Subscribe to visible thread shells only while `@` mention search is active so live streaming
  // in other threads never re-renders the composer during normal typing or voice dictation.
  const onDemandThreadShells = useAtomValue(
    threadShells === undefined && threadShellsAtom !== undefined && shouldSearchThreads
      ? threadShellsAtom
      : EMPTY_VISIBLE_THREAD_SHELLS_ATOM,
  );
  const resolvedThreadShells = threadShells ?? onDemandThreadShells;
  const hasDraftMessage = draftMessage.length > 0;
  const triggerKind = trigger?.kind ?? null;
  // Recheck a stale workspace snapshot when a draft becomes non-empty (e.g. from a prompt link)
  // or opens a command trigger, instead of refreshing the atom on every single keystroke.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes the provider workspace snapshot atom when draft presence or command trigger changes
  useEffect(() => {
    refreshWorkspaceSnapshot();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Draft presence and command trigger are the recheck signals.
    hasDraftMessage,
    triggerKind,
    refreshWorkspaceSnapshot,
  ]);
  const onSelectionChange = (nextSelection: ComposerEditorSelection) => {
    setSelection(nextSelection);
  };
  const pathSearch = useComposerPathSearch({
    environmentId,
    cwd: shouldSearchFiles ? projectCwd : null,
    query: fileQuery,
  });
  // Mounts older settled threads matching the mention, here and on linked machines, which shells
  // may leave out.
  const threadSearch = useThreadSearch(
    shouldSearchThreads && environmentId ? [environmentId, ...linkedEnvironments.keys()] : [],
    shouldSearchThreads ? pathQuery : "",
    { titlesOnly: true },
  );
  const pullRequestSearch = useComposerPullRequestSearch({
    environmentId,
    projectId: pullRequestProjectId,
    repository: pullRequestRepository,
    threadPullRequests,
    query: trigger?.kind === "pull-request" ? trigger.query : null,
  });

  const results = ((): ComposerCommandItem[] => {
    if (!trigger) return [];

    if (trigger.kind === "pull-request") {
      return pullRequestSearch.entries.map((entry) => ({
        id: `pr:${entry.projectId}:${threadPullRequestKeyOf(entry)}`,
        type: "pull-request",
        pullRequest: {
          number: entry.number,
          title: entry.title,
          url: entry.url,
          headBranch: entry.headBranch,
          baseBranch: entry.baseBranch,
          state: entry.state,
          isDraft: entry.isDraft,
        },
        label: `#${entry.number}`,
        description: `${entry.isDraft ? gt({ context: "pull request state" })`Draft` : messages(PULL_REQUEST_STATE_LABELS[entry.state])} · ${
          entry.repository.toLowerCase() === pullRequestRepository?.toLowerCase()
            ? ""
            : `${entry.repository} · `
        }${entry.title}`,
      }));
    }

    if (trigger.kind === "slash-command") {
      const q = trigger.query.toLowerCase();
      const visibleSkills = getProviderSkillsForSlashMenu(skills, true);
      const commandItems = buildComposerSlashCommandItems(
        {
          query: q,
          atMessageStart: isTriggerAtPromptStart(draftMessage, trigger),
          hasThread,
          hasCompactableConversation,
          offersUsageLimits,
          offersFork: onForkLatest !== undefined,
          offersFreshSession: onFreshSession !== undefined,
          offersSideChat,
          offersSecret: onAddSecret !== undefined,
          offersWrapped: onOpenWrapped !== undefined,
          selectedProviderStatus: selectedProviderStatus
            ? {
                ...selectedProviderStatus,
                slashCommands: getProviderSlashCommandsForSlashMenu(
                  resolveProviderSlashCommandsForCwd(selectedProviderStatus, projectCwd),
                  visibleSkills,
                  selectedProviderStatus.driver,
                ),
              }
            : null,
        },
        messages,
      );

      const skillItems = visibleSkills
        .flatMap((skill) => {
          const score = scoreSlashSkillQuery(skill, q);
          return score === null ? [] : [{ skill, score }];
        })
        .sort((left, right) => left.score - right.score)
        .map(({ skill }) => ({
          id: `skill:${skill.name}`,
          type: "skill" as const,
          skill,
          label: `skill:${skill.name}`,
          description: skill.shortDescription ?? skill.description ?? "",
        }));

      return dedupeSlashMenuItems([...commandItems, ...skillItems]);
    }

    if (trigger.kind === "skill") {
      const enabledSkills = dedupeProviderSkillsByName(
        skills.filter(isProviderSkillUserInvocable),
      ).filter((skill) => draftMessage[trigger.rangeStart] !== ":" || providerSkillHasFile(skill));
      const normalizedQuery = providerSkillSearchText(
        normalizeSearchQuery(trigger.query, { trimLeadingPattern: /^\p{Sc}+/u }),
      );

      if (!normalizedQuery) {
        return enabledSkills.slice(0, 20).map((skill) => ({
          id: `skill:${skill.name}`,
          type: "skill" as const,
          skill,
          label: skill.displayName ?? skill.name,
          description: skill.shortDescription ?? skill.description ?? "",
        }));
      }

      const ranked: Array<{
        item: (typeof enabledSkills)[number];
        score: number;
        tieBreaker: string;
      }> = [];
      for (const skill of enabledSkills) {
        const displayLabel = providerSkillSearchText(skill.displayName ?? skill.name);
        const scores = [
          scoreQueryMatch({
            value: providerSkillSearchText(skill.name),
            query: normalizedQuery,
            exactBase: 0,
            prefixBase: 2,
            boundaryBase: 4,
            includesBase: 6,
            fuzzyBase: 100,
            boundaryMarkers: ["-", "_", "/"],
          }),
          scoreQueryMatch({
            value: displayLabel,
            query: normalizedQuery,
            exactBase: 1,
            prefixBase: 3,
            boundaryBase: 5,
            includesBase: 7,
            fuzzyBase: 110,
          }),
          scoreQueryMatch({
            value: providerSkillSearchText(skill.shortDescription),
            query: normalizedQuery,
            exactBase: 20,
            prefixBase: 22,
            boundaryBase: 24,
            includesBase: 26,
          }),
          scoreQueryMatch({
            value: providerSkillSearchText(skill.description),
            query: normalizedQuery,
            exactBase: 30,
            prefixBase: 32,
            boundaryBase: 34,
            includesBase: 36,
          }),
        ].filter((score): score is number => score !== null);

        if (scores.length > 0) {
          insertRankedSearchResult(
            ranked,
            {
              item: skill,
              score: Math.min(...scores),
              tieBreaker: `${displayLabel}\u0000${skill.name}`,
            },
            20,
          );
        }
      }

      return ranked.map(({ item: skill }) => ({
        id: `skill:${skill.name}`,
        type: "skill" as const,
        skill,
        label: skill.displayName ?? skill.name,
        description: skill.shortDescription ?? skill.description ?? "",
      }));
    }

    if (trigger.kind === "path") {
      const currentProj =
        allProjects.find(
          (p) =>
            p.environmentId === environmentId &&
            (p.id === pullRequestProjectId ||
              (projectCwd !== null && p.workspaceRoot === projectCwd)),
        ) ?? null;
      const currentIsCompany =
        currentProj !== null &&
        classifyIdentitiesRealm([currentProj.repositoryIdentity]) === "company";
      const botItems = environmentId
        ? matchComposerBotItems(
            {
              bots: mobileBots.map((record) => ({
                environmentId: record.environmentId,
                environmentLabel: record.environmentLabel,
                extraEnvironmentLabels: record.extraEnvironmentLabels,
                repoCanonicalKeys: record.repoCanonicalKeys,
                isCompanyRealm: record.bot.assignedProjectIds.some((projId) => {
                  const proj = allProjects.find(
                    (p) => p.environmentId === record.environmentId && p.id === projId,
                  );
                  return (
                    proj !== undefined &&
                    classifyIdentitiesRealm([proj.repositoryIdentity]) === "company"
                  );
                }),
                bot: record.bot,
              })),
              environmentId,
              linkedEnvironments,
              excludeThreadId: currentThreadId,
              currentProjectId: currentProj?.id ?? pullRequestProjectId,
              currentCanonicalKey: currentProj?.repositoryIdentity?.canonicalKey ?? null,
              currentIsCompanyRealm: currentIsCompany,
              query: pathQuery,
            },
            messages,
          )
        : [];
      const threadItems = environmentId
        ? matchComposerThreadItems(
            {
              shells: resolvedThreadShells,
              environmentId,
              linkedEnvironments,
              excludeThreadId: currentThreadId,
              excludeThreadKeys: new Set(mobileBotsByKey.keys()),
              query: pathQuery,
              now,
              mode: mentionMenu.threads,
              threadOpens,
            },
            messages,
          )
        : [];
      const environmentItems = environmentId
        ? matchComposerEnvironmentItems(
            {
              environments,
              linkedEnvironments,
              environmentId,
              query: pathQuery,
              mode: mentionMenu.machines,
            },
            messages,
          )
        : [];
      const modelItems =
        modelOptions && modelProviders
          ? buildComposerModelItems(modelOptions, pathQuery, modelProviders, {
              mode: mentionMenu.models,
              favoriteOrderKeys: favoriteModelOrderKeys,
            })
          : [];
      return [
        ...botItems,
        ...threadItems,
        ...environmentItems,
        ...modelItems,
        ...(shouldSearchFiles && environmentId
          ? matchComposerProjectItems({ projects, environmentId, query: fileQuery }).map(
              (item) => ({
                ...item,
                kind: "directory" as const,
                searchTarget: { environmentId, cwd: projectCwd, query: fileQuery.trim() },
              }),
            )
          : []),
        ...(shouldSearchFiles
          ? pathSearch.entries.map((entry) => {
              const parts = entry.path.normalize("NFC").split("/");
              return {
                id: `path:${entry.path}`,
                type: "path" as const,
                path: projectPanelPath(entry.path),
                searchTarget: pathSearch.searchedTarget,
                kind: entry.kind,
                label: parts[parts.length - 1] ?? entry.path,
                description: parts.length > 1 ? parts.slice(0, -1).join("/") : "",
              };
            })
          : []),
      ];
    }

    return [];
  })();
  const { items, trigger: settledTrigger } = settleComposerSearch({
    trigger,
    results,
    // Found threads reach `threadShells` only by the time their search has settled.
    isPending:
      (shouldSearchFiles && pathSearch.isPending) ||
      (shouldSearchThreads &&
        (threadSearch.isPending || (threadSearch.query !== "" && !threadSearch.isSettled))),
  });
  if (settledTrigger !== trigger) {
    setPreviousMenu(
      settledTrigger && {
        ownerKey,
        selectionEnd: selection.end,
        snapshot: { text: draftMessage, cursor: triggerCursor, trigger: settledTrigger },
      },
    );
  }

  const insertSkillText = useStableCallback(
    (input: {
      ownerKey: string;
      workspaceKey: string;
      prompt: string;
      trigger: ComposerTrigger;
      instructions: string | null;
    }) => {
      if (
        ownerKey !== input.ownerKey ||
        input.workspaceKey !== `${environmentId}:${projectCwd}` ||
        draftMessage !== input.prompt ||
        getComposerDraftSnapshot(input.ownerKey).text !== input.prompt ||
        selection.start !== input.trigger.rangeEnd ||
        selection.end !== input.trigger.rangeEnd
      )
        return;
      if (input.instructions === null) {
        Dialog.alert(
          gt`Couldn't insert skill instructions. Choose a complete, readable local skill file.`,
        );
        return;
      }
      const next = replaceTextRange(
        input.prompt,
        input.trigger.rangeStart,
        input.trigger.rangeEnd,
        `${input.instructions}\n`,
      );
      if (!assistantCitationDraftWithinLimit(next.text)) {
        Dialog.alert(
          gt`These skill instructions would make the message too long to send. Shorten the draft or choose a shorter skill.`,
        );
        return;
      }
      setSelection({ start: next.cursor, end: next.cursor });
      onChangeDraftMessage(next.text);
    },
  );
  const onSelect = (item: ComposerCommandItem, live?: ComposerDraftInsertion) => {
    if (!trigger) return;
    if (
      item.type === "path" &&
      (fileQuery === null ||
        item.searchTarget.environmentId !== environmentId ||
        item.searchTarget.cwd !== projectCwd ||
        item.searchTarget.query !== fileQuery.trim())
    )
      return;
    const text = live?.text ?? draftMessage;
    let active = trigger;
    if (live && text !== draftMessage) {
      // A native flush can move the caret to another command. Follow the original token only.
      const { rangeStart, rangeEnd } = trigger;
      const prefix = text.startsWith(draftMessage.slice(0, rangeEnd));
      const suffix = text.endsWith(draftMessage.slice(rangeStart));
      // Repeated text can leave two plausible copies. Don't run a command on a guess.
      if (prefix === suffix) return;
      const offset = prefix ? 0 : text.length - draftMessage.length;
      const end = rangeEnd + offset;
      const extended = /\S/u.test(text[end] ?? "") && text[end] !== draftMessage[rangeEnd];
      if (extended && live.end <= end) return;
      const mapped = detectComposerMenuTrigger(text, extended ? live.end : end, {
        text: null,
        cursor: end,
        trigger: { ...trigger, rangeStart: rangeStart + offset, rangeEnd: end },
      });
      if (!mapped || mapped.kind !== trigger.kind || mapped.rangeStart !== rangeStart + offset)
        return;
      active = mapped;
      if (
        (item.type === "provider-slash-command" ||
          (item.type === "slash-command" &&
            item.command !== "model" &&
            item.command !== "secret")) &&
        !isTriggerAtPromptStart(text, active)
      )
        return;
    }
    if (item.type === "skill" && text[active.rangeStart] === ":") {
      if (!environmentId || !projectCwd || !ownerKey) return;
      if (appAtomRegistry.get(composerContextImportsAtom)[ownerKey]) return;
      const operation = startComposerDraftOperation(ownerKey);
      const skillTrigger = active;
      setComposerContextImporting(ownerKey, true);
      void settleAsyncResult(() =>
        Effect.runPromiseExit(
          awaitAtomResult(
            appAtomRegistry,
            projectEnvironment.readFile({
              environmentId,
              input: { cwd: projectCwd, relativePath: item.skill.path },
            }),
            { refresh: true },
          ).pipe(Effect.timeout("15 seconds")),
          { signal: operation.signal },
        ),
      )
        .then((result) => {
          if (operation.signal.aborted) return;
          insertSkillText({
            ownerKey,
            workspaceKey: `${environmentId}:${projectCwd}`,
            prompt: text,
            trigger: skillTrigger,
            instructions:
              result._tag === "Success" ? providerSkillInstructions(result.value) : null,
          });
        })
        .finally(() => {
          operation.finish();
          setComposerContextImporting(ownerKey, false);
        });
      return;
    }
    if (item.type === "environment") {
      if (!ownerKey || active.kind !== "path") return;
      const record = environmentComposerContext(item.environmentId, item.label);
      const existing = getComposerDraftSnapshot(ownerKey).context?.records ?? [];
      const alreadyAttached = existing.some((entry) => entry.contextId === record.contextId);
      if (!alreadyAttached && existing.length >= COMPOSER_CONTEXT_MAX_RECORDS) {
        Dialog.alert(
          gt`Too many context items`,
          gt`Remove some context from the draft and try again.`,
        );
        return;
      }
      const result = replaceTextRange(
        text,
        active.rangeStart,
        active.rangeEnd,
        withCjkTriggerLeadingSpace(
          text,
          active.rangeStart,
          `${formatComposerContextReference(record)} `,
        ),
      );
      onChangeDraftMessage(result.text);
      if (!alreadyAttached) {
        const draft = getComposerDraftSnapshot(ownerKey);
        setComposerDraftContext(ownerKey, {
          version: 1,
          records: [...(draft.context?.records ?? []), record],
        });
      }
      setSelection({ start: result.cursor, end: result.cursor });
      return;
    }
    if (item.type === "thread") {
      if (!ownerKey || active.kind !== "path") return;
      const shell = resolvedThreadShells.find(
        (candidate) =>
          candidate.environmentId === item.thread.environmentId &&
          candidate.id === item.thread.threadId,
      );
      const resolvedTitle = item.isBot ? item.label : shell?.title;
      if (!resolvedTitle) return;
      const record = threadContextRecord(item.thread, resolvedTitle, {
        ...(item.isBot ? { isBot: true } : {}),
        ...(item.botSlug ? { botSlug: item.botSlug } : {}),
        ...(item.botRole ? { botRole: item.botRole } : {}),
      });
      const existing = getComposerDraftSnapshot(ownerKey).context?.records ?? [];
      const alreadyAttached = existing.some((entry) => entry.contextId === record.contextId);
      if (!alreadyAttached && existing.length >= COMPOSER_CONTEXT_MAX_RECORDS) {
        Dialog.alert(
          gt`Too many context items`,
          gt`Remove some context from the draft and try again.`,
        );
        return;
      }
      const result = replaceTextRange(
        text,
        active.rangeStart,
        active.rangeEnd,
        withCjkTriggerLeadingSpace(
          text,
          active.rangeStart,
          `${formatComposerContextReference(record)} `,
        ),
      );
      onChangeDraftMessage(result.text);
      if (!alreadyAttached) {
        const draft = getComposerDraftSnapshot(ownerKey);
        setComposerDraftContext(ownerKey, {
          version: 1,
          records: [...(draft.context?.records ?? []), record],
        });
      }
      setSelection({ start: result.cursor, end: result.cursor });
      return;
    }
    if (item.type === "pull-request") {
      if (
        !ownerKey ||
        active.kind !== "pull-request" ||
        !items.some((candidate) => candidate.id === item.id)
      )
        return;
      const record = pullRequestComposerContext(item.pullRequest, uuidv4());
      if (
        (getComposerDraftSnapshot(ownerKey).context?.records.length ?? 0) >=
        COMPOSER_CONTEXT_MAX_RECORDS
      ) {
        Dialog.alert(
          gt`Too many context items`,
          gt`Remove some context from the draft and try again.`,
        );
        return;
      }
      const result = replaceTextRange(
        text,
        active.rangeStart,
        active.rangeEnd,
        withCjkTriggerLeadingSpace(
          text,
          active.rangeStart,
          `${formatComposerContextReference(record)} `,
        ),
      );
      onChangeDraftMessage(result.text);
      const draft = getComposerDraftSnapshot(ownerKey);
      setComposerDraftContext(ownerKey, {
        version: 1,
        records: [...(draft.context?.records ?? []), record],
      });
      setSelection({ start: result.cursor, end: result.cursor });
      return;
    }

    const clearTrigger = () => {
      const cleared = replaceTextRange(text, active.rangeStart, active.rangeEnd, "");
      setSelection({ start: cleared.cursor, end: cleared.cursor });
      onChangeDraftMessage(cleared.text);
      return true;
    };
    if (item.type === "slash-command" && item.command === "model") {
      clearTrigger();
      onOpenModelPicker();
      return;
    }
    if (item.type === "slash-command" && item.command === "wrapped" && onOpenWrapped) {
      clearTrigger();
      onOpenWrapped();
      return;
    }
    if (item.type === "slash-command" && item.command === "secret" && onAddSecret) {
      const cleared = replaceTextRange(text, active.rangeStart, active.rangeEnd, "");
      setSelection({ start: cleared.cursor, end: cleared.cursor });
      onChangeDraftMessage(cleared.text);
      onAddSecret({ text: cleared.text, start: cleared.cursor, end: cleared.cursor });
      return;
    }
    if (item.type === "slash-command" && item.command === "fork" && onForkLatest) {
      // Sending /fork refuses a draft with attachments or context; the menu matches it.
      void onForkLatest(() => {
        if (!ownerKey) return false;
        const draft = getComposerDraftSnapshot(ownerKey);
        return (
          draft.text === text &&
          draft.attachments.length === 0 &&
          draft.context === undefined &&
          clearTrigger()
        );
      });
      return;
    }
    if (item.type === "slash-command" && item.command === "clear" && onFreshSession) {
      clearTrigger();
      onFreshSession();
      return;
    }
    if (
      item.type === "provider-slash-command" &&
      item.command.name === USAGE_LIMITS_COMMAND.name &&
      onUsageLimits
    ) {
      clearTrigger();
      onUsageLimits();
      return;
    }

    const result = resolveComposerCommandSelection({ draftMessage: text, trigger: active, item });
    setSelection({ start: result.cursor, end: result.cursor });
    onChangeDraftMessage(result.text);
  };

  return {
    selection,
    onSelectionChange,
    trigger,
    items,
    skills,
    isLoading:
      trigger?.kind === "pull-request"
        ? pullRequestSearch.isPending
        : shouldSearchFiles && pathSearch.isPending,
    error:
      trigger?.kind === "pull-request"
        ? pullRequestProjectId === null || pullRequestRepository === null
          ? gt`Pull requests are unavailable for this project.`
          : pullRequestSearch.error
        : null,
    onSelect,
  };
}
