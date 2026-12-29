import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { T4Bot, T4BotAvatar, T4BotAvatarColor } from "@t3tools/contracts/t4/bot";
import type { MentionCategoryMode } from "@t3tools/contracts/settings";
import { foldSearchQuery, rankSearchItems, scoreThreadSearch } from "@t3tools/shared/paletteSearch";
import { fileBasename } from "@t3tools/shared/path";

import { scopedThreadKey } from "./environment/scoped.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";
import {
  filterWithoutMovedCopies,
  threadSearchSubject,
  type ThreadOpenLedger,
  type ThreadSearchShell,
} from "./state/threadSearch.ts";
import { getThreadSortTimestamp } from "./state/threadSort.ts";
import { botContextRelevanceRank, formatBotMachineBadge } from "./t4/proactiveBots.ts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

const COMPOSER_THREAD_RESULT_LIMIT = 8;

// Mirrors paletteSearch's match tiers so title/word-start matches stay ahead of
// branch/typo/mid-word hits while current-machine and recency order real matches.
function threadMatchClass(quality: number): number {
  return quality >= 1.5 ? 3 : quality >= 0.7 ? 2 : quality >= 0.4 ? 1 : 0;
}

export function fileMentionQuery(mode: MentionCategoryMode, query: string | null) {
  return mode === "off" || (mode === "search-only" && !query?.trim()) ? null : query;
}

export type ComposerProjectCandidate = Pick<
  EnvironmentProject,
  "id" | "environmentId" | "title" | "workspaceRoot" | "archivedAt" | "isScratch"
>;

export function matchComposerProjectItems(input: {
  projects: ReadonlyArray<ComposerProjectCandidate>;
  environmentId: EnvironmentId;
  query: string;
}) {
  const query = foldSearchQuery(input.query);
  if (query.length === 0) return [];
  const exact: ComposerProjectCandidate[] = [];
  const partial: ComposerProjectCandidate[] = [];
  for (const project of input.projects) {
    if (project.environmentId !== input.environmentId || project.archivedAt || project.isScratch)
      continue;
    const title = foldSearchQuery(project.title);
    // Match the project's own folder; its parent folders are shared with every other project.
    const folder = foldSearchQuery(fileBasename(project.workspaceRoot));
    if (title === query || folder === query) exact.push(project);
    else if (title.includes(query) || folder.includes(query)) partial.push(project);
  }
  return exact
    .concat(partial)
    .slice(0, 5)
    .map((project) => ({
      id: `project:${project.environmentId}:${project.id}`,
      type: "path" as const,
      path: project.workspaceRoot,
      label: project.title,
      description: project.workspaceRoot,
    }));
}

export type ComposerThreadCandidate = ThreadSearchShell &
  Pick<EnvironmentThreadShell, "archivedAt" | "lineage"> &
  Partial<Pick<EnvironmentThreadShell, "delegatedFrom" | "handoff" | "movedFrom">>;

export interface ComposerThreadItem {
  readonly id: string;
  readonly type: "thread";
  readonly thread: ScopedThreadRef;
  readonly label: string;
  readonly description: string;
  /** Found only by allowing for a typo in the query. */
  readonly matchedByTypo: boolean;
  readonly isBot?: boolean;
  readonly botSlug?: string;
  readonly botAvatar?: T4BotAvatar | null;
  readonly botAvatarText?: string | null;
  readonly botAvatarColor?: T4BotAvatarColor;
  readonly botRole?: string;
}

export interface ComposerBotCandidate {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly extraEnvironmentLabels?: ReadonlyArray<string>;
  readonly repoCanonicalKeys?: ReadonlySet<string>;
  readonly isCompanyRealm?: boolean;
  readonly bot: T4Bot;
}

/**
 * On-duty T4 Specialist Bots pinned at the top of `@` mentions (even on bare `@` with zero query).
 * Enforces RealmGate isolation and ranks by current project / shared repo relevance -> global -> other.
 */
