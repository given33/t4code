import type { HttpQuotaAccount, UsageLimitSourceBalance, UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2FallbackOrigin } from "@t3tools/contracts/orchestrationV2";
import { type ServerSettings, resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";

import {
  CURSOR_NATIVE_BUCKET_IDS,
  accountKeyResolver,
  exhaustedUsageWindow,
  hasDuplicateCursorTotalWindows,
  type LimitPresentations,
  nativeReport,
  remainingPercent,
  resolveLimitPresentationLabel,
} from "../usageLimits.ts";

const MINUTE = 60_000;

export function modelUsageWindows(provider: ServerProvider | undefined, model: string) {
  const windows = provider?.usageLimits?.windows ?? [];
  return windows.filter((window) => {
    if (window.modelIds && !window.modelIds.includes(model)) return false;
    if (window.providerIds && !window.providerIds.includes(model.split("/")[0] ?? "")) return false;
    switch (provider?.driver) {
      case "cursor": {
        const hasNativeBucket = windows.some((entry) => CURSOR_NATIVE_BUCKET_IDS.has(entry.id));
        const hasSplitBuckets =
          windows.some((entry) => entry.id === "apiPercentUsed") &&
          windows.some((entry) => entry.id === "autoPercentUsed");
        const hideTotal = hasSplitBuckets || hasDuplicateCursorTotalWindows(windows);
        return (
          window.id === "apiPercentUsed" ||
          (!hasNativeBucket && window.id === "subscription") ||
          (!hideTotal && window.id === "totalPercentUsed") ||
          (/^(auto|default|grok|composer)/.test(model) && window.id === "autoPercentUsed")
        );
      }
      case "antigravity": {
        // A saved default is an alias of the model the instance advertises as its default.
        const slug = provider.models.find((entry) => entry.aliases?.includes(model))?.slug ?? model;
        const family = slug.match(/^(gemini|claude|gpt)-/)?.[1];
        const pool = window.id.match(/^(gemini|claude|gpt|3p)-/)?.[1];
        return (
          pool === undefined ||
          family === undefined ||
          pool === family ||
          (pool === "3p" && (family === "claude" || family === "gpt"))
        );
      }
      case "codex":
        // Seat-based plans spend credits only past their plan windows.
        return (
          window.id !== "individual" ||
          !windows.some((entry) => entry.id === "primary" || entry.id === "secondary")
        );
      case "opencode":
        return !window.id.startsWith("go_") || model.startsWith("opencode-go/");
      default:
        return true;
    }
  });
}

/** Default cooldown when a provider without a live usage API hits a limit with no `resetAt`. */
export const DEFAULT_UNKNOWN_RESET_COOLDOWN_MS = 15 * MINUTE;

export interface UsageLimitCooldownEntry {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly failedAtMs: number;
  readonly resetsAtMs: number;
  readonly resetAt: string | null;
}

function activeUsageLimitCooldown(
  cooldowns: readonly UsageLimitCooldownEntry[] | undefined,
  selection: Pick<ModelSelection, "instanceId" | "model">,
  now: number,
): UsageLimitCooldownEntry | null {
  if (!cooldowns || cooldowns.length === 0) return null;
  let active: UsageLimitCooldownEntry | null = null;
  for (const entry of cooldowns) {
    if (
      entry.instanceId === selection.instanceId &&
      entry.model === selection.model &&
      entry.resetsAtMs > now &&
      (active === null || entry.resetsAtMs > active.resetsAtMs)
    ) {
      active = entry;
    }
  }
  return active;
}

export function isModelSelectionExhausted(input: {
  readonly selection: Pick<ModelSelection, "instanceId" | "model">;
  readonly providers: readonly ServerProvider[];
  readonly now: number;
  readonly cooldowns?: readonly UsageLimitCooldownEntry[] | undefined;
}): { readonly provider: ServerProvider; readonly resetAt: string | null } | null {
  const provider = input.providers.find((entry) => entry.instanceId === input.selection.instanceId);
  if (!provider) return null;
  const window = exhaustedUsageWindow(provider, input.now, input.selection.model);
  if (window) {
    return { provider, resetAt: window.resetsAt ?? null };
  }
  const cooldown = activeUsageLimitCooldown(input.cooldowns, input.selection, input.now);
  if (cooldown) {
    return { provider, resetAt: cooldown.resetAt };
  }
  return null;
}

export function isModelSelectionUsable(input: {
  readonly selection: Pick<ModelSelection, "instanceId" | "model">;
  readonly providers: readonly ServerProvider[];
  readonly now: number;
  readonly settings?: ServerSettings | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly cooldowns?: readonly UsageLimitCooldownEntry[] | undefined;
}): boolean {
  const provider = input.providers.find((entry) => entry.instanceId === input.selection.instanceId);
  if (
    !provider?.enabled ||
    !provider.installed ||
    provider.auth.status === "unauthenticated" ||
    !isProviderAvailable(provider)
  ) {
    return false;
  }
  if (
    input.settings &&
    !resolveProjectProviderInstanceEnabled(
      input.settings,
      input.projectId ?? null,
      provider.instanceId,
    )
  ) {
    return false;
  }
  return isModelSelectionExhausted(input) === null;
}

export function isFallbackOriginRestorable(input: {
  readonly fallbackOrigin: OrchestrationV2FallbackOrigin;
  readonly providers: readonly ServerProvider[];
  readonly now: number;
  readonly settings?: ServerSettings | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly cooldowns?: readonly UsageLimitCooldownEntry[] | undefined;
}): boolean {
  const { fallbackOrigin, providers, now, settings, projectId, cooldowns } = input;
  if (fallbackOrigin.resetAt !== null) {
    const resetMs = Date.parse(fallbackOrigin.resetAt);
    if (Number.isFinite(resetMs) && now < resetMs) return false;
  }
  if (
    !isModelSelectionUsable({
      selection: fallbackOrigin.originSelection,
      providers,
      now,
      settings,
      projectId,
      cooldowns,
    })
  ) {
    return false;
  }
  if (fallbackOrigin.resetAt === null) {
    const originProvider = providers.find(
      (entry) => entry.instanceId === fallbackOrigin.originSelection.instanceId,
    );
    const switchedAtMs = Date.parse(fallbackOrigin.switchedAt);
    const hasLiveWindows =
      (originProvider?.usageLimits?.windows.length ?? 0) > 0 &&
      originProvider?.usageLimits?.unavailable === undefined;
    if (hasLiveWindows) {
      const checkedAtMs = Date.parse(originProvider?.usageLimits?.checkedAt ?? "");
      if (!Number.isFinite(checkedAtMs) || checkedAtMs <= switchedAtMs) return false;
    } else if (
      !Number.isFinite(switchedAtMs) ||
      now < switchedAtMs + DEFAULT_UNKNOWN_RESET_COOLDOWN_MS
    ) {
      return false;
    }
  }
  return true;
}

export interface AccountChoiceInput {
  readonly providers: readonly ServerProvider[];
  readonly now: number;
  readonly settings?: ServerSettings;
  readonly projectId?: ProjectId | null;
  readonly cooldowns?: readonly UsageLimitCooldownEntry[] | undefined;
}

export function isUsableSelection(candidate: ModelSelection, input: AccountChoiceInput) {
  return isModelSelectionUsable({
    selection: candidate,
    providers: input.providers,
    now: input.now,
    settings: input.settings,
    projectId: input.projectId,
    cooldowns: input.cooldowns,
  });
}

/**
 * With `fallbackToAvailableAccounts` on and the selection's account out of usage (`exhausted`
 * when a turn just said so), the same model on another account with usage left, else another
 * provider's default model.
 */
export function availableAccountSelection(
  input: AccountChoiceInput & { readonly selection: ModelSelection; readonly exhausted?: boolean },
): ModelSelection | null {
  if (!input.settings?.fallbackToAvailableAccounts) return null;
  const provider = input.providers.find((entry) => entry.instanceId === input.selection.instanceId);
  if (!provider) return null;
  if (!input.exhausted && !exhaustedUsageWindow(provider, input.now, input.selection.model)) {
    return null;
  }
  return (
    automaticFallbackSelections(input.selection, provider, input.providers, input.now).find(
      (candidate) => isUsableSelection(candidate, input),
    ) ?? null
  );
}

/** Other accounts of the exhausted provider first, then other providers, most headroom first. */
function automaticFallbackSelections(
  selection: ModelSelection,
  exhausted: ServerProvider,
  providers: readonly ServerProvider[],
  now: number,
): ModelSelection[] {
  // Only accounts that report limits: an unknown balance could be pay-per-use or already spent.
  const headroom = (entry: ServerProvider, model: string) => {
    const windows = entry.usageLimits?.unavailable ? [] : modelUsageWindows(entry, model);
    if (windows.length === 0) return null;
    const left = windows.map((window) =>
      window.resetsAt && Date.parse(window.resetsAt) <= now ? 100 : remainingPercent(window),
    );
    return entry.driver === "cursor" && /^(auto|default|grok|composer)/.test(model)
      ? Math.max(...left)
      : Math.min(...left);
  };
  const resolveAccountKey = accountKeyResolver(providers.map(nativeReport));
  const exhaustedLogin = resolveAccountKey(nativeReport(exhausted));
  return providers
    .flatMap((entry) => {
      if (
        entry.instanceId === exhausted.instanceId ||
        // Two instances signed in to the same login share one quota.
        (exhaustedLogin !== null && resolveAccountKey(nativeReport(entry)) === exhaustedLogin)
      ) {
        return [];
      }
      const sameDriver = entry.driver === exhausted.driver;
      const model =
        (sameDriver ? entry.models.find((item) => item.slug === selection.model) : undefined) ??
        entry.models.find((item) => item.isDefault) ??
        entry.models[0];
      if (!model) return [];
      const left = headroom(entry, model.slug);
      if (left === null) return [];
      const keepsModel = sameDriver && model.slug === selection.model;
      const candidate: ModelSelection = keepsModel
        ? { ...selection, instanceId: entry.instanceId }
        : { instanceId: entry.instanceId, model: model.slug };
      return [{ candidate, sameDriver, keepsModel, left }];
    })
    .sort(
      (a, b) =>
        Number(b.sameDriver) - Number(a.sameDriver) ||
        Number(b.keepsModel) - Number(a.keepsModel) ||
        b.left - a.left,
    )
    .map(({ candidate }) => candidate);
}

export interface UsageLimitBalanceSource {
  readonly key: string;
  readonly sourceId: UsageLimitSourceSnapshot["id"];
  readonly label: string;
  readonly balances: ReadonlyArray<UsageLimitSourceBalance>;
}

export function collectUsageLimitBalances(
  presentations: LimitPresentations,
): readonly UsageLimitBalanceSource[] {
  return [...presentations].flatMap(([environmentId, presentation]) =>
    (presentation.serverConfig?.usageLimitSources ?? []).flatMap((source) =>
      source.balances?.length
        ? [
            {
              key: `${environmentId}:${source.id}`,
              sourceId: source.id,
              label:
                presentations.size > 1
                  ? `${resolveLimitPresentationLabel(presentation)} · ${source.label}`
                  : source.label,
              balances: source.balances,
            },
          ]
        : [],
    ),
  );
}

export interface MergedExtraQuotaAccount {
  readonly key: string;
  readonly id: string;
  readonly label: string;
  readonly accountLabel: string | null;
  readonly windows: HttpQuotaAccount["windows"];
  readonly checkedAt: string;
  readonly environments: readonly string[];
}

export interface MergedExtraQuotaGroup {
  readonly key: string;
  readonly label: string;
  readonly accounts: readonly MergedExtraQuotaAccount[];
}

function splitQuotaAccountLabel(label: string): {
  readonly serviceName: string;
  readonly accountLabel: string | null;
} {
  const separator = " · ";
  const index = label.indexOf(separator);
  if (index <= 0) {
    return { serviceName: label.trim(), accountLabel: null };
  }
  const serviceName = label.slice(0, index).trim();
  const accountLabel = label.slice(index + separator.length).trim() || null;
  return { serviceName: serviceName || label.trim(), accountLabel };
}

/** Deduplicates Magpie extra quota accounts across environments by account identity and groups them by service. */
export function collectMergedMagpieQuotaGroups(
  presentations: LimitPresentations,
): readonly MergedExtraQuotaGroup[] {
  const accountsByKey = new Map<
    string,
    {
      readonly key: string;
      serviceName: string;
      id: string;
      label: string;
      accountLabel: string | null;
      windows: HttpQuotaAccount["windows"];
      checkedAt: string;
      checkedAtMs: number;
      environments: string[];
    }
  >();

  for (const [, presentation] of presentations) {
    const envLabel = resolveLimitPresentationLabel(presentation);
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.kind !== "magpie" || !source.quotaAccounts?.length) continue;
      const checkedAtMs = Date.parse(source.checkedAt);
      for (const account of source.quotaAccounts) {
        const { serviceName, accountLabel } = splitQuotaAccountLabel(account.label);
        const key = accountLabel
          ? `${serviceName.toLowerCase()}:${accountLabel.toLowerCase()}`
          : account.id.trim().toLowerCase();
        const existing = accountsByKey.get(key);
        if (!existing) {
          accountsByKey.set(key, {
            key,
            serviceName,
            id: account.id,
            label: account.label,
            accountLabel,
            windows: account.windows,
            checkedAt: source.checkedAt,
            checkedAtMs,
            environments: [envLabel],
          });
          continue;
        }
        if (!existing.environments.includes(envLabel)) {
          existing.environments.push(envLabel);
        }
        const hasMoreWindows = existing.windows.length === 0 && account.windows.length > 0;
        const fresher =
          account.windows.length > 0 &&
          Number.isFinite(checkedAtMs) &&
          (!Number.isFinite(existing.checkedAtMs) || checkedAtMs > existing.checkedAtMs);
        if (hasMoreWindows || fresher) {
          existing.serviceName = serviceName;
          existing.id = account.id;
          existing.label = account.label;
          existing.accountLabel = accountLabel;
          existing.windows = account.windows;
          existing.checkedAt = source.checkedAt;
          existing.checkedAtMs = checkedAtMs;
        }
      }
    }
  }

  const groups = new Map<
    string,
    {
      readonly key: string;
      readonly label: string;
      readonly accounts: MergedExtraQuotaAccount[];
    }
  >();
  for (const entry of accountsByKey.values()) {
    const groupKey = entry.serviceName.toLowerCase();
    const account: MergedExtraQuotaAccount = {
      key: entry.key,
      id: entry.id,
      label: entry.label,
      accountLabel: entry.accountLabel,
      windows: entry.windows,
      checkedAt: entry.checkedAt,
      environments: entry.environments,
    };
    const group = groups.get(groupKey);
    if (group) {
      group.accounts.push(account);
    } else {
      groups.set(groupKey, {
        key: groupKey,
        label: entry.serviceName,
        accounts: [account],
      });
    }
  }
  return [...groups.values()];
}

