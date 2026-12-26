import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { Project } from "@t3tools/contracts/project";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";
import * as GitManager from "../git/GitManager.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as TerminalManager from "../terminal/Manager.ts";

const base = makeMcpTestBaseLayer({ name: "t4-services" });
const pullRequests = Layer.effect(
  PullRequestService.PullRequestService,
  Effect.map(makePullRequestServiceHarness({ providers: [] }), (harness) => harness.service),
);

/** Projects and thread shells a T4 service reads but never writes. */
export const layerProjectsAndThreads = (
  projects: ReadonlyMap<ProjectId, Project>,
  threads: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>,
) =>
  Layer.mergeAll(
    Layer.effect(
      ProjectService,
      Effect.map(
        makePullRequestServiceHarness({ providers: [], projects: [...projects.values()] }),
        (harness) => harness.projectService,
      ),
    ),
    Layer.effect(
      OrchestratorV2,
      Effect.map(OrchestratorV2, (real) =>
        OrchestratorV2.of({
          ...real,
          getThreadShell: (threadId) => Effect.succeed(threads.get(threadId) ?? null),
        }),
      ),
    ).pipe(Layer.provide(base)),
  );

export const layerQuietGitAndTerminals = Layer.merge(
  GitManager.layer.pipe(Layer.provide(pullRequests)),
  Layer.effect(TerminalManager.TerminalManager, TerminalManager.TerminalManager),
).pipe(Layer.provide(base));

/** Every project resolves to one GitHub repository checked out at `workspaceRoot`. */
export const layerAddressedGitHubProject = (input: {
  readonly workspaceRoot: string;
  readonly owner: string;
  readonly name: string;
}) =>
  Layer.effect(
    PullRequestService.PullRequestService,
    Effect.map(PullRequestService.PullRequestService, (real) =>
      PullRequestService.PullRequestService.of({
        ...real,
        pollsChecks: () => false,
        addressedProject: (projectId: ProjectId) =>
          Effect.succeed({
            id: projectId,
            title: input.name,
            workspaceRoot: input.workspaceRoot,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-11-27T00:00:00.000Z",
            updatedAt: "2026-11-27T00:00:00.000Z",
            repositoryIdentity: {
              provider: SourceControlProviderKind.make("github"),
              canonicalKey: `github.com/${input.owner}/${input.name}`,
              displayName: `${input.owner}/${input.name}`,
              owner: input.owner,
              name: input.name,
              locator: {
                source: "git-remote" as const,
                remoteName: "origin",
                remoteUrl: `https://github.com/${input.owner}/${input.name}.git`,
              },
            },
          }),
      }),
    ),
  ).pipe(Layer.provide(pullRequests));
