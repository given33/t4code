import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceAccount } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_UNKNOWN_RESET_COOLDOWN_MS,
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  collectMergedMagpieQuotaGroups,
  collectMergedUsageLimitBalances,
  collectProviderUsageLimits,
  collectUsageLimitBalances,
  displayLimitWindows,
  isEnvironmentLimitsFailureCovered,
  isFallbackOriginRestorable,
  isModelSelectionExhausted,
  moveLimitPool,
  orderLimitPools,
  resolveNewThreadModelSelection,
  usesChatGptSharing,
} from "./usageLimits.ts";
import { collectLimitNotices } from "./usageLimitsCopy.ts";

const now = Date.parse("2026-09-03T12:00:00.000Z");

const window = {
  id: "five_hour",
  kind: "session",
  label: "Session",
  usedPercent: 40,
  windowDurationMins: 300,
  resetsAt: "2026-09-03T14:00:00.000Z",
} as const;

function provider(overrides: Partial<ServerProvider>): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-03T11:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("usage limits (T4)", () => {
  it("labels failed hub/Magpie accounts with their provider and deduplicates across environments", () => {
    const checkedAt = "2026-12-01T12:00:00.000Z";
    const expiredCodex: UsageLimitSourceAccount = {
      id: "codex:alice@example.com",
      driver: ProviderDriverKind.make("codex"),
      email: "alice@example.com",
      usageLimits: {
        checkedAt,
        windows: [],
        unavailable: {
          reason: "probeFailed",
          message: "alice@example.com's sign-in has expired — add the account again to use it",
        },
      },
    };
    const magpieConfig = {
      providers: [],
      usageLimitSources: [
        {
          id: UsageLimitSourceId.make("magpie-auto"),
          kind: "magpie" as const,
          label: "Magpie",
          checkedAt,
          accounts: [expiredCodex],
        },
      ],
    };
    const multiEnv = new Map([
      [
        EnvironmentId.make("work"),
        { entry: { target: { label: "Work" } }, serverConfig: magpieConfig },
      ],
      [
        EnvironmentId.make("home"),
        { entry: { target: { label: "Home" } }, serverConfig: magpieConfig },
      ],
    ]);
    expect(collectLimitNotices(multiEnv)).toEqual([
      "Codex \u00b7 alice@example.com (Magpie \u00b7 Work, Home): alice@example.com's sign-in has expired — add the account again to use it",
    ]);

    const nativePinnedCodex = provider({
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      usageLimitSource: "native",
    });
    expect(
      collectLimitNotices(
        new Map([
          [
            EnvironmentId.make("work"),
            {
              entry: { target: { label: "Work" } },
              serverConfig: {
                providers: [nativePinnedCodex],
                usageLimitSources: magpieConfig.usageLimitSources,
              },
            },
          ],
        ]),
      ),
    ).toEqual([]);
  });

  it("requires verified sharing metadata rather than the Codex driver or login type", () => {
    const codex = provider({ auth: { status: "authenticated", type: "chatgpt" } });
    expect(usesChatGptSharing(codex)).toBe(false);
    expect(
      usesChatGptSharing({ ...codex, auth: { ...codex.auth, subscriptionSharing: true } }),
    ).toBe(true);
    expect(
      usesChatGptSharing({
        ...codex,
        auth: { status: "unauthenticated", subscriptionSharing: true },
      }),
    ).toBe(false);
  });

  describe("orderLimitPools & moveLimitPool", () => {
    const pools = [{ driver: "codex" }, { driver: "claudeAgent" }, { driver: "antigravity" }];

    it("orders pools by preferredOrder and appends unseen providers in original order", () => {
      expect(orderLimitPools(pools, ["antigravity", "codex"]).map((p) => p.driver)).toEqual([
        "antigravity",
        "codex",
        "claudeAgent",
      ]);
      expect(orderLimitPools(pools, undefined).map((p) => p.driver)).toEqual([
        "codex",
        "claudeAgent",
        "antigravity",
      ]);
    });

    it("moves a pool up or down while preserving offline providers in preferredOrder", () => {
      expect(moveLimitPool(pools, ["cursor", "codex"], 2, -1)).toEqual([
        "codex",
        "antigravity",
        "claudeAgent",
        "cursor",
      ]);
      expect(moveLimitPool(pools, undefined, 0, -1)).toBeNull();
      expect(moveLimitPool(pools, undefined, 2, 1)).toBeNull();
    });

    it("filters Antigravity third-party windows when antigravityOwnModelsOnly is enabled", () => {
      const accounts = collectLimitAccounts(
        new Map([
          [
            EnvironmentId.make("env-1"),
            {
              entry: { target: { label: "Mac" } },
              serverConfig: {
                providers: [
                  provider({
                    instanceId: ProviderInstanceId.make("antigravity"),
                    driver: ProviderDriverKind.make("antigravity"),
                    checkedAt: "2026-09-05T12:00:00.000Z",
                    usageLimits: {
                      checkedAt: "2026-09-05T12:00:00.000Z",
                      windows: [
                        {
                          id: "3p-weekly",
                          kind: "weekly",
                          label: "Claude & GPT (shared) \u00b7 Weekly",
                          usedPercent: 80,
                        },
                        {
                          id: "gemini-weekly",
                          kind: "weekly",
                          label: "Gemini \u00b7 Weekly",
                          usedPercent: 25,
                        },
                        {
                          id: "gemini-5h",
                          kind: "session",
                          label: "Gemini \u00b7 5-hour",
                          usedPercent: 10,
                        },
                        {
                          id: "claude-quota",
                          kind: "other",
                          label: "Claude \u00b7 Reported quota",
                          usedPercent: 50,
                        },
                      ],
                    },
                  }),
                ],
              },
            },
          ],
        ]),
      );
      const pool = collectLimitPools(accounts, Date.parse("2026-09-05T12:00:00.000Z"))[0]!;
      expect(
        displayLimitWindows(pool, { antigravityOwnModelsOnly: true }).map((w) => w.id),
      ).toEqual(["gemini-5h", "gemini-weekly"]);
      expect(
        displayLimitWindows(pool, { antigravityOwnModelsOnly: false }).map((w) => w.id),
      ).toEqual(["gemini-5h", "gemini-weekly", "3p-weekly", "claude-quota"]);
    });
  });

  describe("cooldown fallback, Magpie SSOT, and failure deduplication", () => {
    const agySelection = {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-4-neon",
    };
    const claudeSelection = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
    };
    const agyProvider = provider({
      instanceId: agySelection.instanceId,
      driver: ProviderDriverKind.make("antigravity"),
    });
    const claudeProvider = provider({
      instanceId: claudeSelection.instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
    });

    it("treats providers without live usage windows as exhausted while in cooldown", () => {
      const resetAt = "2026-09-03T12:10:00.000Z";
      const cooldowns = [
        {
          instanceId: agySelection.instanceId,
          model: agySelection.model,
          failedAtMs: now - 60_000,
          resetsAtMs: Date.parse(resetAt),
          resetAt,
        },
      ];
      expect(
        isModelSelectionExhausted({
          selection: agySelection,
          providers: [agyProvider, claudeProvider],
          now,
          cooldowns,
        })?.resetAt,
      ).toBe(resetAt);
      expect(
        resolveNewThreadModelSelection({
          defaultSelection: agySelection,
          fallbackSelection: claudeSelection,
          providers: [agyProvider, claudeProvider],
          now,
          cooldowns,
        }).selection,
      ).toEqual(claudeSelection);
      expect(
        isModelSelectionExhausted({
          selection: agySelection,
          providers: [agyProvider, claudeProvider],
          now: Date.parse(resetAt),
          cooldowns,
        }),
      ).toBeNull();
    });

    it("restores Antigravity Neon once resetAt passes or unknown-reset cooldown elapses", () => {
      const resetAt = "2026-09-03T12:10:00.000Z";
      const withReset = {
        originSelection: agySelection,
        fallbackSelection: claudeSelection,
        switchedFromRunId: null,
        switchedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
        resetAt,
      };
      expect(
        isFallbackOriginRestorable({
          fallbackOrigin: withReset,
          providers: [agyProvider, claudeProvider],
          now: Date.parse(resetAt) - 1,
        }),
      ).toBe(false);
      expect(
        isFallbackOriginRestorable({
          fallbackOrigin: withReset,
          providers: [agyProvider, claudeProvider],
          now: Date.parse(resetAt),
        }),
      ).toBe(true);

      const withoutReset = { ...withReset, resetAt: null };
      expect(
        isFallbackOriginRestorable({
          fallbackOrigin: withoutReset,
          providers: [agyProvider, claudeProvider],
          now: now + DEFAULT_UNKNOWN_RESET_COOLDOWN_MS - 1,
        }),
      ).toBe(false);
      expect(
        isFallbackOriginRestorable({
          fallbackOrigin: withoutReset,
          providers: [agyProvider, claudeProvider],
          now: now + DEFAULT_UNKNOWN_RESET_COOLDOWN_MS,
        }),
      ).toBe(true);
    });

    it("requires a fresher live usage probe when restoring a polled provider with resetAt: null", () => {
      const switchedAt = DateTime.formatIso(DateTime.makeUnsafe(now));
      const origin = {
        originSelection: claudeSelection,
        fallbackSelection: agySelection,
        switchedFromRunId: null,
        switchedAt,
        resetAt: null,
      };
      const staleClaude = provider({
        instanceId: claudeSelection.instanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        usageLimits: {
          checkedAt: "2026-09-03T11:55:00.000Z",
          windows: [{ ...window, usedPercent: 40 }],
        },
      });
      expect(
        isFallbackOriginRestorable({
          fallbackOrigin: origin,
          providers: [staleClaude, agyProvider],
          now: now + 60_000,
        }),
      ).toBe(false);
      const freshClaude = provider({
        instanceId: claudeSelection.instanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
        usageLimits: {
          checkedAt: "2026-09-03T12:01:00.000Z",
          windows: [{ ...window, usedPercent: 40 }],
        },
      });
      expect(
        isFallbackOriginRestorable({
          fallbackOrigin: origin,
          providers: [freshClaude, agyProvider],
          now: now + 120_000,
        }),
      ).toBe(true);
    });

    it("suppresses Antigravity 5h session balance to 0% when its matching weekly bucket is spent", () => {
      const ag = provider({
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: ProviderDriverKind.make("antigravity"),
        usageLimits: {
          checkedAt: "2026-09-03T12:00:00.000Z",
          windows: [
            {
              id: "gemini-5h",
              kind: "session",
              label: "Gemini \u00b7 5-hour",
              usedPercent: 10,
              resetsAt: "2026-09-03T15:00:00.000Z",
            },
            {
              id: "gemini-weekly",
              kind: "weekly",
              label: "Gemini \u00b7 Weekly",
              usedPercent: 100,
              resetsAt: "2026-09-07T00:00:00.000Z",
            },
          ],
        },
      });
      const pools = collectLimitPools(
        collectLimitAccounts(
          new Map([
            [
              EnvironmentId.make("env"),
              { entry: { target: { label: "Local" } }, serverConfig: { providers: [ag] } },
            ],
          ]),
        ),
        Date.parse("2026-09-03T12:05:00.000Z"),
      );
      const sessionWindow = pools[0]?.windows.find((w) => w.id === "gemini-5h");
      expect(sessionWindow?.remainingPercent).toBe(0);
    });

    it("prefers Magpie as SSOT in auto mode, respects native-only override, keeps Magpie reset credits read-only, and collects balances", () => {
      const claudeDriver = ProviderDriverKind.make("claudeAgent");
      const codexDriver = ProviderDriverKind.make("codex");
      const nativeClaude = provider({
        instanceId: ProviderInstanceId.make("claude"),
        driver: claudeDriver,
        auth: { status: "authenticated", email: "jack@example.com" },
        usageLimits: {
          checkedAt: "2026-09-03T12:05:00.000Z",
          windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent: 50 }],
        },
      });
      const nativeOnlyCodex = provider({
        instanceId: ProviderInstanceId.make("codex"),
        driver: codexDriver,
        usageLimitSource: "native",
        auth: { status: "authenticated", email: "dev@example.com" },
        usageLimits: {
          checkedAt: "2026-09-03T12:00:00.000Z",
          windows: [{ id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 20 }],
        },
      });
      const magpieSource = {
        id: UsageLimitSourceId.make("magpie-auto"),
        kind: "magpie" as const,
        label: "Magpie",
        origin: "http://127.0.0.1:3100",
        checkedAt: "2026-09-03T12:01:00.000Z",
        accounts: [
          {
            id: "claude:jack@example.com",
            driver: claudeDriver,
            email: "jack@example.com",
            plan: "Max",
            usageLimits: {
              checkedAt: "2026-09-03T12:01:00.000Z",
              windows: [
                { id: "five_hour", kind: "session" as const, label: "Session", usedPercent: 8 },
              ],
              resetCredits: { availableCount: 2, nextCreditId: "credit-1" },
            },
          },
          {
            id: "codex:dev@example.com",
            driver: codexDriver,
            email: "dev@example.com",
            usageLimits: {
              checkedAt: "2026-09-03T12:04:00.000Z",
              windows: [
                { id: "secondary", kind: "weekly" as const, label: "Weekly", usedPercent: 72 },
              ],
            },
          },
        ],
        quotaAccounts: [
          {
            id: "factory:hi@example.com",
            label: "Factory \u00b7 hi@example.com",
            windows: [{ id: "7_days", kind: "weekly" as const, label: "7 days", usedPercent: 34 }],
          },
        ],
        balances: [
          {
            id: "deepseek:DeepSeek",
            provider: "deepseek",
            label: "DeepSeek",
            balance: "¥41.80",
            split: [{ label: "Granted", text: "¥4.04" }],
          },
        ],
      };
      const presentations = new Map([
        [
          EnvironmentId.make("work"),
          {
            entry: { target: { label: "Work" } },
            serverConfig: {
              providers: [nativeClaude, nativeOnlyCodex],
              usageLimitSources: [magpieSource],
            },
          },
        ],
      ]);

      const accounts = collectLimitAccounts(presentations);
      const claudeAccount = accounts.find((entry) => entry.driver === claudeDriver);
      const codexAccount = accounts.find((entry) => entry.driver === codexDriver);
      expect(claudeAccount?.limits.windows[0]?.usedPercent).toBe(8);
      expect(claudeAccount?.limits.resetCredits?.availableCount).toBe(2);
      expect(claudeAccount?.redeem).toBeNull();
      expect(codexAccount?.limits.windows[0]?.usedPercent).toBe(20);
      expect(collectHttpQuotaSources(presentations)).toHaveLength(1);
      expect(collectUsageLimitBalances(presentations)[0]?.balances[0]?.balance).toBe("¥41.80");

      const threadReport = collectProviderUsageLimits(
        nativeClaude.instanceId,
        [nativeClaude, nativeOnlyCodex],
        [magpieSource],
        Date.parse("2026-09-03T12:05:00.000Z"),
      );
      const threadClaude = threadReport?.accounts.find(
        (entry) => entry.instanceId === nativeClaude.instanceId,
      );
      expect(threadClaude?.limits.windows[0]?.usedPercent).toBe(8);
      expect(threadClaude?.limits.resetCredits).toBeUndefined();
    });

    it("deduplicates Magpie extra quota accounts and API balances across environments", () => {
      const workMagpie = {
        id: UsageLimitSourceId.make("magpie-auto"),
        kind: "magpie" as const,
        label: "Magpie",
        checkedAt: "2026-12-01T12:00:00.000Z",
        accounts: [],
        quotaAccounts: [
          {
            id: "workbuddy:alice",
            label: "WorkBuddy \u00b7 Alice",
            windows: [{ id: "credits", kind: "monthly" as const, label: "Credits", usedPercent: 10 }],
          },
        ],
        balances: [
          {
            id: "deepseek:DeepSeek",
            provider: "deepseek",
            label: "DeepSeek",
            balance: "¥41.79",
            split: [{ label: "Granted", text: "¥4.03" }],
            checkedAt: "2026-12-01T12:00:00.000Z",
          },
        ],
      };
      const homeMagpie = {
        id: UsageLimitSourceId.make("magpie-auto"),
        kind: "magpie" as const,
        label: "Magpie",
        checkedAt: "2026-12-01T12:05:00.000Z",
        accounts: [],
        quotaAccounts: [
          {
            id: "workbuddy:alice",
            label: "WorkBuddy \u00b7 Alice",
            windows: [{ id: "credits", kind: "monthly" as const, label: "Credits", usedPercent: 8 }],
          },
          {
            id: "workbuddy:bob",
            label: "WorkBuddy \u00b7 Bob",
            windows: [{ id: "credits", kind: "monthly" as const, label: "Credits", usedPercent: 0 }],
          },
          {
            id: "workbuddy_ai:carol@example.com",
            label: "WorkBuddy AI \u00b7 carol@example.com",
            windows: [{ id: "credits", kind: "monthly" as const, label: "Credits", usedPercent: 4 }],
          },
        ],
        balances: [
          {
            id: "deepseek:DeepSeek",
            provider: "deepseek",
            label: "DeepSeek",
            balance: "¥42.10",
            split: [{ label: "Granted", text: "¥4.03" }],
            checkedAt: "2026-12-01T12:05:00.000Z",
          },
        ],
      };
      const presentations = new Map([
        [
          EnvironmentId.make("work"),
          {
            entry: { target: { label: "Work" } },
            serverConfig: { providers: [], usageLimitSources: [workMagpie] },
          },
        ],
        [
          EnvironmentId.make("home"),
          {
            entry: { target: { label: "Home" } },
            serverConfig: { providers: [], usageLimitSources: [homeMagpie] },
          },
        ],
      ]);

      const groups = collectMergedMagpieQuotaGroups(presentations);
      expect(groups).toHaveLength(2);
      expect(groups[0]?.label).toBe("WorkBuddy");
      expect(groups[0]?.accounts).toHaveLength(2);
      expect(groups[0]?.accounts[0]).toMatchObject({
        accountLabel: "Alice",
        environments: ["Work", "Home"],
      });
      expect(groups[0]?.accounts[0]?.windows[0]?.usedPercent).toBe(8);
      expect(groups[0]?.accounts[1]?.accountLabel).toBe("Bob");
      expect(groups[1]?.label).toBe("WorkBuddy AI");
      expect(groups[1]?.accounts).toHaveLength(1);
      expect(groups[1]?.accounts[0]?.accountLabel).toBe("carol@example.com");

      const balances = collectMergedUsageLimitBalances(presentations);
      expect(balances).toHaveLength(1);
      expect(balances[0]?.entry.label).toBe("DeepSeek");
      expect(balances[0]?.entry.balance).toBe("¥42.10");
      expect(balances[0]?.environments).toEqual(["Work", "Home"]);
    });

    it("preserves redeemable Codex reset credits when a newer Magpie snapshot has read-only credits", () => {
      const codex = ProviderDriverKind.make("codex");
      const nativeCodex = provider({
        driver: codex,
        instanceId: ProviderInstanceId.make("codex"),
        auth: { status: "authenticated", email: "user@example.com" },
        usageLimits: {
          checkedAt: "2026-12-21T10:00:00.000Z",
          windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 20 }],
          resetCredits: {
            availableCount: 2,
            nextExpiresAt: "2026-12-30T00:00:00.000Z",
            options: [
              {
                creditId: "reset-1",
                label: "Session reset",
                description: "Clears session window",
                availableCount: 2,
              },
            ],
          },
        },
      });
      const magpieSource = {
        id: UsageLimitSourceId.make("magpie"),
        kind: "magpie" as const,
        label: "Magpie",
        checkedAt: "2026-12-21T10:02:00.000Z",
        accounts: [
          {
            id: "codex:user@example.com",
            driver: codex,
            email: "user@example.com",
            usageLimits: {
              checkedAt: "2026-12-21T10:02:00.000Z",
              windows: [
                { id: "primary", kind: "session" as const, label: "Session", usedPercent: 25 },
              ],
              resetCredits: {
                availableCount: 2,
                nextExpiresAt: "2026-12-30T00:00:00.000Z",
              },
            },
          },
        ],
      };
      const [account] = collectLimitAccounts(
        new Map([
          [
            EnvironmentId.make("work"),
            {
              entry: { target: { label: "Work" } },
              serverConfig: { providers: [nativeCodex], usageLimitSources: [magpieSource] },
            },
          ],
        ]),
      );
      expect(account?.redeem).toEqual({
        environmentId: EnvironmentId.make("work"),
        input: { instanceId: ProviderInstanceId.make("codex") },
      });
      expect(account?.limits.resetCredits?.options).toHaveLength(1);
      expect(account?.limits.windows[0]?.usedPercent).toBe(25);
    });

    it("avoids duplicate Grok Build bars across native buckets and Magpie subscription, unions Claude extra windows, and respects Magpie grace", () => {
      const cursor = ProviderDriverKind.make("cursor");
      const claude = ProviderDriverKind.make("claudeAgent");
      const resetsAt = "2026-12-25T02:10:42.000Z";
      const nativeGrokBuild = provider({
        driver: cursor,
        instanceId: ProviderInstanceId.make("cursor"),
        displayName: "Grok Build",
        auth: { status: "authenticated", email: "user@example.com" },
        usageLimits: {
          checkedAt: "2026-12-21T11:00:00.000Z",
          windows: [
            {
              id: "autoPercentUsed",
              kind: "monthly",
              label: "Cursor Models",
              usedPercent: 25,
              resetsAt,
            },
            {
              id: "totalPercentUsed",
              kind: "monthly",
              label: "Overall",
              usedPercent: 25,
              resetsAt,
            },
          ],
        },
      });
      const freshMagpieGrok = {
        id: UsageLimitSourceId.make("magpie"),
        kind: "magpie" as const,
        label: "Magpie",
        checkedAt: "2026-12-21T10:55:00.000Z",
        accounts: [
          {
            id: "grok:user@example.com",
            driver: cursor,
            email: "user@example.com",
            usageLimits: {
              checkedAt: "2026-12-21T10:55:00.000Z",
              windows: [
                {
                  id: "subscription",
                  kind: "weekly" as const,
                  label: "Weekly",
                  usedPercent: 25,
                  resetsAt,
                },
              ],
            },
          },
        ],
      };
      const mergedAccounts = collectLimitAccounts(
        new Map([
          [
            EnvironmentId.make("work"),
            {
              entry: { target: { label: "Work" } },
              serverConfig: { providers: [nativeGrokBuild], usageLimitSources: [freshMagpieGrok] },
            },
          ],
        ]),
      );
      expect(mergedAccounts).toHaveLength(1);
      expect(mergedAccounts[0]?.limits.checkedAt).toBe("2026-12-21T10:55:00.000Z");
      expect(mergedAccounts[0]?.limits.windows.map((w) => w.id)).toEqual(["subscription"]);
      const [cursorPool] = collectLimitPools(mergedAccounts, Date.parse("2026-12-21T11:00:00.000Z"));
      expect(displayLimitWindows(cursorPool!).map((w) => w.id)).toEqual(["subscription"]);

      const staleMagpieGrok = {
        ...freshMagpieGrok,
        checkedAt: "2026-12-21T09:00:00.000Z",
        accounts: [
          {
            ...freshMagpieGrok.accounts[0]!,
            usageLimits: {
              ...freshMagpieGrok.accounts[0]!.usageLimits,
              checkedAt: "2026-12-21T09:00:00.000Z",
            },
          },
        ],
      };
      const mergedStaleAccounts = collectLimitAccounts(
        new Map([
          [
            EnvironmentId.make("work"),
            {
              entry: { target: { label: "Work" } },
              serverConfig: { providers: [nativeGrokBuild], usageLimitSources: [staleMagpieGrok] },
            },
          ],
        ]),
      );
      expect(mergedStaleAccounts[0]?.limits.checkedAt).toBe("2026-12-21T11:00:00.000Z");
      const [stalePool] = collectLimitPools(
        mergedStaleAccounts,
        Date.parse("2026-12-21T11:00:00.000Z"),
      );
      expect(displayLimitWindows(stalePool!).map((w) => w.id)).toEqual(["autoPercentUsed"]);

      const nativeClaude = provider({
        driver: claude,
        instanceId: ProviderInstanceId.make("claude"),
        auth: { status: "authenticated", email: "user@example.com" },
        usageLimits: {
          checkedAt: "2026-12-21T11:00:00.000Z",
          windows: [
            { id: "five_hour", kind: "session", label: "Session", usedPercent: 10 },
            { id: "monthly_spend", kind: "monthly", label: "Extra usage", usedPercent: 5 },
          ],
        },
      });
      const magpieClaude = {
        id: UsageLimitSourceId.make("magpie"),
        kind: "magpie" as const,
        label: "Magpie",
        checkedAt: "2026-12-21T10:58:00.000Z",
        accounts: [
          {
            id: "claude:user@example.com",
            driver: claude,
            email: "user@example.com",
            usageLimits: {
              checkedAt: "2026-12-21T10:58:00.000Z",
              windows: [
                { id: "five_hour", kind: "session" as const, label: "Session", usedPercent: 12 },
              ],
            },
          },
        ],
      };
      const [mergedClaude] = collectLimitAccounts(
        new Map([
          [
            EnvironmentId.make("work"),
            {
              entry: { target: { label: "Work" } },
              serverConfig: { providers: [nativeClaude], usageLimitSources: [magpieClaude] },
            },
          ],
        ]),
      );
      expect(mergedClaude?.limits.windows.map((w) => w.id)).toEqual(["five_hour", "monthly_spend"]);
    });

    it("suppresses redundant native/shared-source/mobile failures when another device holds fresh data", () => {
      const checkNow = Date.parse("2026-12-21T11:10:00.000Z");
      const codex = ProviderDriverKind.make("codex");
      const muse = ProviderDriverKind.make("muse");
      const failingNativeCodex = provider({
        driver: codex,
        instanceId: ProviderInstanceId.make("codex"),
        displayName: "Codex",
        auth: { status: "authenticated", email: "same@example.com" },
        usageLimits: {
          checkedAt: "2026-12-21T11:05:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed", message: "Could not read limits." },
        },
      });
      const healthyNativeCodex = provider({
        driver: codex,
        instanceId: ProviderInstanceId.make("codex"),
        displayName: "Codex",
        auth: { status: "authenticated", email: "same@example.com" },
        usageLimits: {
          checkedAt: "2026-12-21T11:08:00.000Z",
          windows: [{ id: "primary", kind: "session", label: "Session", usedPercent: 30 }],
        },
      });
      const failingMuse = provider({
        driver: muse,
        instanceId: ProviderInstanceId.make("muse"),
        displayName: "Muse Code",
        auth: { status: "authenticated" },
        usageLimits: {
          checkedAt: "2026-12-21T11:05:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed", message: "Could not read limits." },
        },
      });
      const healthyMuse = provider({
        driver: muse,
        instanceId: ProviderInstanceId.make("muse"),
        displayName: "Muse Code",
        auth: { status: "authenticated" },
        usageLimits: {
          checkedAt: "2026-12-21T11:08:00.000Z",
          windows: [{ id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 10 }],
        },
      });
      const remoteHealthy = {
        id: UsageLimitSourceId.make("magpie-remote"),
        kind: "magpie" as const,
        label: "Magpie",
        endpoint: "http://100.64.0.2:3100",
        checkedAt: "2026-12-21T11:08:00.000Z",
        accounts: [
          {
            id: "codex:same@example.com",
            driver: codex,
            email: "same@example.com",
            usageLimits: {
              checkedAt: "2026-12-21T11:08:00.000Z",
              windows: [
                { id: "primary", kind: "session" as const, label: "Session", usedPercent: 30 },
              ],
            },
          },
        ],
      };
      const remoteFailed = {
        id: UsageLimitSourceId.make("magpie-remote"),
        kind: "magpie" as const,
        label: "Magpie",
        endpoint: "http://100.64.0.2:3100",
        checkedAt: "2026-12-21T11:09:00.000Z",
        accounts: [],
        error: "Magpie gateway is not reachable.",
      };

      const envA = EnvironmentId.make("work");
      const envB = EnvironmentId.make("home");
      const coveredMap = new Map([
        [
          envA,
          {
            entry: { target: { label: "Work" } },
            serverConfig: { providers: [healthyNativeCodex], usageLimitSources: [remoteHealthy] },
          },
        ],
        [
          envB,
          {
            entry: { target: { label: "Home" } },
            serverConfig: { providers: [failingNativeCodex], usageLimitSources: [remoteFailed] },
          },
        ],
      ]);
      expect(collectLimitNotices(coveredMap, undefined, checkNow)).toEqual([]);
      expect(isEnvironmentLimitsFailureCovered(coveredMap, envB, checkNow)).toBe(true);

      const staleNow = Date.parse("2026-12-21T14:00:00.000Z");
      expect(collectLimitNotices(coveredMap, undefined, staleNow).length).toBeGreaterThan(0);
      expect(isEnvironmentLimitsFailureCovered(coveredMap, envB, staleNow)).toBe(false);

      const museMap = new Map([
        [
          envA,
          {
            entry: { target: { label: "Work" } },
            serverConfig: { providers: [healthyMuse], usageLimitSources: [] },
          },
        ],
        [
          envB,
          {
            entry: { target: { label: "Home" } },
            serverConfig: { providers: [failingMuse], usageLimitSources: [] },
          },
        ],
      ]);
      expect(collectLimitNotices(museMap, undefined, checkNow)).toEqual([
        "Home \u00b7 Muse Code: Could not read limits.",
      ]);
      expect(isEnvironmentLimitsFailureCovered(museMap, envB, checkNow)).toBe(false);

      const clonedFailA = {
        id: "codex:bad@example.com",
        driver: codex,
        email: "bad@example.com",
        usageLimits: {
          checkedAt: "2026-12-21T11:09:00.000Z",
          windows: [],
          unavailable: { reason: "probeFailed" as const, message: "HTTP 429" },
        },
      };
      const clonedFailB = structuredClone(clonedFailA);
      const groupedMap = new Map([
        [
          envA,
          {
            entry: { target: { label: "Work" } },
            serverConfig: {
              providers: [],
              usageLimitSources: [
                {
                  id: UsageLimitSourceId.make("m"),
                  kind: "magpie" as const,
                  label: "Magpie",
                  checkedAt: "2026-12-21T11:09:00.000Z",
                  accounts: [clonedFailA],
                },
              ],
            },
          },
        ],
        [
          envB,
          {
            entry: { target: { label: "Home" } },
            serverConfig: {
              providers: [],
              usageLimitSources: [
                {
                  id: UsageLimitSourceId.make("m"),
                  kind: "magpie" as const,
                  label: "Magpie",
                  checkedAt: "2026-12-21T11:09:00.000Z",
                  accounts: [clonedFailB],
                },
              ],
            },
          },
        ],
      ]);
      expect(collectLimitNotices(groupedMap, undefined, checkNow)).toEqual([
        "Codex \u00b7 bad@example.com (Magpie \u00b7 Work, Home): HTTP 429",
      ]);
    });
  });
});
