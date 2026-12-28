import {
  applyServerProviderCheckStamps,
  applyUsageLimitSourceCheckStamps,
  serverProviderCheckStamps,
  usageLimitSourceCheckStamps,
  type ServerProvider,
} from "@t3tools/contracts/server";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import type { UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  buildSubscriptionUsageSnapshot,
  createWidgetRefresher,
  SNAPSHOT_MAX_AGE,
  subscriptionUsageTimeline,
  WIDGET_REFRESH_INTERVAL,
} from "./subscriptionUsageSnapshot";

const checkedAt = "2026-09-05T12:00:00.000Z";
const now = Date.parse(checkedAt);
const window = {
  id: "session",
  kind: "session",
  label: "5 hours",
  usedPercent: 40,
  resetsAt: "2026-09-05T12:10:00.000Z",
} as const;
const limits = { checkedAt, windows: [window] };
const deepLink = "t3code-dev://settings/usage?tab=limits";
function provider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: "private@example.com" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: limits,
    ...overrides,
  };
}
function presentations(providers: readonly ServerProvider[] = [provider()]) {
  return new Map([
    [
      EnvironmentId.make("env"),
      { entry: { target: { label: "Remote" } }, serverConfig: { providers } },
    ],
  ]);
}

describe("subscription widget snapshots", () => {
  it("uses provider data and its observation time without exposing account emails", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ displayName: "private@example.com" })]),
      deepLink,
    );
    expect(snapshot.checkedAt).toBe(now);
    expect(snapshot.providers[0]).toMatchObject({
      name: "Codex",
      windows: [{ remaining: 60 }],
      expiresAt: now + 10 * 60_000,
    });
    expect(snapshot.url).toBe(deepLink);
    expect(JSON.stringify(snapshot)).not.toContain("private@example.com");
  });
  it("splits a pooled window by account without exposing emails", () => {
    const claude = (id: string, overrides: Partial<ServerProvider>) =>
      provider({
        instanceId: ProviderInstanceId.make(id),
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated", email: `${id}@example.com` },
        ...overrides,
      });
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([
        claude("smol", {
          displayName: "smol",
          accentColor: "#4c6ef5",
          usageLimits: {
            checkedAt,
            windows: [{ ...window, usedPercent: 29, windowDurationMins: 300 }],
          },
        }),
        claude("relay", {
          displayName: "relay@example.com",
          usageLimits: {
            checkedAt,
            windows: [{ ...window, id: "seven_day", kind: "weekly", label: "Weekly" }],
          },
        }),
        claude("rex", {
          usageLimits: {
            checkedAt,
            windows: [{ ...window, resetsAt: "2026-09-05T11:50:00.000Z" }],
          },
        }),
      ]),
      deepLink,
    );
    const session = snapshot.providers[0]?.windows.find((w) => w.kind === "session");
    expect(session?.accounts).toStrictEqual([
      { name: "RE", remaining: 60, refill: 0 },
      {
        name: "smol",
        color: "#4c6ef5",
        remaining: 71,
        refill: 29,
        resetsAt: Date.parse(window.resetsAt),
        reset: expect.any(String),
        durationMs: 300 * 60_000,
      },
      { name: "RE2" },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("example.com");
  });
  it("uses upstream deduplication for a native account also present in a proxy hub", () => {
    const input = new Map([
      [
        EnvironmentId.make("env"),
        {
          entry: { target: { label: "Remote" } },
          serverConfig: {
            providers: [provider()],
            usageLimitSources: [
              {
                id: UsageLimitSourceId.make("hub"),
                kind: "cliproxy" as const,
                label: "Hub",
                checkedAt,
                accounts: [
                  {
                    id: "account",
                    driver: ProviderDriverKind.make("codex"),
                    email: " PRIVATE@example.com ",
                    usageLimits: limits,
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);
    expect(buildSubscriptionUsageSnapshot(input, deepLink).providers[0]?.detail).toBe(
      "Subscription remaining",
    );
    input.get(EnvironmentId.make("env"))!.serverConfig.providers = [];
    const snapshot = buildSubscriptionUsageSnapshot(input, deepLink);
    expect(snapshot.providers[0]?.name).toBe("Codex");
    expect(JSON.stringify(snapshot)).not.toContain("example.com");
  });
  it("bounds OS storage and puts the most constrained windows first", () => {
    const windows = Array.from({ length: 20 }, (_, index) => ({
      ...window,
      id: `${index}`,
      usedPercent: index * 5,
    }));
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ usageLimits: { checkedAt, windows } })]),
      deepLink,
    );
    expect(snapshot.providers[0]?.windows).toHaveLength(6);
    expect(snapshot.providers[0]?.totalWindows).toBe(20);
    expect(snapshot.providers[0]?.windows[0]?.remaining).toBe(5);
  });
  it("uses the freshest copy of an account across environments before pooling", () => {
    const input = presentations();
    input.set(EnvironmentId.make("other"), {
      entry: { target: { label: "Other" } },
      serverConfig: {
        providers: [
          provider({
            usageLimits: {
              checkedAt: new Date(now + 60_000).toISOString(),
              windows: [{ ...window, usedPercent: 80 }],
            },
          }),
        ],
      },
    });
    const snapshot = buildSubscriptionUsageSnapshot(input, deepLink);
    expect(snapshot.providers[0]?.detail).toBe("Subscription remaining");
    expect(snapshot.providers[0]?.windows[0]?.remaining).toBe(20);
  });
  it("keeps provider order and honors per-account Antigravity quota selections", () => {
    const ag = provider({
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "gemini-5h",
            kind: "session",
            label: "Gemini · 5-hour",
            usedPercent: 19,
            resetsAt: "2026-09-05T14:30:00.000Z",
            windowDurationMins: 300,
          },
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 14,
            resetsAt: "2026-09-09T00:00:00.000Z",
            windowDurationMins: 10080,
          },
          {
            id: "3p-5h",
            kind: "session",
            label: "Claude & GPT 5-hour",
            usedPercent: 0,
          },
          {
            id: "3p-weekly",
            kind: "weekly",
            label: "Claude & GPT (shared) · Weekly",
            usedPercent: 15,
          },
        ],
      },
    });
    const cursor = provider({
      instanceId: ProviderInstanceId.make("cursor"),
      driver: ProviderDriverKind.make("cursor"),
      usageLimits: {
        checkedAt,
        windows: [{ id: "totalPercentUsed", kind: "monthly", label: "Overall", usedPercent: 35 }],
      },
    });
    const grok = provider({
      instanceId: ProviderInstanceId.make("grok"),
      driver: ProviderDriverKind.make("grok"),
      usageLimits: {
        checkedAt,
        windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 15 }],
      },
    });
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider(), ag, cursor, grok]),
      deepLink,
      6,
      undefined,
      {
        providerOrder: ["antigravity", "cursor", "codex", "grok"],
        displayPreferences: {
          cards: {
            antigravity: {
              accounts: { "antigravity:private@example.com": { hiddenMetrics: ["3p-5h"] } },
            },
          },
        },
      },
    );
    expect(snapshot.providers.map((p) => p.driver)).toEqual([
      "antigravity",
      "cursor",
      "codex",
      "grok",
    ]);
    const agSnapshot = snapshot.providers[0]!;
    expect(agSnapshot.windows.map((w) => [w.id, w.remaining])).toEqual([
      ["gemini-weekly", 86],
      ["gemini-5h", 81],
      ["3p-weekly", 85],
    ]);
    expect(agSnapshot.windows[0]?.paceTimeLeft).toBe(50);
    expect(agSnapshot.windows[0]?.durationMs).toBe(10080 * 60_000);
    expect(snapshot.text?.refresh).toContain("T4");

    const restored = buildSubscriptionUsageSnapshot(presentations([ag]), deepLink);
    expect(restored.providers[0]?.windows.map((w) => w.id)).toEqual([
      "gemini-weekly",
      "gemini-5h",
      "3p-5h",
      "3p-weekly",
    ]);
  });

  it("extends widget expiry after unchanged polls via check-stamp deltas without resending catalogs", () => {
    const farReset = "2026-09-05T18:00:00.000Z";
    const models = Array.from({ length: 20 }, (_, index) => ({
      slug: `model-${index}`,
      name: `Model ${index}`,
      isCustom: false,
      capabilities: null,
    }));
    const initialProvider = provider({
      models,
      usageLimits: { checkedAt, windows: [{ ...window, resetsAt: farReset }] },
    });
    const initialHub: UsageLimitSourceSnapshot = {
      id: UsageLimitSourceId.make("hub"),
      kind: "cliproxy",
      label: "Team Hub",
      checkedAt,
      accounts: [
        {
          id: "claude-acc",
          driver: ProviderDriverKind.make("claudeAgent"),
          email: "claude@example.com",
          models: ["claude-sonnet"],
          usageLimits: { checkedAt, windows: [{ ...window, resetsAt: farReset }] },
        },
      ],
    };

    const makePresentations = (
      providers: ReadonlyArray<ServerProvider>,
      usageLimitSources: ReadonlyArray<UsageLimitSourceSnapshot>,
    ) =>
      new Map([
        [
          EnvironmentId.make("env"),
          {
            entry: { target: { label: "Remote" } },
            serverConfig: { providers, usageLimitSources },
          },
        ],
      ]);

    const before = buildSubscriptionUsageSnapshot(
      makePresentations([initialProvider], [initialHub]),
      deepLink,
    );
    expect(before.checkedAt).toBe(now);
    expect(before.providers.map((entry) => entry.expiresAt)).toEqual([
      now + SNAPSHOT_MAX_AGE,
      now + SNAPSHOT_MAX_AGE,
    ]);

    const tenMinutesLater = "2026-09-05T12:10:00.000Z";
    const tenMinutesLaterMs = Date.parse(tenMinutesLater);
    const providerStamps = serverProviderCheckStamps(
      [initialProvider],
      [
        {
          ...initialProvider,
          checkedAt: tenMinutesLater,
          usageLimits: { ...initialProvider.usageLimits!, checkedAt: tenMinutesLater },
        },
      ],
    );
    const sourceStamps = usageLimitSourceCheckStamps(
      [initialHub],
      [
        {
          ...initialHub,
          checkedAt: tenMinutesLater,
          accounts: [
            {
              ...initialHub.accounts[0]!,
              usageLimits: { ...initialHub.accounts[0]!.usageLimits, checkedAt: tenMinutesLater },
            },
          ],
        },
      ],
    );

    const updatedProviders = applyServerProviderCheckStamps([initialProvider], providerStamps);
    const updatedSources = applyUsageLimitSourceCheckStamps([initialHub], sourceStamps);
    expect(updatedProviders[0]?.models).toBe(models);
    expect(updatedSources[0]?.accounts[0]?.models).toBe(initialHub.accounts[0]?.models);

    const after = buildSubscriptionUsageSnapshot(
      makePresentations(updatedProviders, updatedSources),
      deepLink,
    );
    expect(after.checkedAt).toBe(tenMinutesLaterMs);
    expect(after.providers.map((entry) => entry.expiresAt)).toEqual([
      tenMinutesLaterMs + SNAPSHOT_MAX_AGE,
      tenMinutesLaterMs + SNAPSHOT_MAX_AGE,
    ]);
  });
});

