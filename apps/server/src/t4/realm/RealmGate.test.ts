import { expect, it } from "@effect/vitest";
import { classifyIdentitiesRealm, isDirectPeerTransport } from "@t3tools/contracts/t4/realm";
import {
  matchProjectsByRepositoryIdentity,
  repositoryIdentityKeysOf,
} from "@t3tools/contracts/environment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as RealmGate from "./RealmGate.ts";

const makeProjectRow = (
  projectId: string,
  workspaceRoot: string,
  trackedFolders: ReadonlyArray<{ readonly path: string; readonly name: string }> = [],
): ProjectStore.ProjectRow => ({
  projectId: ProjectId.make(projectId),
  title: projectId,
  hasCustomTitle: false,
  workspaceRoot,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [...trackedFolders],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-12-21T00:00:00.000Z",
  updatedAt: "2026-12-21T00:00:00.000Z",
  deletedAt: null,
});

it("prefers exact origin grouping key before falling back to full remote-set intersection", () => {
  const workFork = {
    canonicalKey: "github.com/pingdotgg/t3code",
    origin: { canonicalKey: "github.com/imetn/t4code" },
  };
  const homeFork = {
    id: "home-t4",
    repositoryIdentity: {
      canonicalKey: "github.com/pingdotgg/t3code",
      origin: { canonicalKey: "github.com/imetn/t4code" },
    },
  };
  const homeVanilla = {
    id: "home-t3",
    repositoryIdentity: {
      canonicalKey: "github.com/pingdotgg/t3code",
    },
  };
  const us4CustomRemote = {
    id: "us4-t4",
    repositoryIdentity: {
      canonicalKey: "github.com/pingdotgg/t3code",
      remoteKeys: ["github.com/imetn/t4code"],
    },
  };

  // Tier 1: exact origin key wins even when another checkout of upstream exists on the same machine.
  expect(matchProjectsByRepositoryIdentity(workFork, [homeVanilla, homeFork])).toEqual([homeFork]);

  // Tier 2: when no project shares the primary grouping key, remote-set overlap matches seamlessly.
  expect(matchProjectsByRepositoryIdentity(workFork, [us4CustomRemote])).toEqual([us4CustomRemote]);
  expect(repositoryIdentityKeysOf(us4CustomRemote.repositoryIdentity)).toEqual([
    "github.com/pingdotgg/t3code",
    "github.com/imetn/t4code",
  ]);
});

it("classifies repository realms and direct peer transports fail-closed", () => {
  expect(
    classifyIdentitiesRealm([
      {
        canonicalKey: "github.com/pingdotgg/t3code",
        origin: { canonicalKey: "github.com/imetn/t4code" },
      },
    ]),
  ).toBe("personal");

  expect(
    classifyIdentitiesRealm(
      [
        null,
        {
          canonicalKey: "git.acme-corp.internal/platform/knowledge-service",
          remoteKeys: ["git.acme-corp.internal/platform/know-chat"],
        },
      ],
      { extraCompanyHosts: ["acme-corp.internal"] },
    ),
  ).toBe("company");

  // Company taint wins even inside a mixed multi-repo umbrella project or when one probe failed.
  expect(
    classifyIdentitiesRealm(
      [
        { canonicalKey: "github.com/imetn/t4code" },
        { canonicalKey: "gitlab.corp.example/team/internal-service" },
      ],
      { hasUnavailable: true },
    ),
  ).toBe("company");

  // Unavailable git probes fail closed to company so transient probe errors never leak into relay.
  expect(
    classifyIdentitiesRealm([{ canonicalKey: "github.com/imetn/t4code" }], {
      hasUnavailable: true,
    }),
  ).toBe("company");
  expect(classifyIdentitiesRealm([null])).toBe("local-only");
  // Unknown non-public domains fail closed to company.
  expect(classifyIdentitiesRealm([{ canonicalKey: "git.corp.example/team/app" }])).toBe("company");
  // Private/LAN/tailnet hosts remain local-only unless explicitly listed as personal.
  expect(classifyIdentitiesRealm([{ canonicalKey: "192.168.1.10/home/repo" }])).toBe("local-only");
  expect(classifyIdentitiesRealm([{ canonicalKey: "gitea.home.local/me/notes" }])).toBe(
    "local-only",
  );
  expect(classifyIdentitiesRealm([{ canonicalKey: "box.tailnet.ts.net/me/repo" }])).toBe(
    "local-only",
  );
  expect(
    classifyIdentitiesRealm([{ canonicalKey: "git.personal.example/me/app" }], {
      extraPersonalHosts: ["git.personal.example"],
    }),
  ).toBe("personal");

  expect(isDirectPeerTransport("tailscale-direct")).toBe(true);
  expect(isDirectPeerTransport("tailscale-relay")).toBe(false);
  expect(isDirectPeerTransport("tailscale")).toBe(false);
  expect(isDirectPeerTransport("lan")).toBe(true);
  expect(isDirectPeerTransport("loopback")).toBe(true);
  expect(isDirectPeerTransport("cloudflare-tunnel")).toBe(false);
  expect(isDirectPeerTransport("public")).toBe(false);
  expect(isDirectPeerTransport(null)).toBe(false);
});

