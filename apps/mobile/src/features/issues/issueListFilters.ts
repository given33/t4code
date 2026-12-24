import type { IssueProjectFilter } from "@t3tools/client-runtime/issue-list";
import * as Atom from "effect/reactivity/Atom";

export interface IssueListFilters {
  readonly labels: ReadonlyArray<string>;
  /** Kept with the name the picker showed, so the chip can say who without the candidates. */
  readonly assignee: { readonly login: string; readonly name: string | null } | null;
}

/** Shared by the list and the sheets that search a tracker for a label or person. */
export const issueListFiltersAtom = Atom.make<IssueListFilters>({
  labels: [],
  assignee: null,
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:issues:list-filters"));
/** The picks the listed scopes no longer offer, which a picker still lists so they can be removed. */
export function unofferedIssueFilters(
  filters: IssueListFilters,
  offered: {
    readonly labels: ReadonlyArray<{ readonly name: string }>;
    readonly assignees: ReadonlyArray<{ readonly login: string }>;
  },
): IssueListFilters {
  const login = filters.assignee?.login;
  return {
    labels: filters.labels.filter((name) => !offered.labels.some((label) => label.name === name)),
    assignee: offered.assignees.some((actor) => actor.login === login) ? null : filters.assignee,
  };
}

/** Shared across compact and split issue lists so workspace layout changes keep the selected project. */
export const issueProjectFilterAtom = Atom.make<IssueProjectFilter | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:issues:project-filter"),
);