describe("subscription widget expiry", () => {
  const maxAgeDeadline = now + SNAPSHOT_MAX_AGE;
  function single(resetsAt: string) {
    return buildSubscriptionUsageSnapshot(
      presentations([provider({ usageLimits: { checkedAt, windows: [{ ...window, resetsAt }] } })]),
      deepLink,
    ).providers[0];
  }

  it("keeps all known windows visible past reset and age deadlines while scheduling live countdown ticks", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([
        provider({
          driver: ProviderDriverKind.make("antigravity"),
          usageLimits: {
            checkedAt,
            windows: [
              { ...window, id: "gemini-5h", usedPercent: 6 },
              {
                ...window,
                id: "gemini-weekly",
                kind: "weekly",
                usedPercent: 49,
                resetsAt: "2026-09-08T14:00:00.000Z",
              },
            ],
          },
        }),
      ]),
      deepLink,
    );
    const timeline = subscriptionUsageTimeline(snapshot, now);
    expect(timeline.map((entry) => entry.date.getTime())).toContain(Date.parse(window.resetsAt));
    expect(timeline.every((entry) => entry.props.providers[0]?.windows.length === 2)).toBe(true);
    const afterMaxAge = subscriptionUsageTimeline(snapshot, maxAgeDeadline + 60_000);
    expect(afterMaxAge[0]?.props.providers[0]?.windows.map((w) => w.remaining)).toEqual([51, 94]);
  });

  it("respects hiddenWindowKeys from in-app visibility preferences", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([
        provider({
          driver: ProviderDriverKind.make("antigravity"),
          usageLimits: {
            checkedAt,
            windows: [
              { ...window, id: "gemini-5h", usedPercent: 6 },
              {
                ...window,
                id: "gemini-weekly",
                kind: "weekly",
                usedPercent: 49,
                resetsAt: "2026-09-08T14:00:00.000Z",
              },
            ],
          },
        }),
      ]),
      deepLink,
      6,
      undefined,
      { hiddenWindowKeys: ["antigravity:gemini-5h"] },
    );
    expect(snapshot.providers[0]?.windows.map((w) => w.id)).toEqual(["gemini-weekly"]);
  });

  it("keeps snapshots fresh past a 15-minute Antigravity auto-probe interval", () => {
    const ag = provider({
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: {
        checkedAt,
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 6,
            resetsAt: "2026-09-09T00:00:00.000Z",
            windowDurationMins: 10080,
          },
        ],
      },
    });
    const snapshot = buildSubscriptionUsageSnapshot(presentations([ag]), deepLink);
    expect(snapshot.providers[0]?.expiresAt).toBe(now + 4 * 60 * 60_000);
    const timeline = subscriptionUsageTimeline(snapshot, now + 20 * 60_000);
    expect(timeline[0]?.props.providers[0]?.windows).toHaveLength(1);
    expect(timeline[0]?.props.providers[0]?.windows[0]?.remaining).toBe(94);
  });

  it.each(["2026-09-05T11:50:00.000Z", checkedAt])(
    "keeps usage whose reset at %s already happened when observed",
    (resetsAt) => {
      expect(single(resetsAt)).toMatchObject({
        detail: "Subscription remaining",
        expiresAt: maxAgeDeadline,
        windows: [{ remaining: 60, reset: expect.stringMatching(/^Reset /) }],
      });
    },
  );

  it.each([
    { resetAccount: 1, expiresAt: maxAgeDeadline, label: /^Reset / },
    { resetAccount: 0, expiresAt: now + 2 * 60_000, label: /^Next reset / },
  ])(
    "compares a pooled reset with its own account's observation (account $resetAccount)",
    ({ resetAccount, expiresAt, label }) => {
      // Account 0 was observed at 12:00, account 1 at 12:05; the pooled reset is at 12:02.
      const snapshot = buildSubscriptionUsageSnapshot(
        presentations(
          [checkedAt, "2026-09-05T12:05:00.000Z"].map((accountCheckedAt, index) =>
            provider({
              instanceId: ProviderInstanceId.make(`codex-${index}`),
              auth: { status: "authenticated", email: `account-${index}@example.com` },
              usageLimits: {
                checkedAt: accountCheckedAt,
                windows: [
                  {
                    ...window,
                    resetsAt:
                      index === resetAccount
                        ? "2026-09-05T12:02:00.000Z"
                        : "2026-09-05T17:00:00.000Z",
                  },
                ],
              },
            }),
          ),
        ),
        deepLink,
      );
      expect(snapshot.providers[0]).toMatchObject({
        detail: "2 accounts · pooled",
        expiresAt,
        windows: [{ remaining: 60, reset: expect.stringMatching(label) }],
      });
    },
  );

  it("omits hidden native cards and hidden Magpie groups without leaving empty placeholders", () => {
    const input = new Map([
      [
        EnvironmentId.make("env"),
        {
          entry: { target: { label: "Work" } },
          serverConfig: {
            providers: [
              provider(),
              provider({
                instanceId: ProviderInstanceId.make("cursor"),
                driver: ProviderDriverKind.make("cursor"),
                auth: { status: "authenticated", email: "dev@example.com" },
                usageLimits: {
                  checkedAt,
                  windows: [
                    { id: "subscription", kind: "weekly", label: "Weekly", usedPercent: 25 },
                  ],
                },
              }),
            ],
            usageLimitSources: [
              {
                id: UsageLimitSourceId.make("magpie"),
                kind: "magpie" as const,
                label: "Magpie",
                checkedAt,
                accounts: [],
                quotaAccounts: [
                  {
                    id: "factory:dev@example.com",
                    label: "Factory · dev@example.com",
                    windows: [
                      { id: "7_days", kind: "weekly" as const, label: "7 days", usedPercent: 30 },
                    ],
                  },
                ],
              },
            ],
          },
        },
      ],
    ]);

    const snapshot = buildSubscriptionUsageSnapshot(input, deepLink, 6, undefined, {
      displayPreferences: {
        cards: {
          codex: { hidden: true },
          "magpie:factory": {
            accounts: {
              "factory:dev@example.com": { hidden: true },
            },
          },
        },
      },
    });
    expect(snapshot.providers.map((entry) => entry.driver)).toEqual(["cursor"]);
    expect(snapshot.providers[0]?.name).toBe("Grok Build");
  });
});

describe("widget refresh probes", () => {
  it("does not overlap a slow probe even after the refresh interval", async () => {
    let finish!: () => void;
    const probe = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const refresh = createWidgetRefresher(probe);
    const first = refresh(["one", "one"], now);
    await refresh(["one"], now + WIDGET_REFRESH_INTERVAL);
    expect(probe).toHaveBeenCalledTimes(1);
    finish();
    await first;
  });
});
