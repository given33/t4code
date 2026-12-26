import {
  classifyIdentitiesRealm,
  type RepositoryRealmInspectable,
  type T4ProjectRealm,
} from "@t3tools/contracts/t4/realm";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";

export interface RealmGateService {
  readonly extraCompanyHosts: ReadonlyArray<string>;
  readonly extraPersonalHosts: ReadonlyArray<string>;
  readonly projectRealm: (projectId: ProjectId) => Effect.Effect<T4ProjectRealm>;
  readonly classifyIdentity: (
    identity: RepositoryRealmInspectable | null | undefined,
  ) => T4ProjectRealm;
}

export function parseExtraCompanyHosts(raw: string | undefined): ReadonlyArray<string> {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

const defaultRealmGate: RealmGateService = {
  extraCompanyHosts: [],
  extraPersonalHosts: [],
  projectRealm: () => Effect.succeed("personal"),
  classifyIdentity: (identity) => classifyIdentitiesRealm([identity]),
};

export class RealmGate extends Context.Reference<RealmGateService>("t3/t4/realm/RealmGate", {
  defaultValue: () => defaultRealmGate,
}) {}

export const make = Effect.fn("RealmGate.make")(function* (options?: {
  readonly extraCompanyHosts?: ReadonlyArray<string> | undefined;
  readonly extraPersonalHosts?: ReadonlyArray<string> | undefined;
}) {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const configuredCompanyHosts = Option.getOrElse(
    yield* Config.String("T4_COMPANY_GIT_HOSTS").pipe(Config.option),
    () => "",
  );
  const configuredPersonalHosts = Option.getOrElse(
    yield* Config.String("T4_PERSONAL_GIT_HOSTS").pipe(Config.option),
    () => "",
  );
  const extraCompanyHosts =
    options?.extraCompanyHosts ?? parseExtraCompanyHosts(configuredCompanyHosts);
  const extraPersonalHosts =
    options?.extraPersonalHosts ?? parseExtraCompanyHosts(configuredPersonalHosts);

  const classifyIdentity: RealmGateService["classifyIdentity"] = (identity) =>
    classifyIdentitiesRealm([identity], { extraCompanyHosts, extraPersonalHosts });

  const projectRealm: RealmGateService["projectRealm"] = Effect.fn("RealmGate.projectRealm")(
    function* (projectId) {
      const rowResult = yield* Effect.result(projects.get(projectId));
      if (rowResult._tag === "Failure") return "company";
      if (Option.isNone(rowResult.success)) return "local-only";
      const row = rowResult.success.value;
      const folders = [
        ...new Set([row.workspaceRoot, ...row.trackedFolders.map((folder) => folder.path)]),
      ];
      let hasUnavailable = false;
      const identities = yield* Effect.forEach(
        folders,
        (folder) =>
          repositoryIdentities.resolve(folder).pipe(
            Effect.catch(() =>
              Effect.sync(() => {
                hasUnavailable = true;
                return null;
              }),
            ),
          ),
        { concurrency: 4 },
      );
      return classifyIdentitiesRealm(identities, {
        hasUnavailable,
        extraCompanyHosts,
        extraPersonalHosts,
      });
    },
  );

  return {
    extraCompanyHosts,
    extraPersonalHosts,
    projectRealm,
    classifyIdentity,
  } satisfies RealmGateService;
});

export const layer = Layer.effect(RealmGate, make());
