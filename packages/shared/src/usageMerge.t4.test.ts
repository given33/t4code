import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  USAGE_CONTRACT_VERSION,
  type UsageBucket,
  type UsageDay,
  type UsageProviderKind,
  type UsageSummary,
} from "@t3tools/contracts/usage";
import { describe, expect, it } from "vite-plus/test";

import { mergeUsage, type EnvironmentUsage } from "./usageMerge.ts";

function bucket(overrides: Partial<UsageBucket> = {}): UsageBucket {
  return {
    day: "2026-08-07" as UsageDay,
    provider: "claude",
    model: "claude-fable-5",
    totals: {
      uncachedInputTokens: 100,
      cachedInputTokens: 1000,
      cacheCreationTokens: 10,
      outputTokens: 50,
      reasoningTokens: 0,
    },
    costUsd: 10,
    cacheSavingsUsd: 2,
    costSource: "modelPriced",
    records: 5,
    unpricedRecords: 0,
    sessions: 1,
    ...overrides,
  };
}

function summary(
  buckets: readonly UsageBucket[],
  sources: readonly {
    provider: UsageProviderKind;
    hostId: string;
    homePath: string;
    volumeId?: string;
    physicalSourceId?: string;
    distinctSessions?: number;
  }[],
  contractVersion: number = USAGE_CONTRACT_VERSION,
): UsageSummary {
  return {
    contractVersion,
    readAt: "2026-08-07T00:00:00.000Z",
    timeZone: "UTC",
    sinceDay: "2026-08-01" as UsageDay,
    untilDay: "2026-08-31" as UsageDay,
    buckets,
    sources: sources.map((source) => ({
      fingerprint: {
        hostId: source.hostId,
        provider: source.provider,
        resolvedHomePath: source.homePath,
        volumeId: source.volumeId ?? `vol-${source.hostId}`,
        ...(source.physicalSourceId === undefined
          ? {}
          : { physicalSourceId: source.physicalSourceId }),
      },
      status: "ok" as const,
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: source.distinctSessions ?? 1,
      message: null,
    })),
    pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 10 },
    scanDurationMs: 1,
  };
}

function environment(id: string, usageSummary: UsageSummary, label = id): EnvironmentUsage {
  return { environmentId: id as EnvironmentId, label, summary: usageSummary };
}

