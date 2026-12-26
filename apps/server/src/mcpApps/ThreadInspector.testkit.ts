import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

const base = makeMcpTestBaseLayer({ name: "thread-inspector" });

type ThreadRecordsRead =
  ThreadManagementService.ThreadManagementService["Service"]["getThreadRecords"];
type LiveRuntimeRead = ProviderSessionManager.ProviderSessionManagerV2["Service"]["get"];
type ProjectRead = ProjectService.ProjectService["Service"]["getById"];
type ProvidersRead = ProviderRegistry.ProviderRegistry["Service"]["getProviders"];

/** The thread records the inspector reads; it never writes them. */
export const layerThreadRecords = (getThreadRecords: ThreadRecordsRead) =>
  Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
      ThreadManagementService.ThreadManagementService.of({ ...real, getThreadRecords }),
    ),
  ).pipe(Layer.provide(base));

/** The live provider runtime, or none once the session is idle. */
export const layerLiveRuntime = (get: LiveRuntimeRead) =>
  Layer.effect(
    ProviderSessionManager.ProviderSessionManagerV2,
    Effect.map(ProviderSessionManager.ProviderSessionManagerV2, (real) =>
      ProviderSessionManager.ProviderSessionManagerV2.of({ ...real, get }),
    ),
  ).pipe(Layer.provide(base));

export const layerProjectLookup = (getById: ProjectRead) =>
  Layer.effect(
    ProjectService.ProjectService,
    Effect.map(ProjectService.ProjectService, (real) =>
      ProjectService.ProjectService.of({ ...real, getById }),
    ),
  ).pipe(Layer.provide(base));

export const layerProviders = (getProviders: ProvidersRead) =>
  Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.map(ProviderRegistry.ProviderRegistry, (real) =>
      ProviderRegistry.ProviderRegistry.of({ ...real, getProviders }),
    ),
  ).pipe(Layer.provide(base));