export function matchComposerBotItems(
  input: {
    readonly bots: ReadonlyArray<ComposerBotCandidate>;
    readonly environmentId: EnvironmentId;
    readonly linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    readonly excludeThreadId: ThreadId | null;
    readonly currentProjectId?: ProjectId | null;
    readonly currentCanonicalKey?: string | null;
    readonly currentIsCompanyRealm?: boolean;
    readonly query: string;
  },
  resolve: M = mSource,
): ComposerThreadItem[] {
  const query = foldSearchQuery(input.query);
  const currentIsCompany = input.currentIsCompanyRealm === true;

  const eligible = input.bots.filter((candidate) => {
    if (!candidate.bot.enabled || !candidate.bot.slug) return false;
    if (
      candidate.environmentId === input.environmentId &&
      candidate.bot.threadId === input.excludeThreadId
    ) {
      return false;
    }
    if (
      candidate.environmentId !== input.environmentId &&
      !input.linkedEnvironments.has(candidate.environmentId)
    ) {
      return false;
    }
    const candidateIsCompany = candidate.isCompanyRealm === true;
    if (currentIsCompany !== candidateIsCompany) {
      return false;
    }
    if (currentIsCompany && candidate.environmentId !== input.environmentId) {
      return false;
    }
    if (query.length > 0) {
      const normalizedQuery = query.replace(/^[@＠]+/u, "").trim();
      const machines = [
        candidate.environmentLabel,
        ...(candidate.extraEnvironmentLabels ?? []),
      ].join(" ");
      const haystack = foldSearchQuery(
        `${candidate.bot.name} ${candidate.bot.shortName ?? ""} @${candidate.bot.slug} ${candidate.bot.slug} ${candidate.bot.roleSubtitle} ${machines}`,
      );
      if (normalizedQuery.length > 0 && !haystack.includes(normalizedQuery)) return false;
    }
    return true;
  });

  const ranked = [...eligible].sort((left, right) => {
    const leftRank = botContextRelevanceRank(left.bot, input.currentProjectId, {
      currentCanonicalKey: input.currentCanonicalKey,
      botCanonicalKeys: left.repoCanonicalKeys,
    });
    const rightRank = botContextRelevanceRank(right.bot, input.currentProjectId, {
      currentCanonicalKey: input.currentCanonicalKey,
      botCanonicalKeys: right.repoCanonicalKeys,
    });
    if (leftRank !== rightRank) return leftRank - rightRank;
    const leftSameEnv = left.environmentId === input.environmentId ? 0 : 1;
    const rightSameEnv = right.environmentId === input.environmentId ? 0 : 1;
    if (leftSameEnv !== rightSameEnv) return leftSameEnv - rightSameEnv;
    return right.bot.updatedAt.localeCompare(left.bot.updatedAt);
  });

  return ranked.slice(0, 6).map((candidate) => {
    const machineBadge = formatBotMachineBadge(
      candidate.environmentLabel,
      candidate.extraEnvironmentLabels ?? [],
    );
    const basePrefix =
      candidate.environmentId === input.environmentId &&
      (candidate.extraEnvironmentLabels?.length ?? 0) === 0
        ? `@${candidate.bot.slug}`
        : `@${candidate.bot.slug} / ${machineBadge}`;
    const description = candidate.bot.roleSubtitle
      ? `${basePrefix} / ${candidate.bot.roleSubtitle}`
      : `${basePrefix} / ${resolve(msg("Specialist"))}`;
    return {
      id: `bot:${candidate.environmentId}:${candidate.bot.threadId}`,
      type: "thread" as const,
      thread: { environmentId: candidate.environmentId, threadId: candidate.bot.threadId },
      label: candidate.bot.name,
      description,
      matchedByTypo: false,
      isBot: true,
      ...(candidate.bot.slug ? { botSlug: candidate.bot.slug } : {}),
      botAvatar: candidate.bot.avatar ?? null,
      botAvatarText: candidate.bot.avatarText,
      botAvatarColor: candidate.bot.avatarColor,
      botRole: candidate.bot.roleSubtitle,
    };
  });
}

/**
 * Threads to reference from the composer, matched and ranked like the command
 * palette, without subagent threads or other threads' side chats. The agent reads threads
 * on its own server and on the machines it links to, so candidates stay within those, and a
 * linked machine's threads say which machine they are on.
 */