it.effect(
  "scans trackedFolders so umbrella folders containing company repos classify as company",
  () =>
    Effect.gen(function* () {
      const rows = new Map<string, ProjectStore.ProjectRow>([
        [
          "office-umbrella",
          makeProjectRow("office-umbrella", "/work/OfficeWork", [
            { path: "/work/OfficeWork/Knowledge-Service", name: "Knowledge-Service" },
            { path: "/work/OfficeWork/docs", name: "docs" },
          ]),
        ],
        ["t4-personal", makeProjectRow("t4-personal", "/work/t4code")],
        ["scratch", makeProjectRow("scratch", "/work/scratch")],
      ]);

      const gate = yield* RealmGate.make({ extraCompanyHosts: ["acme-corp.internal"] }).pipe(
        Effect.provideService(ProjectStore.ProjectStoreV2, {
          apply: () => Effect.void,
          get: (id) => Effect.succeed(Option.fromUndefinedOr(rows.get(id))),
          getShell: () => Effect.succeedNone,
          list: () => Effect.succeed([...rows.values()]),
          listShells: () => Effect.succeed([]),
          listProviderSessionProjects: () => Effect.succeed([]),
          findActiveByWorkspaceRoot: () => Effect.succeedNone,
        }),
        Effect.provideService(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: (cwd) => {
            if (cwd === "/work/OfficeWork/Knowledge-Service") {
              return Effect.succeed({
                canonicalKey: "git.acme-corp.internal/platform/knowledge-service",
                locator: {
                  source: "git-remote",
                  remoteName: "origin",
                  remoteUrl: "git@git.acme-corp.internal:platform/knowledge-service.git",
                },
                remoteKeys: ["git.acme-corp.internal/platform/know-chat"],
              });
            }
            if (cwd === "/work/t4code") {
              return Effect.succeed({
                canonicalKey: "github.com/pingdotgg/t3code",
                locator: {
                  source: "git-remote",
                  remoteName: "upstream",
                  remoteUrl: "https://github.com/pingdotgg/t3code.git",
                },
                origin: {
                  canonicalKey: "github.com/imetn/t4code",
                  remoteUrl: "https://github.com/imetn/t4code.git",
                },
              });
            }
            return Effect.succeed(null);
          },
        }),
      );

      expect(yield* gate.projectRealm(ProjectId.make("office-umbrella"))).toBe("company");
      expect(yield* gate.projectRealm(ProjectId.make("t4-personal"))).toBe("personal");
      expect(yield* gate.projectRealm(ProjectId.make("scratch"))).toBe("local-only");
    }),
);
