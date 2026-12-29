import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { T4Bot } from "@t3tools/contracts/t4/bot";
import { describe, expect, it } from "vite-plus/test";

import {
  matchComposerBotItems,
  matchComposerEnvironmentItems,
  matchComposerProjectItems,
  matchComposerThreadItems,
  type ComposerProjectCandidate,
  type ComposerThreadCandidate,
} from "./composerThreadItems.ts";
import { settleComposerSearch } from "./composerEditor/triggerContinuation.ts";
import { makeThreadOpenLedger } from "./state/threadSearch.ts";

const environmentId = EnvironmentId.make("env-composer");

it("references projects by their host folder, leaving out other machines, archives and scratch", () => {
  const project: ComposerProjectCandidate = {
    id: ProjectId.make("common"),
    environmentId,
    title: "Common library",
    workspaceRoot: "/work/Shared code",
  };
  const projects = [
    project,
    { ...project, id: ProjectId.make("remote"), environmentId: EnvironmentId.make("other") },
    { ...project, id: ProjectId.make("archived"), archivedAt: "2026-10-01T00:00:00.000Z" },
    { ...project, id: ProjectId.make("scratch"), isScratch: true as const },
  ];
  const expected = [
    {
      id: "project:env-composer:common",
      type: "path",
      path: "/work/Shared code",
      label: "Common library",
      description: "/work/Shared code",
    },
  ];
  expect(matchComposerProjectItems({ projects, environmentId, query: " COMMON " })).toEqual(
    expected,
  );
  expect(matchComposerProjectItems({ projects, environmentId, query: "shared" })).toEqual(expected);
  expect(matchComposerProjectItems({ projects, environmentId, query: "" })).toEqual([]);
  expect(matchComposerProjectItems({ projects, environmentId, query: "missing" })).toEqual([]);

  const crowded = [
    ...["web-a", "web-b", "web-c", "web-d", "web-e"].map((name) => ({
      ...project,
      id: ProjectId.make(name),
      title: name,
      workspaceRoot: `/work/${name}`,
    })),
    { ...project, id: ProjectId.make("web"), title: "Web", workspaceRoot: "/work/site" },
    { ...project, id: ProjectId.make("folder"), title: "Site", workspaceRoot: "/work/web" },
  ];
  expect(
    matchComposerProjectItems({ projects: crowded, environmentId, query: "web" }).map(
      (item) => item.label,
    ),
  ).toEqual(["Web", "Site", "web-a", "web-b", "web-c"]);
});

it("matches a project's folder name, not the parent folders every project shares", () => {
  const project: ComposerProjectCandidate = {
    id: ProjectId.make("app"),
    environmentId,
    title: "App",
    workspaceRoot: "/Users/me/code/web-app/",
  };
  const windowsProject = {
    ...project,
    id: ProjectId.make("tools"),
    title: "Tools",
    workspaceRoot: "C:\\Users\\me\\code\\Build tools",
  };
  const projects = [project, windowsProject];
  for (const query of ["use", "users", "code", "/me/"]) {
    expect(matchComposerProjectItems({ projects, environmentId, query })).toEqual([]);
  }
  expect(
    matchComposerProjectItems({ projects, environmentId, query: "web-app" }).map(
      (item) => item.label,
    ),
  ).toEqual(["App"]);
  expect(
    matchComposerProjectItems({ projects, environmentId, query: "build" }).map(
      (item) => item.label,
    ),
  ).toEqual(["Tools"]);
});

function shell(
  id: string,
  title: string,
  overrides: Partial<ComposerThreadCandidate> = {},
): ComposerThreadCandidate {
  return {
    environmentId,
    id: ThreadId.make(id),
    title,
    branch: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    latestUserMessageAt: null,
    opens: null,
    archivedAt: null,
    lineage: { rootThreadId: ThreadId.make(id), parentThreadId: null, relationshipToParent: null },
    ...overrides,
  };
}

