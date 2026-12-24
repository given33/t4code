import { IsoDateTime, type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as GitManager from "../git/GitManager.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as TerminalManager from "../terminal/Manager.ts";

/** Projects and thread shells a T4 service reads but never writes. */
export const layerProjectsAndThreads = (
  projects: ReadonlyMap<ProjectId, Project>,
  threads: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
) =>
  Layer.mergeAll(
    Layer.mock(ProjectService)({
      getById: (projectId) => Effect.succeed(Option.fromNullishOr(projects.get(projectId))),
      snapshot: Effect.succeed({
        snapshotSequence: 1,
        projects: [...projects.values()],
        updatedAt: IsoDateTime.make("2026-11-27T00:00:00.000Z"),
      } as never),
    }),
    Layer.mock(OrchestratorV2)({
      getThreadShell: (threadId) => Effect.succeed(threads.get(threadId) ?? null),
    }),
  );

/** Services the active-wait wiring declares but its tests never reach. */
export const layerUnusedSecretsAndProjects = Layer.merge(
  Layer.mock(ServerSecretStore.ServerSecretStore)({}),
  Layer.mock(ProjectService)({}),
);

/** A git status cache and terminal list with nothing to report. */
export const layerQuietGitAndTerminals = Layer.merge(
  Layer.mock(GitManager.GitManager)({
    invalidateStatus: () => Effect.void,
  }),
  Layer.mock(TerminalManager.TerminalManager)({
    listMetadata: Effect.succeed([]),
  }),
);

/** Every project resolves to one GitHub repository checked out at `workspaceRoot`. */
export const layerAddressedGitHubProject = (input: {
  readonly workspaceRoot: string;
  readonly owner: string;
  readonly name: string;
}) =>
  Layer.mock(PullRequestService.PullRequestService)({
    pollsChecks: () => false,
    addressedProject: (projectId: ProjectId) =>
      Effect.succeed({
        projectId,
        workspaceRoot: input.workspaceRoot,
        repositoryIdentity: {
          provider: "github",
          canonicalKey: `github.com/${input.owner}/${input.name}`,
          displayName: `${input.owner}/${input.name}`,
          owner: input.owner,
          name: input.name,
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: `https://github.com/${input.owner}/${input.name}.git`,
          },
        },
      } as never),
  });