export function matchComposerThreadItems(
  input: {
    shells: ReadonlyArray<ComposerThreadCandidate>;
    environmentId: EnvironmentId;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    excludeThreadId: ThreadId | null;
    excludeThreadKeys?: ReadonlySet<string>;
    query: string;
    /** Recency is measured against this time. */
    now: number;
    /** Controls whether threads show on bare `@`, only on search, or never. */
    mode?: MentionCategoryMode;
    /** This client's own opens, which rank like the palette's. Defaults to the shared ledger. */
    threadOpens?: ThreadOpenLedger;
  },
  resolve: M = mSource,
): ComposerThreadItem[] {
  const mode = input.mode ?? "search-only";
  if (mode === "off") return [];
  const query = foldSearchQuery(input.query);
  if (query.length === 0 && mode !== "always") return [];
  // Closing an unused side chat deletes it, so only one with a message is offered.
  const isOwnSideChat = (shell: ComposerThreadCandidate) =>
    shell.lineage.sideChat === true &&
    shell.environmentId === input.environmentId &&
    shell.lineage.parentThreadId === input.excludeThreadId &&
    shell.latestUserMessageAt !== null;
  const candidates = filterWithoutMovedCopies(
    input.shells,
    (shell) =>
      (shell.environmentId === input.environmentId ||
        input.linkedEnvironments.has(shell.environmentId)) &&
      !(shell.environmentId === input.environmentId && shell.id === input.excludeThreadId) &&
      !input.excludeThreadKeys?.has(
        scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id }),
      ) &&
      shell.archivedAt === null &&
      shell.delegatedFrom == null &&
      (isListedThreadLineage(shell.lineage) || isOwnSideChat(shell)),
  );
  const subject = input.threadOpens?.subject ?? threadSearchSubject;
  const score = (shell: ComposerThreadCandidate, options: { readonly typos: boolean }) =>
    scoreThreadSearch(query, subject(shell, null), input.now, {
      ...options,
      picks: false,
    });
  const isCurrentEnvironment = (shell: ComposerThreadCandidate) =>
    shell.environmentId === input.environmentId;
  const matched =
    query.length === 0
      ? [...candidates]
          .sort(
            (left, right) =>
              Number(isCurrentEnvironment(right)) - Number(isCurrentEnvironment(left)) ||
              getThreadSortTimestamp(right, "updated_at") -
                getThreadSortTimestamp(left, "updated_at"),
          )
          .slice(0, COMPOSER_THREAD_RESULT_LIMIT)
      : [...rankSearchItems(candidates, score)]
          .sort(
            (left, right) =>
              Math.min(threadMatchClass(right.match.quality), 2) -
                Math.min(threadMatchClass(left.match.quality), 2) ||
              Number(isCurrentEnvironment(right.item)) - Number(isCurrentEnvironment(left.item)) ||
              threadMatchClass(right.match.quality) - threadMatchClass(left.match.quality) ||
              Number(right.match.wholeWords) - Number(left.match.wholeWords) ||
              getThreadSortTimestamp(right.item, "updated_at") -
                getThreadSortTimestamp(left.item, "updated_at") ||
              right.match.score - left.match.score,
          )
          .slice(0, COMPOSER_THREAD_RESULT_LIMIT)
          .map(({ item }) => item);

  return matched.map((shell) => {
    const machine =
      shell.environmentId === input.environmentId
        ? undefined
        : input.linkedEnvironments.get(shell.environmentId);
    return {
      id: `thread:${shell.environmentId}:${shell.id}`,
      type: "thread" as const,
      thread: { environmentId: shell.environmentId, threadId: shell.id },
      label: shell.title,
      description: isOwnSideChat(shell)
        ? resolve(msg("Side chat"))
        : machine === undefined
          ? resolve(msg({ context: "noun, search result type" })`Thread`)
          : resolve(msg`Thread on ${{ machine }}`),
      matchedByTypo: query.length > 0 && score(shell, { typos: false }) === null,
    };
  });
}

export interface ComposerEnvironmentCandidate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
}

export interface ComposerEnvironmentItem {
  readonly id: string;
  readonly type: "environment";
  readonly environmentId: EnvironmentId;
  readonly machine: EnvironmentMachineKind;
  readonly label: string;
  readonly description: string;
}

/**
 * The machines the `@` picker offers, so the agent can link or work there: the client's paired
 * machines and those the composer's environment links to. The composer's own environment is
 * left out. Like threads, they need a query: bare `@` stays a file picker.
 */
export function matchComposerEnvironmentItems(
  input: {
    environments: ReadonlyArray<ComposerEnvironmentCandidate>;
    /** The machines the composer's environment links to, by name. */
    linkedEnvironments: ReadonlyMap<EnvironmentId, string>;
    environmentId: EnvironmentId;
    query: string;
    /** Controls whether machines show on bare `@`, only on search, or never. */
    mode?: MentionCategoryMode;
  },
  resolve: M = mSource,
): ComposerEnvironmentItem[] {
  const mode = input.mode ?? "search-only";
  if (mode === "off") return [];
  const query = foldSearchQuery(input.query);
  if (query.length === 0 && mode !== "always") return [];
  const paired = new Set(input.environments.map((environment) => environment.environmentId));
  const linkedOnly = Array.from(input.linkedEnvironments, ([environmentId, label]) => ({
    environmentId,
    label,
    machine: "server" as const,
  })).filter((environment) => !paired.has(environment.environmentId));
  return [...input.environments, ...linkedOnly]
    .filter(
      (environment) =>
        environment.environmentId !== input.environmentId &&
        (query.length === 0 || foldSearchQuery(environment.label).includes(query)),
    )
    .map((environment) => ({
      id: `environment:${environment.environmentId}`,
      type: "environment",
      environmentId: environment.environmentId,
      machine: environment.machine,
      label: environment.label,
      description: resolve(msg({ context: "noun, search result type" })`Machine`),
    }));
}