it("ranks thread mentions like the palette and leaves out subagent, remote-delegate, and departed threads", () => {
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("newer-mid-word", "Remodel the settings page", {
        updatedAt: "2026-10-20T00:00:00.000Z",
      }),
      shell("word", "Fix model picker"),
      shell("subagent", "Model review", {
        lineage: {
          rootThreadId: ThreadId.make("word"),
          parentThreadId: ThreadId.make("word"),
          relationshipToParent: "subagent",
        },
      }),
      shell("remote-delegate", "Model task", {
        delegatedFrom: {
          environmentId: EnvironmentId.make("env-parent"),
          threadId: ThreadId.make("parent"),
          title: "Model task",
        },
      }),
      shell("departed", "Model handoff", {
        handoff: {
          handoffId: "h-1",
          state: "departed",
          environmentId: EnvironmentId.make("env-dest"),
          label: "Dest",
          threadId: ThreadId.make("dest"),
        },
      }),
      shell("other-environment", "Model docs", { environmentId: EnvironmentId.make("env-other") }),
    ],
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    query: "model",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map((item) => item.thread.threadId)).toEqual(["word", "newer-mid-word"]);
});

it("offers the composer thread's own used side chats, but not other threads' side chats", () => {
  const sideChatOf = (parent: string) => ({
    rootThreadId: ThreadId.make(parent),
    parentThreadId: ThreadId.make(parent),
    relationshipToParent: "fork" as const,
    sideChat: true,
  });
  const latestUserMessageAt = "2026-10-22T00:00:00.000Z";
  const items = matchComposerThreadItems({
    shells: [
      shell("mine", "Why is the build slow?", { lineage: sideChatOf("main"), latestUserMessageAt }),
      shell("unused", "Slow side chat", { lineage: sideChatOf("main") }),
      shell("theirs", "Why is the test slow?", {
        lineage: sideChatOf("other"),
        latestUserMessageAt,
      }),
    ],
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: ThreadId.make("main"),
    query: "slow",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map(({ thread, description }) => ({ id: thread.threadId, description }))).toEqual([
    { id: "mine", description: "Side chat" },
  ]);
});

it("also offers threads on linked machines, naming the machine, but no other machine's", () => {
  const vps = EnvironmentId.make("env-vps");
  const items = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("here", "Deploy script"),
      shell("there", "Deploy script", { environmentId: vps }),
      shell("unlinked", "Deploy notes", { environmentId: EnvironmentId.make("env-unlinked") }),
    ],
    environmentId,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: null,
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(items.map(({ thread, label, description }) => ({ thread, label, description }))).toEqual([
    { thread: { environmentId, threadId: "here" }, label: "Deploy script", description: "Thread" },
    {
      thread: { environmentId: vps, threadId: "there" },
      label: "Deploy script",
      description: "Thread on Hetzner VPS",
    },
  ]);

  const sameIdItems = matchComposerThreadItems({
    threadOpens: makeThreadOpenLedger(),
    shells: [
      shell("same", "Deploy script"),
      shell("same", "Deploy script", { environmentId: vps }),
    ],
    environmentId,
    linkedEnvironments: new Map([[vps, "Hetzner VPS"]]),
    excludeThreadId: ThreadId.make("same"),
    query: "deploy",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
  });
  expect(sameIdItems.map(({ thread, description }) => ({ thread, description }))).toEqual([
    {
      thread: { environmentId: vps, threadId: "same" },
      description: "Thread on Hetzner VPS",
    },
  ]);
});

it("offers a thread found by a typo only when no other result holds the typed text", () => {
  const offered = (query: string, others: ReadonlyArray<{ label: string; path?: string }>) => {
    const threads = matchComposerThreadItems({
      threadOpens: makeThreadOpenLedger(),
      shells: [shell("attract", "Trial attract demos"), shell("remodel", "Remodel settings")],
      environmentId,
      linkedEnvironments: new Map(),
      excludeThreadId: null,
      query,
      now: Date.parse("2026-10-23T00:00:00.000Z"),
    });
    return settleComposerSearch({
      trigger: { kind: "path", query, rangeStart: 0, rangeEnd: query.length + 1 },
      results: [...threads, ...others],
      isPending: false,
    }).items.map((item) => item.label);
  };
  const file = { label: "index.ts", path: "src/astra/index.ts" };
  const unrelated = { label: "aStreamReader.ts", path: "src/aStreamReader.ts" };
  expect(offered("astra", [file])).toEqual(["index.ts"]);
  expect(offered("astra", [unrelated])).toEqual(["Trial attract demos", "aStreamReader.ts"]);
  // The typo pass also finds text inside a word, which is a real match.
  expect(offered("model", [{ label: "model.ts" }])).toEqual(["Remodel settings", "model.ts"]);
});

