import {
  matchProjectsByRepositoryIdentity,
  type RepositoryIdentityMatchable,
} from "@t3tools/contracts/environment";

/** Prefer active clones over archived ones, then the same fork over a shared upstream. */
export function projectsWithRepository<
  TProject extends {
    readonly repositoryIdentity?: RepositoryIdentityMatchable | null | undefined;
    readonly archivedAt?: string | null | undefined;
  },
>(
  projects: ReadonlyArray<TProject>,
  identity: RepositoryIdentityMatchable | null,
): ReadonlyArray<TProject> {
  const active = projects.filter((project) => project.archivedAt == null);
  const activeMatches = matchProjectsByRepositoryIdentity(identity, active);
  return activeMatches.length > 0
    ? activeMatches
    : matchProjectsByRepositoryIdentity(identity, projects);
}
