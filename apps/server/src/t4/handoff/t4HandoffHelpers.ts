import {
  matchProjectsByRepositoryIdentity,
  type RepositoryIdentityMatchable,
} from "@t3tools/contracts/environment";
import type { ThreadHandoffProjectChoice } from "@t3tools/contracts/rpc";

export type T4RemoteProjectCandidate = ThreadHandoffProjectChoice & {
  readonly repositoryIdentity?: RepositoryIdentityMatchable | null | undefined;
  readonly archivedAt?: string | null | undefined;
};

export function resolveT4HandoffProjectMatches(input: {
  readonly identity: RepositoryIdentityMatchable;
  readonly key: string;
  readonly candidates: ReadonlyArray<T4RemoteProjectCandidate>;
  readonly cursorIncomplete: boolean;
  readonly requireCompanyRealm: boolean;
  readonly realmGate: {
    readonly classifyIdentity: (
      identity: RepositoryIdentityMatchable | null | undefined,
    ) => string;
  };
}) {
  const rawMatches = matchProjectsByRepositoryIdentity(input.identity, input.candidates);
  const allowedMatches = input.requireCompanyRealm
    ? rawMatches.filter(
        (candidate) => input.realmGate.classifyIdentity(candidate.repositoryIdentity) === "company",
      )
    : rawMatches;
  const activeMatches = allowedMatches.filter((candidate) => candidate.archivedAt == null);
  const preferredMatches = activeMatches.length > 0 ? activeMatches : allowedMatches;
  const matches = preferredMatches.map(({ id, title, workspaceRoot }) => ({
    id,
    title,
    workspaceRoot,
  }));
  if (input.cursorIncomplete) {
    return {
      projectId: null,
      projectSelectionRequired: true,
      reason: "Choose the destination project for this thread.",
      projectChoices: matches,
    } as const;
  }
  if (matches.length === 1) {
    return { projectId: matches[0]!.id, reason: null } as const;
  }
  if (input.requireCompanyRealm && rawMatches.length > 0 && matches.length === 0) {
    return {
      projectId: null,
      reason:
        "Company-isolated projects can only move to a company-realm project on a directly connected machine.",
    } as const;
  }
  return {
    projectId: null,
    projectSelectionRequired: true,
    reason:
      matches.length === 0
        ? `No project there has this repository (${input.key}). Add it there first.`
        : `Several projects there have this repository; pick one: ${matches.map((p) => p.title).join(", ")}.`,
    ...(matches.length > 1 ? { projectChoices: matches } : {}),
  } as const;
}