describe("matchComposerEnvironmentItems", () => {
  const environments = [
    { environmentId: EnvironmentId.make("env-here"), label: "Laptop", machine: "laptop" },
    { environmentId: EnvironmentId.make("env-vps"), label: "Hetzner VPS", machine: "cloud" },
    { environmentId: EnvironmentId.make("env-mini"), label: "Mac mini", machine: "mac-mini" },
  ] as const;

  it("matches machine names typed in a different Unicode normalization form", () => {
    const match = (label: string, query: string) =>
      matchComposerEnvironmentItems({
        environments: [{ environmentId: EnvironmentId.make("env-cafe"), label, machine: "server" }],
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query,
      }).map((item) => item.label);
    expect(match("Caf\u00e9", "cafe\u0301")).toEqual(["Caf\u00e9"]);
    expect(match("Cafe\u0301", "caf\u00e9")).toEqual(["Cafe\u0301"]);
    expect(match("J\u030c", "j\u030c")).toEqual(["J\u030c"]);
  });

  it("offers the other machines matching the query, never the composer's own", () => {
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "  vps ",
      }),
    ).toEqual([
      {
        id: "environment:env-vps",
        type: "environment",
        environmentId: "env-vps",
        machine: "cloud",
        label: "Hetzner VPS",
        description: "Machine",
      },
    ]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "lap",
      }),
    ).toEqual([]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "",
      }),
    ).toEqual([]);
    const labelsFor = (label: string, query: string) =>
      matchComposerEnvironmentItems({
        environments: [
          { environmentId: EnvironmentId.make("env-other"), label, machine: "laptop" },
        ],
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query,
      }).map((item) => item.label);
    expect(labelsFor("Ada’s MacBook Pro", "ada's")).toEqual(["Ada’s MacBook Pro"]);
    expect(labelsFor("Café Mac", "cafe")).toEqual(["Café Mac"]);
  });

  it("offers machines the composer's environment links to that this client is not paired with", () => {
    expect(
      matchComposerEnvironmentItems({
        environments: [],
        linkedEnvironments: new Map([
          [EnvironmentId.make("env-here"), "Laptop"],
          [EnvironmentId.make("env-build"), "buildbox"],
        ]),
        environmentId: EnvironmentId.make("env-here"),
        query: "build",
      }),
    ).toEqual([
      {
        id: "environment:env-build",
        type: "environment",
        environmentId: "env-build",
        machine: "server",
        label: "buildbox",
        description: "Machine",
      },
    ]);
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map([[EnvironmentId.make("env-vps"), "Hetzner VPS"]]),
        environmentId: EnvironmentId.make("env-here"),
        query: "vps",
      }).map((item) => item.machine),
    ).toEqual(["cloud"]);
  });

  it("supports always, search-only, and off visibility modes for bare and searched queries", () => {
    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "",
        mode: "always",
      }).map((item) => item.label),
    ).toEqual(["Hetzner VPS", "Mac mini"]);

    expect(
      matchComposerEnvironmentItems({
        environments,
        linkedEnvironments: new Map(),
        environmentId: EnvironmentId.make("env-here"),
        query: "vps",
        mode: "off",
      }),
    ).toEqual([]);
  });
});