describe("mergeUsage (T4)", () => {
  it("totals projects per environment from owned sources only", () => {
    const shared = { provider: "claude" as const, hostId: "mac", homePath: "/claude" };
    const codex = { provider: "codex" as const, hostId: "mac", homePath: "/codex" };
    const halfTotals = {
      uncachedInputTokens: 50,
      cachedInputTokens: 500,
      cacheCreationTokens: 5,
      outputTokens: 25,
      reasoningTokens: 0,
    };
    const projectRow = (
      provider: UsageProviderKind,
      sourcePath: string,
      costUsd: number,
      projectId?: string,
      totals = halfTotals,
    ) => ({
      ...(projectId === undefined ? {} : { projectId: projectId as ProjectId }),
      provider,
      sourcePath,
      totals,
      costUsd,
      records: 1,
      unpricedRecords: 0,
    });
    const withProjects = (
      usageSummary: UsageSummary,
      projectTotals: UsageSummary["projectTotals"],
      projects: UsageSummary["projects"] = [{ projectId: "p1" as ProjectId, title: "App" }],
    ): UsageSummary => ({
      ...usageSummary,
      projectTotals,
      projects,
    });
    const merged = mergeUsage(
      [
        environment(
          "env-a",
          withProjects(summary([bucket({ sourcePath: "/claude", costUsd: 10 })], [shared]), [
            projectRow("claude", "/claude", 6, "p1"),
            projectRow("claude", "/claude", 4),
          ]),
          "MacBook",
        ),
        environment(
          "env-b",
          withProjects(
            summary(
              [
                bucket({ sourcePath: "/claude", costUsd: 10 }),
                bucket({ provider: "codex", sourcePath: "/codex", costUsd: 5 }),
              ],
              [shared, codex],
            ),
            [
              projectRow("claude", "/claude", 10, "p1", bucket().totals),
              projectRow("codex", "/codex", 3, "p1"),
              projectRow("codex", "/codex", 2, "p2"),
            ],
            [
              { projectId: "p1" as ProjectId, title: "App" },
              { projectId: "p2" as ProjectId, title: "App" },
            ],
          ),
          "MacBook",
        ),
        environment(
          "env-legacy",
          summary(
            [bucket({ provider: "grok", sourcePath: "/grok", costUsd: 7 })],
            [{ provider: "grok" as const, hostId: "legacy", homePath: "/grok" }],
          ),
          "Linux",
        ),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.costUsd).toBe(22);
    expect(merged.projects.reduce((sum, project) => sum + project.costUsd, 0)).toBe(merged.costUsd);
    expect(merged.projects.reduce((sum, project) => sum + project.totalTokens, 0)).toBe(
      merged.totalTokens,
    );
    expect(
      merged.projects.map((project) =>
        project.kind === "none"
          ? ["none", project.costUsd]
          : [project.environmentLabel, project.title, project.duplicateTitleId, project.costUsd],
      ),
    ).toEqual([
      ["none", 11],
      ["MacBook \u00b7 env-a", "App", null, 6],
      ["MacBook \u00b7 env-b", "App", "p1", 3],
      ["MacBook \u00b7 env-b", "App", "p2", 2],
    ]);
  });

  it("puts supplemental buckets from a newer partial scan into No project", () => {
    const shared = { provider: "claude" as const, hostId: "mac", homePath: "/claude" };
    const day1 = bucket({ day: "2026-08-06" as UsageDay, sourcePath: "/claude", costUsd: 10 });
    const day2 = bucket({ day: "2026-08-07" as UsageDay, sourcePath: "/claude", costUsd: 5 });
    const partialBase = summary([day1, day2], [shared]);
    const merged = mergeUsage(
      [
        environment("env-a", {
          ...summary([day1], [shared]),
          readAt: "2026-08-07T00:00:00.000Z",
          projectTotals: [
            {
              projectId: "p1" as ProjectId,
              provider: "claude",
              sourcePath: "/claude",
              totals: day1.totals,
              costUsd: 10,
              records: day1.records,
              unpricedRecords: 0,
            },
          ],
          projects: [{ projectId: "p1" as ProjectId, title: "App" }],
        }),
        environment("env-b", {
          ...partialBase,
          readAt: "2026-08-07T01:00:00.000Z",
          sources: partialBase.sources.map((source) => ({ ...source, status: "partial" as const })),
          projectTotals: [
            {
              projectId: "p2" as ProjectId,
              provider: "claude",
              sourcePath: "/claude",
              totals: day2.totals,
              costUsd: 5,
              records: day2.records,
              unpricedRecords: 0,
            },
          ],
          projects: [{ projectId: "p2" as ProjectId, title: "Other" }],
        }),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.costUsd).toBe(15);
    expect(merged.projects.map((p) => [p.kind === "none" ? "none" : p.title, p.costUsd])).toEqual([
      ["App", 10],
      ["none", 5],
    ]);
  });

  it("aggregates per-environment totals and shares while deduplicating shared sources", () => {
    const merged = mergeUsage(
      [
        environment(
          "env-work",
          summary(
            [
              bucket({
                day: "2026-08-06" as UsageDay,
                costUsd: 6,
                totals: {
                  uncachedInputTokens: 600,
                  cachedInputTokens: 0,
                  cacheCreationTokens: 0,
                  outputTokens: 0,
                  reasoningTokens: 0,
                },
                records: 6,
              }),
            ],
            [
              {
                provider: "claude",
                hostId: "work",
                homePath: "/work/.claude",
                distinctSessions: 4,
              },
            ],
          ),
          "Work",
        ),
        environment(
          "env-home",
          summary(
            [
              bucket({
                day: "2026-08-06" as UsageDay,
                costUsd: 4,
                totals: {
                  uncachedInputTokens: 400,
                  cachedInputTokens: 0,
                  cacheCreationTokens: 0,
                  outputTokens: 0,
                  reasoningTokens: 0,
                },
                records: 4,
              }),
            ],
            [
              {
                provider: "claude",
                hostId: "home",
                homePath: "/home/.claude",
                distinctSessions: 2,
              },
            ],
          ),
          "Home",
        ),
        environment("env-idle", summary([], []), "Idle"),
      ],
      USAGE_CONTRACT_VERSION,
    );

    expect(merged.environments).toEqual([
      {
        environmentId: "env-work",
        label: "Work",
        costUsd: 6,
        totalTokens: 600,
        records: 6,
        unpricedRecords: 0,
        sessions: 4,
        costShare: 0.6,
        tokenShare: 0.6,
      },
      {
        environmentId: "env-home",
        label: "Home",
        costUsd: 4,
        totalTokens: 400,
        records: 4,
        unpricedRecords: 0,
        sessions: 2,
        costShare: 0.4,
        tokenShare: 0.4,
      },
    ]);
  });
});
