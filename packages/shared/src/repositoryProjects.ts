import {
  matchProjectsByRepositoryIdentity,
  type RepositoryIdentityMatchable,
} from "@t3tools/contracts/environment";

/** Projects with this repository. Archived ones count only when no active project has it. */
export function projectsWithRepository<
  TProject extends {
    readonly repositoryIdentity?: RepositoryIdentityMatchable | null | undefined;
    readonly archivedAt?: string | null | undefined;
  },
>(
  projects: ReadonlyArray<TProject>,
  identity: RepositoryIdentityMatchable | null,
): ReadonlyArray<TProject> {
  const matches = matchProjectsByRepositoryIdentity(identity, projects);
  const active = matches.filter((project) => project.archivedAt == null);
  return active.length > 0 ? active : matches;
}