it("lists recent active threads on bare @ when mode is always, and hides all when off", () => {
  const shells = [
    shell("older", "Older thread", {
      updatedAt: "2026-10-20T00:00:00.000Z",
      latestUserMessageAt: "2026-10-20T00:00:00.000Z",
    }),
    shell("newest", "Newest thread", {
      updatedAt: "2026-10-22T12:00:00.000Z",
      latestUserMessageAt: "2026-10-22T12:00:00.000Z",
    }),
    shell("middle", "Middle thread", {
      updatedAt: "2026-10-21T00:00:00.000Z",
      latestUserMessageAt: "2026-10-21T00:00:00.000Z",
    }),
  ];
  const bare = matchComposerThreadItems({
    shells,
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    query: "",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
    mode: "always",
  });
  expect(bare.map((item) => item.thread.threadId)).toEqual(["newest", "middle", "older"]);

  const disabled = matchComposerThreadItems({
    shells,
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    query: "newest",
    now: Date.parse("2026-10-23T00:00:00.000Z"),
    mode: "off",
  });
  expect(disabled).toEqual([]);
});

it("prefers current-machine threads over linked machines and sorts matches newest first", () => {
  const home = EnvironmentId.make("env-home");
  const now = Date.parse("2026-10-23T12:00:00.000Z");

  const crossMachine = matchComposerThreadItems({
    shells: [
      shell("home-thread", "t4code | 开发新功能", {
        environmentId: home,
        updatedAt: "2026-10-23T11:00:00.000Z",
        latestUserMessageAt: "2026-10-23T11:00:00.000Z",
        opens: { openedAt: now - 60_000, score: 50, picks: [] },
      }),
      shell("work-thread", "T4 Code | 开发新功能", {
        environmentId,
        updatedAt: "2026-10-23T10:00:00.000Z",
        latestUserMessageAt: "2026-10-23T10:00:00.000Z",
        opens: { openedAt: now - 60_000, score: 2, picks: [] },
      }),
    ],
    environmentId,
    linkedEnvironments: new Map([[home, "Home"]]),
    excludeThreadId: null,
    query: "开发新",
    now,
  });
  expect(crossMachine.map((item) => item.thread)).toEqual([
    { environmentId, threadId: "work-thread" },
    { environmentId: home, threadId: "home-thread" },
  ]);

  const bareCrossMachine = matchComposerThreadItems({
    shells: [
      shell("home-newer", "Home newer", {
        environmentId: home,
        updatedAt: "2026-10-23T11:30:00.000Z",
        latestUserMessageAt: "2026-10-23T11:30:00.000Z",
      }),
      shell("work-older", "Work older", {
        environmentId,
        updatedAt: "2026-10-23T09:00:00.000Z",
        latestUserMessageAt: "2026-10-23T09:00:00.000Z",
      }),
      shell("work-newer", "Work newer", {
        environmentId,
        updatedAt: "2026-10-23T10:00:00.000Z",
        latestUserMessageAt: "2026-10-23T10:00:00.000Z",
      }),
    ],
    environmentId,
    linkedEnvironments: new Map([[home, "Home"]]),
    excludeThreadId: null,
    query: "",
    now,
    mode: "always",
  });
  expect(bareCrossMachine.map((item) => item.thread.threadId)).toEqual([
    "work-newer",
    "work-older",
    "home-newer",
  ]);

  const sameMachineRecency = matchComposerThreadItems({
    shells: [
      shell("older-frequent", "T4Code | 筛选移植上游高价值改进", {
        updatedAt: "2026-10-22T08:00:00.000Z",
        latestUserMessageAt: "2026-10-22T08:00:00.000Z",
        opens: { openedAt: now - 30_000, score: 40, picks: [] },
      }),
      shell("newer-active", "T3 Code | 上游贡献小助手", {
        updatedAt: "2026-10-23T11:50:00.000Z",
        latestUserMessageAt: "2026-10-23T11:50:00.000Z",
        opens: { openedAt: now - 30_000, score: 1, picks: [] },
      }),
    ],
    environmentId,
    linkedEnvironments: new Map(),
    excludeThreadId: null,
    query: "上游",
    now,
  });
  expect(sameMachineRecency.map((item) => item.thread.threadId)).toEqual([
    "newer-active",
    "older-frequent",
  ]);
});

