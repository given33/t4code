import * as Layer from "effect/Layer";

import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

type ThreadRecordsRead =
  ThreadManagementService.ThreadManagementService["Service"]["getThreadRecords"];
type LiveRuntimeRead = ProviderSessionManager.ProviderSessionManagerV2["Service"]["get"];
type ProjectRead = ProjectService.ProjectService["Service"]["getById"];
type ProvidersRead = ProviderRegistry.ProviderRegistry["Service"]["getProviders"];

/** The thread records the inspector reads; it never writes them. */
export const layerThreadRecords = (getThreadRecords: ThreadRecordsRead) =>
  Layer.mock(ThreadManagementService.ThreadManagementService)({ getThreadRecords });

/** The live provider runtime, or none once the session is idle. */
export const layerLiveRuntime = (get: LiveRuntimeRead) =>
  Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({ get });

export const layerProjectLookup = (getById: ProjectRead) =>
  Layer.mock(ProjectService.ProjectService)({ getById });

export const layerProviders = (getProviders: ProvidersRead) =>
  Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders });
