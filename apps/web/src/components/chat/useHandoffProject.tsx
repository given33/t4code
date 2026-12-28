import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  matchProjectsByRepositoryIdentity,
  type ScopedThreadRef,
} from "@t3tools/contracts/environment";
import type { ThreadHandoffProjectChoice } from "@t3tools/contracts/rpc";
import { useGT } from "gt-react";
import { useState } from "react";

import { useAddProjectTargets } from "~/hooks/useAddProjectTargets";
import { useLogicalProjectEnvironments } from "~/hooks/useLogicalProjectEnvironments";
import { useProject, useProjects, useThreadWorkspace } from "~/state/entities";
import { openAddProjectToMachine } from "../AddProjectToMachineDialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function useHandoffProject(
  threadRef: ScopedThreadRef,
  targetId: EnvironmentId | undefined,
  needsProject: boolean,
  disabled: boolean,
  projectChoices?: ReadonlyArray<ThreadHandoffProjectChoice>,
  options?: {
    readonly requireExplicitSelection?: boolean;
    readonly defaultProjectId?: ProjectId | undefined;
  },
) {
  const gt = useGT();
  const workspace = useThreadWorkspace(threadRef);
  const source = useProject(
    workspace ? { environmentId: threadRef.environmentId, projectId: workspace.projectId } : null,
  );
  const projects = useProjects();
  const cloneTargets = useAddProjectTargets(source, useLogicalProjectEnvironments(source, false));
  const [picked, setPicked] = useState<{ environmentId: EnvironmentId; projectId: ProjectId }>();
  const synced = needsProject
    ? projects.filter((project) => project.environmentId === targetId)
    : [];
  const candidates =
    needsProject && projectChoices
      ? [
          ...projectChoices,
          ...synced.filter((project) => !projectChoices.some(({ id }) => id === project.id)),
        ]
      : synced;
  // Never auto-pick a single local match when the server explicitly required manual selection
  // (for example, an older server that truncated project scanning without returning projectChoices).
  const requireExplicitSelection = options?.requireExplicitSelection === true;
  const rawMatches =
    source?.repositoryIdentity && !projectChoices && !requireExplicitSelection
      ? matchProjectsByRepositoryIdentity(source.repositoryIdentity, synced)
      : [];
  const activeMatches = rawMatches.filter((candidate) => candidate.archivedAt == null);
  const matches = activeMatches.length > 0 ? activeMatches : rawMatches;
  const defaultProject =
    options?.defaultProjectId === undefined
      ? undefined
      : candidates.find((candidate) => candidate.id === options.defaultProjectId);
  const project =
    candidates.find(
      (candidate) => picked?.environmentId === targetId && picked?.projectId === candidate.id,
    ) ??
    defaultProject ??
    (matches.length === 1 ? matches[0] : undefined);

  const clone =
    needsProject &&
    project === undefined &&
    source !== null &&
    cloneTargets.some((target) => target.environmentId === targetId) &&
    targetId !== undefined
      ? (onReady: (projectId: ProjectId) => void) =>
          openAddProjectToMachine({
            projectRef: { projectId: source.id, environmentId: source.environmentId },
            targetEnvironmentId: targetId,
            onReady: (target) => onReady(target.projectId),
          })
      : undefined;

  return {
    projectId: project?.id,
    clone,
    picker:
      needsProject && candidates.length > 0 ? (
        <Select
          value={project?.id ?? null}
          disabled={disabled}
          onValueChange={(projectId) => {
            if (projectId && targetId) setPicked({ environmentId: targetId, projectId });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Choose a project`}>
            <SelectValue>{project?.title ?? gt`Choose a project`}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {candidates.map((candidate) => (
              <SelectItem key={candidate.id} value={candidate.id}>
                {candidate.title} · {candidate.workspaceRoot}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null,
  };
}