it("pins Specialist Bots on bare @, ranks shared-repo dual-device Bots first, and enforces RealmGate isolation", () => {
  const work = EnvironmentId.make("env-work");
  const home = EnvironmentId.make("env-home");
  const us4 = EnvironmentId.make("env-us4");
  const makeTestBot = (
    threadId: string,
    name: string,
    assignedProjectIds: ReadonlyArray<ProjectId>,
    roleSubtitle = "",
    slug = threadId.replace(/[^a-z0-9_-]/gi, "-").toLowerCase(),
  ): T4Bot => ({
    threadId: ThreadId.make(threadId),
    projectId: ProjectId.make("anchor"),
    assignedProjectIds: [...assignedProjectIds],
    peerEnvironmentIds: [],
    slug,
    name,
    roleSubtitle,
    avatarText: null,
    avatarColor: "rose",
    enabled: true,
    autonomyLevel: "autonomous",
    charterMd: "",
    pinboardMd: "",
    pinboardHistory: [],
    maxWakesPerHour: 6,
    wakesLastHour: 0,
    charterRev: 1,
    pinboardRev: 1,
    createdAt: "2026-12-21T08:00:00.000Z",
    updatedAt: "2026-12-21T09:00:00.000Z",
  });

  const candidates = [
    {
      environmentId: home,
      environmentLabel: "Home",
      bot: makeTestBot("bot-assistant", "Global Assistant", [], "Inbox triage & digests"),
    },
    {
      environmentId: us4,
      environmentLabel: "US4",
      extraEnvironmentLabels: ["Home"],
      repoCanonicalKeys: new Set(["github.com/acme/service"]),
      bot: makeTestBot("bot-monitor", "Monitor Bot", [ProjectId.make("us4-shop")], "Health alerts"),
    },
    {
      environmentId: work,
      environmentLabel: "Work",
      isCompanyRealm: true,
      bot: makeTestBot("bot-corp", "Internal Build Bot", [ProjectId.make("work-office")]),
    },
  ];

  const legacy = makeTestBot("legacy", "Maintainer", []);
  expect(
    matchComposerBotItems({
      bots: [
        { environmentId: home, environmentLabel: "Home", bot: { ...legacy, slug: undefined } },
      ],
      environmentId: home,
      linkedEnvironments: new Map(),
      excludeThreadId: null,
      query: "",
    }),
  ).toEqual([]);

  const inHomeShop = matchComposerBotItems({
    bots: candidates,
    environmentId: home,
    linkedEnvironments: new Map([
      [us4, "US4"],
      [work, "Work"],
    ]),
    excludeThreadId: null,
    currentProjectId: ProjectId.make("home-shop"),
    currentCanonicalKey: "github.com/acme/service",
    currentIsCompanyRealm: false,
    query: "",
  });

  // Shared-repo dual-device Bot ranks #1, Global Assistant ranks #2, company Bot is excluded!
  expect(inHomeShop.map((item) => item.label)).toEqual(["Monitor Bot", "Global Assistant"]);
  expect(inHomeShop[0]?.description).toContain("US4 + Home");
  expect(inHomeShop[0]?.description).toContain("@bot-monitor");
  expect(inHomeShop[0]?.description).not.toContain("·");
  expect(inHomeShop[0]?.botSlug).toBe("bot-monitor");
  expect(inHomeShop[0]?.isBot).toBe(true);

  const bySlug = matchComposerBotItems({
    bots: candidates,
    environmentId: home,
    linkedEnvironments: new Map([
      [us4, "US4"],
      [work, "Work"],
    ]),
    excludeThreadId: null,
    currentProjectId: ProjectId.make("home-shop"),
    currentIsCompanyRealm: false,
    query: "@bot-ass",
  });
  expect(bySlug.map((item) => item.label)).toEqual(["Global Assistant"]);
  expect(bySlug[0]?.description).not.toContain("·");

  const inCompanyRepo = matchComposerBotItems({
    bots: candidates,
    environmentId: work,
    linkedEnvironments: new Map([
      [home, "Home"],
      [us4, "US4"],
    ]),
    excludeThreadId: null,
    currentProjectId: ProjectId.make("work-office"),
    currentIsCompanyRealm: true,
    query: "",
  });

  // Inside a company repo on Work, personal Home/US4 Bots are blocked by RealmGate!
  expect(inCompanyRepo.map((item) => item.label)).toEqual(["Internal Build Bot"]);
});