export interface MergedUsageLimitBalance {
  readonly key: string;
  readonly entry: UsageLimitSourceBalance;
  readonly environments: readonly string[];
}

/** Deduplicates API credit balances across environments by balance identity, keeping the freshest reading. */
export function collectMergedUsageLimitBalances(
  presentations: LimitPresentations,
): readonly MergedUsageLimitBalance[] {
  const merged = new Map<
    string,
    {
      readonly key: string;
      entry: UsageLimitSourceBalance;
      checkedAtMs: number;
      environments: string[];
    }
  >();

  for (const [, presentation] of presentations) {
    const envLabel = resolveLimitPresentationLabel(presentation);
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (!source.balances?.length) continue;
      for (const entry of source.balances) {
        const providerKey = entry.provider.trim().toLowerCase();
        const labelKey = entry.label.trim().toLowerCase();
        const key =
          providerKey && labelKey
            ? `${providerKey}:${labelKey}`
            : entry.id.trim().toLowerCase() || `${providerKey}:${labelKey}`;
        const checkedAtMs = Date.parse(entry.checkedAt ?? source.checkedAt);
        const existing = merged.get(key);
        if (!existing) {
          merged.set(key, {
            key,
            entry,
            checkedAtMs,
            environments: [envLabel],
          });
          continue;
        }
        if (!existing.environments.includes(envLabel)) {
          existing.environments.push(envLabel);
        }
        if (
          Number.isFinite(checkedAtMs) &&
          (!Number.isFinite(existing.checkedAtMs) || checkedAtMs > existing.checkedAtMs)
        ) {
          existing.entry = entry;
          existing.checkedAtMs = checkedAtMs;
        }
      }
    }
  }

  return [...merged.values()].map(({ key, entry, environments }) => ({
    key,
    entry,
    environments,
  }));
}

export function nativeOnlyDriversForEnvironment(
  providers: readonly ServerProvider[],
): Set<ServerProvider["driver"]> {
  const enabledByDriver = new Map<ServerProvider["driver"], ServerProvider[]>();
  for (const provider of providers) {
    if (!provider.enabled) continue;
    const list = enabledByDriver.get(provider.driver);
    if (list) list.push(provider);
    else enabledByDriver.set(provider.driver, [provider]);
  }
  const nativeOnly = new Set<ServerProvider["driver"]>();
  for (const [driver, list] of enabledByDriver) {
    if (list.length > 0 && list.every((provider) => provider.usageLimitSource === "native")) {
      nativeOnly.add(driver);
    }
  }
  return nativeOnly;
}
