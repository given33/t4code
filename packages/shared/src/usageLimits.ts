import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  UsageLimitsReport,
  ProviderConsumeResetCreditInput,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceAccount,
  UsageLimitSourceSnapshot,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts/providerUsageLimits";
import {
  type ServerProviderSlashCommand,
  type ServerProvider,
  isProviderAvailable,
} from "@t3tools/contracts/server";
import { type ServerSettings } from "@t3tools/contracts/settings";

import * as DateTime from "effect/DateTime";

import { isLocalLoopbackHost, isWildcardHost } from "./hostClassification.ts";
import {
  type AccountChoiceInput,
  availableAccountSelection,
  isModelSelectionExhausted,
  isUsableSelection,
  modelUsageWindows,
  nativeOnlyDriversForEnvironment,
} from "./t4/usageLimits.ts";

export * from "./t4/usageLimits.ts";

const MINUTE = 60_000;
const MAGPIE_SSOT_GRACE_MS = 10 * MINUTE;
const LIMIT_COVERAGE_STALE_MS = 60 * MINUTE;

const safeTimestampMs = (iso: string | undefined): number => {
  if (!iso) return Number.NEGATIVE_INFINITY;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
};

const ACTIONABLE_AUTH_FAILURE_PATTERN =
  /sign[- ]?in|expired|re-?auth|unauthorized|logged out|add the account again|http 401/i;

export function isActionableAuthLimitFailure(message: string | undefined): boolean {
  return message !== undefined && ACTIONABLE_AUTH_FAILURE_PATTERN.test(message);
}

// Seat-based Codex plans spend credits only after their plan windows. An empty
// credit balance is a hard limit only on plans without those windows.
export function planUsageWindows(
  driver: string | undefined,
  windows: ReadonlyArray<ServerProviderUsageWindow>,
) {
  return driver === "codex" && windows.some(({ id }) => id === "primary" || id === "secondary")
    ? windows.filter(({ id }) => id !== "individual")
    : windows;
}

const SCOPED_WINDOW_PREFIX = "seven_day_";
const scopeToken = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "_");

export function claudeScopedWindowId(displayName: string): string {
  return `${SCOPED_WINDOW_PREFIX}${scopeToken(displayName)}`;
}

/** A model-scoped weekly allowance blocks only its own model; an unknown model is not blocked. */
export function windowLimitsModel(
  window: Pick<ServerProviderUsageWindow, "id">,
  model: string | null,
): boolean {
  if (!window.id.startsWith(SCOPED_WINDOW_PREFIX)) return true;
  return model !== null && scopeToken(model).includes(window.id.slice(SCOPED_WINDOW_PREFIX.length));
}

export function exhaustedUsageWindow(
  provider: ServerProvider | undefined,
  now: number,
  model?: string | null,
) {
  const windows =
    model === undefined || model === null
      ? planUsageWindows(provider?.driver, provider?.usageLimits?.windows ?? [])
      : modelUsageWindows(provider, model);
  // Claude's monthly spend cap covers extra usage when the account has plan windows.
  const hasClaudePlanWindows =
    provider?.driver === "claudeAgent" &&
    windows.some((window) => window.id === "five_hour" || window.id === "seven_day");
  const exhausted = windows.filter(
    (window) =>
      !(hasClaudePlanWindows && window.id === "monthly_spend") &&
      window.overageAllowed !== true &&
      (window.usedPercent ?? 0) >= 100 &&
      (model == null || window.modelIds === undefined || window.modelIds.includes(model)) &&
      (model == null ||
        window.providerIds === undefined ||
        window.providerIds.includes(model.split("/")[0] ?? "")) &&
      (!window.resetsAt ||
        !Number.isFinite(Date.parse(window.resetsAt)) ||
        Date.parse(window.resetsAt) > now),
  );
  if (model === undefined) return exhausted[0];
  // A null model asks when the first usable pool reopens for the account.
  // Within a pool, every exhausted window must reset before it is usable.
  if (model === null) {
    const limits = exhausted
      .filter((window) => !window.modelIds && !window.providerIds)
      .sort((a, b) => (Date.parse(b.resetsAt ?? "") || 0) - (Date.parse(a.resetsAt ?? "") || 0));
    switch (provider?.driver) {
      case "claudeAgent": {
        // Extra spend is a fallback when the subscription includes rolling allowances.
        const rolling = windows.some(({ id }) => id === "five_hour" || id === "seven_day");
        return limits.find(
          ({ id }) => !id.startsWith("seven_day_") && !(rolling && id === "monthly_spend"),
        );
      }
      case "cursor":
        if (
          !windows.some(({ id }) => id === "apiPercentUsed") ||
          !windows.some(({ id }) => id === "autoPercentUsed")
        )
          return limits.find(({ id }) => id === "totalPercentUsed");
        return limits.filter(({ id }) => id === "apiPercentUsed" || id === "autoPercentUsed")[1];
      case "antigravity": {
        const requiredPools =
          windows.some(({ id }) => id.startsWith("gemini-")) &&
          windows.some(({ id }) => id.startsWith("3p-"))
            ? 2
            : 1;
        const pools = new Set<string>();
        return limits.find(({ id }) => {
          const pool = /^(gemini|3p)-/.exec(id)?.[1];
          if (!pool) return true;
          pools.add(pool);
          return pools.size === requiredPools;
        });
      }
      default:
        return limits[0];
    }
  }
  switch (provider?.driver) {
    case "claudeAgent":
      return exhausted.find((window) => windowLimitsModel(window, model));
    case "cursor": {
      const api = exhausted.find((window) => window.id === "apiPercentUsed");
      const auto = exhausted.find((window) => window.id === "autoPercentUsed");
      const total =
        !windows.some(({ id }) => id === "apiPercentUsed") ||
        !windows.some(({ id }) => id === "autoPercentUsed")
          ? exhausted.find((window) => window.id === "totalPercentUsed")
          : undefined;
      const subscription = exhausted.find((window) => window.id === "subscription");
      return (
        total ?? (/^(auto|default|grok|composer)/.test(model) ? auto && api : api) ?? subscription
      );
    }
    case "antigravity": {
      // `agy usage` meters Gemini and Claude/GPT ("3p-") models in separate buckets.
      // A saved default is an alias of the model the instance advertises as its default.
      const slug = provider.models.find((entry) => entry.aliases?.includes(model))?.slug ?? model;
      const family = slug.match(/^(gemini|claude|gpt)-/)?.[1];
      return exhausted.find((window) => {
        const pool = window.id.match(/^(gemini|3p)-/)?.[1];
        return (
          pool === undefined ||
          family === undefined ||
          (pool === "gemini") === (family === "gemini")
        );
      });
    }
    case "opencode":
      return exhausted.find(
        (window) => !window.id.startsWith("go_") || model.startsWith("opencode-go/"),
      );
    default:
      return exhausted[0];
  }
}

export function resolveNewThreadModelSelection(
  input: AccountChoiceInput & {
    readonly defaultSelection: ModelSelection | null;
    readonly explicitSelection?: ModelSelection | null;
    readonly fallbackSelection: ModelSelection | null;
  },
) {
  const selection = input.explicitSelection ?? input.defaultSelection;
  const unchanged = { selection, fallback: null };
  if (input.explicitSelection || !selection) return unchanged;
  const exhausted = isModelSelectionExhausted({
    selection,
    providers: input.providers,
    now: input.now,
    cooldowns: input.cooldowns,
  });
  if (!exhausted) return unchanged;
  const replacement =
    (input.fallbackSelection && isUsableSelection(input.fallbackSelection, input)
      ? input.fallbackSelection
      : null) ?? availableAccountSelection({ ...input, selection, exhausted: true });
  if (!replacement) return unchanged;
  return {
    selection: replacement,
    fallback: { provider: exhausted.provider, resetsAt: exhausted.resetAt },
  };
}

export const CHATGPT_USAGE_URL = "https://chatgpt.com/#settings/Usage";
export const CHATGPT_USAGE_LIMIT_CODE = "subscription_sharing_usage_limit_exceeded";
/** A ChatGPT Business admin caps plan use in other apps; only the admin can raise it. */
export const CHATGPT_WORKSPACE_USAGE_LIMIT_CODE =
  "subscription_sharing_workplace_individual_usage_limit_exceeded";
/** OpenAI's partner guidelines fix this wording; the user sends it to their admin themselves. */
export const CHATGPT_WORKSPACE_ADMIN_REQUEST =
  "I've reached the limit for using my ChatGPT plan in T4 Code. Could you increase our workspace's usage limits so I can continue?\n\nGo to admin.openai.com → Workspace → Usage limits. Thank you!";

export function usesChatGptSharing(provider: ServerProvider | null | undefined): boolean {
  return provider?.auth.status === "authenticated" && provider.auth.subscriptionSharing === true;
}

export const CURSOR_USAGE_WINDOWS = [
  {
    id: "totalPercentUsed",
    label: "Overall",
    description: "All usage on your plan this billing cycle.",
  },
  {
    id: "autoPercentUsed",
    label: "Cursor Models",
    description: "Grok, Composer, and Auto use this allowance.",
  },
  {
    id: "apiPercentUsed",
    label: "Other Models",
    description: "Usage allowance for third-party models such as Claude, GPT, and Gemini.",
  },
] as const;

export function cursorUsageWindowDetails(id: string, pool: LimitPool) {
  const details = CURSOR_USAGE_WINDOWS.find((window) => window.id === id);
  return details &&
    ((pool.windows.length === 1 && id === "totalPercentUsed") || hasDuplicateCursorTotal(pool))
    ? { ...details, label: null, description: undefined }
    : details;
}

function cursorUsageWindowRank(id: string): number {
  const rank = CURSOR_USAGE_WINDOWS.findIndex((window) => window.id === id);
  return rank < 0 ? CURSOR_USAGE_WINDOWS.length : rank;
}

export function providersWithLimits(
  providers: readonly ServerProvider[],
): readonly ServerProvider[] {
  return providers.filter(
    (provider) =>
      provider.enabled &&
      provider.installed &&
      isProviderAvailable(provider) &&
      provider.usageLimits !== undefined,
  );
}

export type LimitPresentation = {
  readonly label?: string | undefined;
  readonly entry: { readonly target: { readonly label: string } };
  readonly serverConfig: {
    readonly providers: readonly ServerProvider[];
    readonly usageLimitSources?: UsageLimitSourceSnapshots | undefined;
    readonly settings?:
      | {
          readonly usageLimitsDisplay?: ServerSettings["usageLimitsDisplay"] | undefined;
        }
      | undefined;
  } | null;
};

export type LimitPresentations = ReadonlyMap<EnvironmentId, LimitPresentation>;

export function resolveLimitPresentationLabel(presentation: LimitPresentation): string {
  const resolved = presentation.label?.trim();
  if (resolved) return resolved;
  return presentation.entry.target.label;
}

export function collectExternalUsageLinks(
  presentations: LimitPresentations,
  accountLabel = (provider: string, environment: string) => `${provider} on ${environment}`,
) {
  const links = new Map<
    string,
    {
      readonly label: string;
      readonly url: string;
      readonly driver: ServerProvider["driver"];
      readonly message: string | undefined;
      readonly accounts: readonly string[];
    }
  >();
  for (const presentation of presentations.values()) {
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const external = provider.usageLimits?.externalUsage;
      if (external && provider.auth.status !== "unauthenticated") {
        const account = accountLabel(
          provider.displayName ?? provider.instanceId,
          resolveLimitPresentationLabel(presentation),
        );
        const key = `${provider.driver}\0${external.url}`;
        const existing = links.get(key);
        links.set(key, {
          ...external,
          driver: provider.driver,
          message: existing?.message ?? provider.usageLimits?.unavailable?.message,
          accounts: [...new Set([...(existing?.accounts ?? []), account])],
        });
      }
    }
  }
  return [...links.values()];
}

function accountKey(
  driver: ServerProvider["driver"],
  email: string | undefined,
  limits?: ServerProviderUsageLimits,
): string | null {
  const normalizedEmail = email?.trim().toLowerCase();
  if (normalizedEmail) return `${driver}:${normalizedEmail}`;
  return limits?.credentialFingerprint
    ? `${driver}:credential:${limits.credentialFingerprint}`
    : null;
}

interface AccountReport {
  readonly driver: ServerProvider["driver"];
  readonly email?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly usageLimits?: ServerProviderUsageLimits | undefined;
}

export const nativeReport = (provider: ServerProvider): AccountReport => ({
  driver: provider.driver,
  email: provider.auth.email,
  workspaceId: provider.auth.workspaceId,
  usageLimits: provider.usageLimits,
});

// Include every enabled login, even unreadable workspaces.
export function accountKeyResolver(reports: Iterable<AccountReport>) {
  const workspaces = new Map<string, Set<string>>();
  for (const report of reports) {
    const key = accountKey(report.driver, report.email, report.usageLimits);
    if (key && report.workspaceId) {
      workspaces.set(key, (workspaces.get(key) ?? new Set()).add(report.workspaceId));
    }
  }
  return (report: AccountReport): string | null => {
    const key = accountKey(report.driver, report.email, report.usageLimits);
    if (!key) return null;
    if (report.workspaceId) return `${key}:${report.workspaceId}`;
    const known = workspaces.get(key);
    if (!known) return key;
    return known.size === 1 ? `${key}:${[...known][0]}` : null;
  };
}

const hubAccountName = (account: { readonly id: string }) => account.id.replace(/\.json$/i, "");

function limitAccountKeyResolver(presentations: LimitPresentations) {
  return accountKeyResolver(
    [...presentations.values()].flatMap((presentation) => [
      ...(presentation.serverConfig?.providers ?? [])
        .filter((provider) => provider.enabled)
        .map(nativeReport),
      ...(presentation.serverConfig?.usageLimitSources ?? []).flatMap((source) => source.accounts),
    ]),
  );
}

const nativeRowKey = (
  resolveKey: ReturnType<typeof accountKeyResolver>,
  environmentId: EnvironmentId,
  provider: ServerProvider,
) => resolveKey(nativeReport(provider)) ?? `${environmentId}:${provider.instanceId}`;

const hubRowKey = (
  resolveKey: ReturnType<typeof accountKeyResolver>,
  environmentId: EnvironmentId,
  source: UsageLimitSourceSnapshot,
  account: UsageLimitSourceAccount,
) =>
  resolveKey(account) ??
  `${hubIdentity(environmentId, source)}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;

// Source ids are environment-local, so only a remote endpoint names the same hub across environments.
function hubIdentity(environmentId: EnvironmentId, source: UsageLimitSourceSnapshot): string {
  // The server supplies canonical endpoints; native URL polyfills can misparse IPv6 hosts.
  const endpoint = source.endpoint;
  const host = endpoint?.match(/^https?:\/\/(\[[\da-f:.]+\]|[^:/?#@]+)(?::\d+)?(?:\/|$)/)?.[1];
  const local =
    !host ||
    isLocalLoopbackHost(host) ||
    isWildcardHost(host) ||
    // Each machine resolves these to itself too; shared host classification leaves them out.
    /\.localhost\.*$|^\[::ffff:(?:127\.|7f[\da-f]{2}:)/i.test(host);
  return endpoint && !local ? endpoint : `${environmentId}:${source.id}`;
}

export interface LimitAccount {
  readonly key: string;
  /** Environment-independent stable key for persisting cross-device display preferences (aliases, order, hidden metrics). */
  readonly identityKey?: string | undefined;
  readonly driver: ServerProvider["driver"];
  readonly displayName: string | null;
  /** The instance `displayName` came from; merged reports can span several. Absent for hub names. */
  readonly namedBy?:
    | { readonly environmentId: EnvironmentId; readonly instanceId: ProviderInstanceId }
    | undefined;
  readonly email: string | undefined;
  readonly plan: string | undefined;
  readonly accentColor: string | undefined;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly sourceLabel: string | null;
  readonly redeem: {
    readonly environmentId: EnvironmentId;
    readonly input: ProviderConsumeResetCreditInput;
  } | null;
  readonly limits: ServerProviderUsageLimits;
}

export function collectHttpQuotaSources(presentations: Parameters<typeof collectLimitAccounts>[0]) {
  const sources = new Map<
    string,
    { source: UsageLimitSourceSnapshot; environmentLabels: Set<string> }
  >();
  for (const [environmentId, presentation] of presentations) {
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if ((source.kind !== "http" && source.kind !== "magpie") || !source.quotaAccounts?.length) {
        continue;
      }
      const key = hubIdentity(environmentId, source);
      const seen = sources.get(key);
      const environmentLabels = seen?.environmentLabels ?? new Set<string>();
      environmentLabels.add(resolveLimitPresentationLabel(presentation));
      const freshest =
        seen && safeTimestampMs(seen.source.checkedAt) >= safeTimestampMs(source.checkedAt)
          ? seen.source
          : source;
      sources.set(key, { source: freshest, environmentLabels });
    }
  }
  return [...sources].map(([key, { source, environmentLabels }]) => ({
    ...source,
    key,
    label:
      presentations.size > 1 && environmentLabels.size === 1
        ? `${[...environmentLabels][0]} · ${source.label}`
        : source.label,
  }));
}

export const CURSOR_NATIVE_BUCKET_IDS = new Set<string>([
  "totalPercentUsed",
  "autoPercentUsed",
  "apiPercentUsed",
]);

/** True when Cursor reports only `totalPercentUsed` and `autoPercentUsed` with identical readings. */
export function hasDuplicateCursorTotalWindows<
  T extends Pick<ServerProviderUsageWindow, "id" | "kind" | "usedPercent"> & {
    readonly resetsAt?: string | undefined;
  },
>(windows: readonly T[]): boolean {
  const buckets = windows.filter((window) => CURSOR_NATIVE_BUCKET_IDS.has(window.id));
  if (buckets.length !== 2) return false;
  const total = buckets.find((window) => window.id === "totalPercentUsed");
  const auto = buckets.find((window) => window.id === "autoPercentUsed");
  return (
    total !== undefined &&
    auto !== undefined &&
    total.kind === auto.kind &&
    total.usedPercent === auto.usedPercent &&
    total.resetsAt === auto.resetsAt
  );
}

function sameResetMoment(left: string | undefined, right: string | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  return (
    Number.isFinite(leftMs) && Number.isFinite(rightMs) && Math.abs(leftMs - rightMs) <= 2 * MINUTE
  );
}

function mergeLimitWindows(
  driver: ServerProvider["driver"],
  winner: ServerProviderUsageLimits,
  loser: ServerProviderUsageLimits,
): ReadonlyArray<ServerProviderUsageWindow> {
  if (loser.windows.length === 0) return winner.windows;
  const winnerMs = safeTimestampMs(winner.checkedAt);
  const loserMs = safeTimestampMs(loser.checkedAt);
  // Avoid resurrecting hours-old windows from a disconnected device alongside fresh live data.
  if (
    Number.isFinite(winnerMs) &&
    Number.isFinite(loserMs) &&
    winnerMs - loserMs > LIMIT_COVERAGE_STALE_MS
  ) {
    return winner.windows;
  }
  const winnerHasCursorNative =
    driver === "cursor" && winner.windows.some((window) => CURSOR_NATIVE_BUCKET_IDS.has(window.id));
  const winnerHasCursorSubscription =
    driver === "cursor" && winner.windows.some((window) => window.id === "subscription");
  const seen = new Set(winner.windows.map((window) => poolKey(driver, window)));
  const extras: ServerProviderUsageWindow[] = [];
  for (const window of loser.windows) {
    // Cursor dashboard buckets (auto/api/total) and Grok billing (`subscription`) represent the
    // same Grok Build subscription quota from two endpoints; keep only the winning representation.
    if (
      driver === "cursor" &&
      ((winnerHasCursorNative && window.id === "subscription") ||
        (winnerHasCursorSubscription && CURSOR_NATIVE_BUCKET_IDS.has(window.id)))
    ) {
      continue;
    }
    const windowKey = poolKey(driver, window);
    if (seen.has(windowKey)) continue;
    // Guard against cross-source window ID drift (e.g. Magpie slugToken vs native IDs):
    // never duplicate a window with the same kind, usedPercent, and reset timestamp.
    const semanticallyDuplicate = winner.windows.some(
      (existing) =>
        existing.kind === window.kind &&
        Math.round(existing.usedPercent) === Math.round(window.usedPercent) &&
        sameResetMoment(existing.resetsAt, window.resetsAt),
    );
    if (semanticallyDuplicate) continue;
    seen.add(windowKey);
    extras.push(window);
  }
  return extras.length === 0 ? winner.windows : [...winner.windows, ...extras];
}

export function collectLimitAccounts(presentations: LimitPresentations): readonly LimitAccount[] {
  const accounts = new Map<string, LimitAccount>();
  const redeemableCreditSources = new Map<string, LimitAccount>();
  const readonlyCreditSources = new Map<string, LimitAccount>();
  const hubRedeems = new Map<string, LimitAccount>();
  const planSources = new Map<string, LimitAccount>();
  const magpieState = new Map<string, { readonly checkedAtMs: number }>();
  const merge = (key: string, next: LimitAccount, fromMagpie = false) => {
    const nextMs = safeTimestampMs(next.limits.checkedAt);
    // Prefer hub redemption to clear its routing cooldown too; displayed balance still follows the freshest read.
    const previousHub = hubRedeems.get(key);
    if (
      next.redeem &&
      "sourceId" in next.redeem.input &&
      (!previousHub || nextMs > safeTimestampMs(previousHub.limits.checkedAt))
    ) {
      hubRedeems.set(key, next);
    }
    if (next.limits.resetCredits) {
      // Never let Magpie's read-only reset credit count clobber a clickable native/hub credit.
      const targetMap = next.redeem !== null ? redeemableCreditSources : readonlyCreditSources;
      const previousCredit = targetMap.get(key);
      if (!previousCredit || nextMs > safeTimestampMs(previousCredit.limits.checkedAt)) {
        targetMap.set(key, next);
      }
    }
    const previousPlan = planSources.get(key);
    if (next.plan && (!previousPlan || nextMs > safeTimestampMs(previousPlan.limits.checkedAt))) {
      planSources.set(key, next);
    }
    const previous = accounts.get(key);
    if (!previous) {
      if (fromMagpie) magpieState.set(key, { checkedAtMs: nextMs });
      accounts.set(key, next);
      return;
    }
    const prevMs = safeTimestampMs(previous.limits.checkedAt);
    const prevMagpie = magpieState.get(key);
    const prevIsMagpie = prevMagpie !== undefined;
    // Prefer Magpie as SSOT while its reading stays within the freshness grace window;
    // when Magpie is stale/offline past the grace window, let a fresher report take over.
    let fresher: boolean;
    if (fromMagpie && !prevIsMagpie) {
      fresher = nextMs >= prevMs - MAGPIE_SSOT_GRACE_MS;
    } else if (!fromMagpie && prevIsMagpie) {
      fresher = nextMs > prevMs + MAGPIE_SSOT_GRACE_MS;
    } else {
      fresher = nextMs > prevMs;
    }
    if (fromMagpie && (fresher || !prevIsMagpie)) {
      if (fresher) {
        magpieState.set(key, { checkedAtMs: nextMs });
      }
    } else if (!fromMagpie && fresher) {
      magpieState.delete(key);
    }
    const environments = [
      ...previous.environments,
      ...next.environments.filter(
        (candidate) =>
          !previous.environments.some((seen) => seen.environmentId === candidate.environmentId),
      ),
    ];
    const winner = fresher ? next : previous;
    const loser = fresher ? previous : next;
    const redeemableCredit = redeemableCreditSources.get(key);
    const creditSource = redeemableCredit ?? readonlyCreditSources.get(key);
    // A hub e-mail names the account better than the driver's default instance name.
    const hubEmail = [previous, next].some(
      (account) => account.environments.length === 0 && account.email,
    );
    const isDriverName = (name: string | null) =>
      name?.toLowerCase() === PROVIDER_DISPLAY_NAMES[previous.driver]?.toLowerCase();
    const { displayName, namedBy } =
      [previous, next].find(
        (account) => account.displayName && !isDriverName(account.displayName),
      ) ?? (previous.displayName === null ? next : previous);
    const identityKey =
      previous.identityKey &&
      !previous.identityKey.startsWith("instance:") &&
      !previous.identityKey.startsWith("hub:")
        ? previous.identityKey
        : (next.identityKey ?? previous.identityKey);
    const mergedWindows = mergeLimitWindows(previous.driver, winner.limits, loser.limits);
    accounts.set(key, {
      ...previous,
      ...(identityKey ? { identityKey } : {}),
      displayName: hubEmail && isDriverName(displayName) ? null : displayName,
      namedBy,
      plan: planSources.get(key)?.plan ?? previous.plan ?? next.plan,
      accentColor: previous.accentColor ?? next.accentColor,
      environments,
      sourceLabel: environments.length > 0 ? null : (previous.sourceLabel ?? next.sourceLabel),
      redeem:
        hubRedeems.get(key)?.redeem ??
        (creditSource ? creditSource.redeem : (winner.redeem ?? previous.redeem ?? next.redeem)),
      limits: {
        ...winner.limits,
        windows: mergedWindows,
        ...(creditSource?.limits.resetCredits
          ? { resetCredits: creditSource.limits.resetCredits }
          : { resetCredits: undefined }),
      },
    });
  };
  const resolveKey = limitAccountKeyResolver(presentations);
  const nativeOnlyDriversByEnv = new Map<EnvironmentId, Set<ServerProvider["driver"]>>();
  for (const [environmentId, presentation] of presentations) {
    const label = resolveLimitPresentationLabel(presentation);
    const envProviders = presentation.serverConfig?.providers ?? [];
    nativeOnlyDriversByEnv.set(environmentId, nativeOnlyDriversForEnvironment(envProviders));
    const hasMagpieSource = (presentation.serverConfig?.usageLimitSources ?? []).some(
      (source) => source.kind === "magpie",
    );
    for (const provider of providersWithLimits(envProviders)) {
      if (hasMagpieSource && provider.usageLimitSource === "magpie") continue;
      if (!provider.usageLimits || limitsNotice(provider.usageLimits) !== null) continue;
      const resolvedIdentity = resolveKey(nativeReport(provider));
      merge(nativeRowKey(resolveKey, environmentId, provider), {
        key: `${environmentId}:${provider.instanceId}`,
        identityKey: resolvedIdentity ?? `instance:${provider.driver}:${provider.instanceId}`,
        driver: provider.driver,
        displayName: provider.displayName?.trim() || null,
        namedBy: { environmentId, instanceId: provider.instanceId },
        email: provider.auth.email,
        plan: provider.auth.label,
        accentColor: provider.accentColor,
        environments: [{ environmentId, label }],
        sourceLabel: null,
        redeem: { environmentId, input: { instanceId: provider.instanceId } },
        limits: provider.usageLimits,
      });
    }
  }
  const labelEnvironment = presentations.size > 1;
  for (const [environmentId, presentation] of presentations) {
    const nativeOnly = nativeOnlyDriversByEnv.get(environmentId);
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      const sourceLabel = labelEnvironment
        ? `${resolveLimitPresentationLabel(presentation)} · ${source.label}`
        : source.label;
      for (const account of source.accounts) {
        if (source.kind === "magpie" && nativeOnly?.has(account.driver)) continue;
        if (limitsNotice(account.usageLimits) !== null) continue;
        const resolved = resolveKey(account);
        // A resolved account already has an identity; its public key must stay distinct from others'.
        const hub = resolved ? `${environmentId}:${source.id}` : hubIdentity(environmentId, source);
        const key = `${hub}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`;
        merge(
          hubRowKey(resolveKey, environmentId, source, account),
          {
            key,
            identityKey:
              resolved ??
              `hub:${account.driver}:${account.id}${account.workspaceId ? `:${account.workspaceId}` : ""}`,
            driver: account.driver,
            displayName: account.email ? null : hubAccountName(account),
            email: account.email,
            plan: account.plan,
            accentColor: undefined,
            environments: [],
            sourceLabel,
            redeem:
              source.kind === "cliproxy" && account.usageLimits.resetCredits?.nextCreditId
                ? {
                    environmentId,
                    input: {
                      sourceId: source.id,
                      accountId: account.id,
                      creditId: account.usageLimits.resetCredits.nextCreditId,
                    },
                  }
                : null,
            limits: account.usageLimits,
          },
          source.kind === "magpie",
        );
      }
    }
  }
  return [...accounts.values()];
}

export interface UnshownFailedHubAccount {
  readonly rowKey: string;
  readonly name: string;
}

interface HealthyContributor {
  readonly contributorId: string;
  readonly environmentId: EnvironmentId;
  readonly checkedAtMs: number;
}

export interface LimitCoverageIndex {
  readonly resolveKey: ReturnType<typeof accountKeyResolver>;
  readonly nativeOnlyDriversByEnv: ReadonlyMap<
    EnvironmentId,
    ReadonlySet<ServerProvider["driver"]>
  >;
  readonly isCoveredByOther: (
    resolvedKey: string | null,
    selfContributorId: string,
    now?: number,
    requireOtherEnvironment?: EnvironmentId,
  ) => boolean;
  readonly isHubCovered: (rowKey: string, selfContributorId: string, now?: number) => boolean;
  readonly isSharedSourceCovered: (
    environmentId: EnvironmentId,
    source: UsageLimitSourceSnapshot,
    now?: number,
  ) => boolean;
}

function isFreshForCoverage(checkedAtMs: number, now?: number): boolean {
  if (now === undefined || !Number.isFinite(now)) return true;
  return Number.isFinite(checkedAtMs) && now - checkedAtMs <= LIMIT_COVERAGE_STALE_MS;
}

export function buildLimitCoverageIndex(presentations: LimitPresentations): LimitCoverageIndex {
  const resolveKey = limitAccountKeyResolver(presentations);
  const nativeOnlyDriversByEnv = new Map<EnvironmentId, Set<ServerProvider["driver"]>>();
  const healthyByRowKey = new Map<string, HealthyContributor[]>();
  const healthySharedHubs = new Map<
    string,
    Array<{ readonly environmentId: EnvironmentId; readonly checkedAtMs: number }>
  >();

  const addHealthy = (rowKey: string, entry: HealthyContributor) => {
    const list = healthyByRowKey.get(rowKey);
    if (list) list.push(entry);
    else healthyByRowKey.set(rowKey, [entry]);
  };

  for (const [environmentId, presentation] of presentations) {
    const envProviders = presentation.serverConfig?.providers ?? [];
    const nativeOnly = nativeOnlyDriversForEnvironment(envProviders);
    nativeOnlyDriversByEnv.set(environmentId, nativeOnly);
    const sources = presentation.serverConfig?.usageLimitSources ?? [];
    const hasMagpieSource = sources.some((source) => source.kind === "magpie");

    for (const provider of providersWithLimits(envProviders)) {
      if (hasMagpieSource && provider.usageLimitSource === "magpie") continue;
      if (!provider.usageLimits || limitsNotice(provider.usageLimits) !== null) continue;
      addHealthy(nativeRowKey(resolveKey, environmentId, provider), {
        contributorId: `native:${environmentId}:${provider.instanceId}`,
        environmentId,
        checkedAtMs: safeTimestampMs(provider.usageLimits.checkedAt),
      });
    }

    for (const source of sources) {
      const localIdentity = `${environmentId}:${source.id}`;
      const identity = hubIdentity(environmentId, source);
      const isSharedRemote = identity !== localIdentity;
      const sourceHasHealthyData =
        !source.error &&
        (source.kind === "http"
          ? (source.quotaAccounts?.length ?? 0) > 0
          : source.kind === "magpie"
            ? source.accounts.some((account) => limitsNotice(account.usageLimits) === null) ||
              (source.quotaAccounts?.length ?? 0) > 0 ||
              (source.balances?.length ?? 0) > 0
            : source.accounts.some((account) => limitsNotice(account.usageLimits) === null));
      if (isSharedRemote && sourceHasHealthyData) {
        const list = healthySharedHubs.get(identity);
        const entry = { environmentId, checkedAtMs: safeTimestampMs(source.checkedAt) };
        if (list) list.push(entry);
        else healthySharedHubs.set(identity, [entry]);
      }

      for (const account of source.accounts) {
        if (source.kind === "magpie" && nativeOnly.has(account.driver)) continue;
        if (limitsNotice(account.usageLimits) !== null) continue;
        addHealthy(hubRowKey(resolveKey, environmentId, source, account), {
          contributorId: `hub:${environmentId}:${source.id}:${account.id}`,
          environmentId,
          checkedAtMs: safeTimestampMs(account.usageLimits.checkedAt),
        });
      }
    }
  }

  return {
    resolveKey,
    nativeOnlyDriversByEnv,
    isCoveredByOther: (resolvedKey, selfContributorId, now, requireOtherEnvironment) => {
      if (!resolvedKey) return false;
      const contributors = healthyByRowKey.get(resolvedKey);
      if (!contributors) return false;
      return contributors.some(
        (entry) =>
          entry.contributorId !== selfContributorId &&
          (requireOtherEnvironment === undefined ||
            entry.environmentId !== requireOtherEnvironment) &&
          isFreshForCoverage(entry.checkedAtMs, now),
      );
    },
    isHubCovered: (rowKey, selfContributorId, now) => {
      const contributors = healthyByRowKey.get(rowKey);
      if (!contributors) return false;
      return contributors.some(
        (entry) =>
          entry.contributorId !== selfContributorId && isFreshForCoverage(entry.checkedAtMs, now),
      );
    },
    isSharedSourceCovered: (environmentId, source, now) => {
      if (presentations.size <= 1) return false;
      const localIdentity = `${environmentId}:${source.id}`;
      const identity = hubIdentity(environmentId, source);
      if (identity === localIdentity) return false;
      const healthy = healthySharedHubs.get(identity);
      if (!healthy) return false;
      return healthy.some(
        (entry) =>
          entry.environmentId !== environmentId && isFreshForCoverage(entry.checkedAtMs, now),
      );
    },
  };
}

/**
 * Returns true when every limit-reporting account on `environmentId` has a resolved identity
 * already covered by a fresh healthy reading from another environment.
 */
export function isEnvironmentLimitsFailureCovered(
  presentations: LimitPresentations,
  environmentId: EnvironmentId,
  now?: number,
): boolean {
  if (presentations.size <= 1) return false;
  const presentation = presentations.get(environmentId);
  if (!presentation?.serverConfig) return false;
  const coverage = buildLimitCoverageIndex(presentations);
  const envProviders = presentation.serverConfig.providers;
  const sources = presentation.serverConfig.usageLimitSources ?? [];
  const hasMagpieSource = sources.some((source) => source.kind === "magpie");
  const nativeOnly = coverage.nativeOnlyDriversByEnv.get(environmentId);

  let inspectedCount = 0;

  for (const provider of providersWithLimits(envProviders)) {
    if (hasMagpieSource && provider.usageLimitSource === "magpie") continue;
    if (
      provider.usageLimits?.unavailable?.reason === "unsupported" &&
      !provider.usageLimits.unavailable.message
    ) {
      continue;
    }
    inspectedCount += 1;
    const key = coverage.resolveKey(nativeReport(provider));
    if (
      !coverage.isCoveredByOther(
        key,
        `native:${environmentId}:${provider.instanceId}`,
        now,
        environmentId,
      )
    ) {
      return false;
    }
  }

  for (const source of sources) {
    if (source.kind === "http" && source.quotaAccounts?.length) {
      if (!coverage.isSharedSourceCovered(environmentId, source, now)) return false;
      inspectedCount += 1;
      continue;
    }
    if (
      source.kind === "magpie" &&
      ((source.quotaAccounts?.length ?? 0) > 0 || (source.balances?.length ?? 0) > 0)
    ) {
      // Extra Magpie subscriptions/balances may only live on this machine unless shared remotely.
      if (!coverage.isSharedSourceCovered(environmentId, source, now)) return false;
    }
    if (source.accounts.length === 0 && source.error) {
      if (!coverage.isSharedSourceCovered(environmentId, source, now)) return false;
      inspectedCount += 1;
      continue;
    }
    for (const account of source.accounts) {
      if (source.kind === "magpie" && nativeOnly?.has(account.driver)) continue;
      inspectedCount += 1;
      const key = coverage.resolveKey(account);
      if (
        !coverage.isCoveredByOther(
          key,
          `hub:${environmentId}:${source.id}:${account.id}`,
          now,
          environmentId,
        )
      ) {
        return false;
      }
    }
  }

  return inspectedCount > 0;
}

/** Hub accounts whose read failed and that no other fresh report shows as a row, with identity keys and names. */
export function unshownFailedHubAccountEntries(
  presentations: LimitPresentations,
  now?: number,
): ReadonlyMap<UsageLimitSourceAccount, UnshownFailedHubAccount> {
  const coverage = buildLimitCoverageIndex(presentations);
  const failed = new Map<UsageLimitSourceAccount, UnshownFailedHubAccount>();
  for (const [environmentId, presentation] of presentations) {
    const nativeOnly = coverage.nativeOnlyDriversByEnv.get(environmentId);
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      for (const account of source.accounts) {
        if (source.kind === "magpie" && nativeOnly?.has(account.driver)) continue;
        if (account.usageLimits.unavailable?.reason !== "probeFailed") continue;
        const rowKey = hubRowKey(coverage.resolveKey, environmentId, source, account);
        const selfId = `hub:${environmentId}:${source.id}:${account.id}`;
        if (
          !isActionableAuthLimitFailure(account.usageLimits.unavailable.message) &&
          coverage.isHubCovered(rowKey, selfId, now)
        ) {
          continue;
        }
        failed.set(account, {
          rowKey,
          name: account.email ?? hubAccountName(account),
        });
      }
    }
  }
  return failed;
}

/** Hub accounts whose read failed and that no other report shows as a row, keyed to their display name. */
export function unshownFailedHubAccounts(
  presentations: LimitPresentations,
  now?: number,
): ReadonlyMap<UsageLimitSourceAccount, string> {
  const entries = unshownFailedHubAccountEntries(presentations, now);
  const seenRowKeys = new Set<string>();
  const failed = new Map<UsageLimitSourceAccount, string>();
  for (const [account, entry] of entries) {
    if (seenRowKeys.has(entry.rowKey)) continue;
    seenRowKeys.add(entry.rowKey);
    failed.set(account, entry.name);
  }
  return failed;
}

export interface LimitPoolMember {
  readonly account: LimitAccount;
  readonly window: ServerProviderUsageWindow;
  readonly refillPercent: number;
}

export interface LimitPoolWindow {
  readonly id: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly label: string;
  readonly members: readonly LimitPoolMember[];
  readonly columns: ReadonlyArray<
    LimitPoolMember | { readonly account: LimitAccount; readonly window: null }
  >;
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly pace: LimitPace | null;
  readonly paceRemainingPercent: number | null;
  readonly resets: ReadonlyArray<{
    readonly member: LimitPoolMember;
    readonly at: number;
    readonly restoresPercent: number;
  }>;
}

export interface LimitPool {
  readonly driver: ServerProvider["driver"];
  readonly accounts: readonly LimitAccount[];
  readonly windows: readonly LimitPoolWindow[];
}

function hasDuplicateCursorTotal(pool: LimitPool): boolean {
  const buckets = pool.windows.filter((window) => CURSOR_NATIVE_BUCKET_IDS.has(window.id));
  if (buckets.length !== 2) return false;
  const total = buckets.find((window) => window.id === "totalPercentUsed");
  const auto = buckets.find((window) => window.id === "autoPercentUsed");
  return (
    total !== undefined &&
    auto !== undefined &&
    total.members.length === auto.members.length &&
    total.members.every(({ account, window }) =>
      account.limits.windows.some(
        (candidate) =>
          candidate.id === auto.id &&
          candidate.kind === auto.kind &&
          candidate.usedPercent === window.usedPercent &&
          candidate.resetsAt === window.resetsAt,
      ),
    )
  );
}

export function isAntigravityThirdPartyWindow(
  window: Pick<ServerProviderUsageWindow, "id">,
): boolean {
  return /^(3p|claude|gpt)-/i.test(window.id);
}

export function displayLimitWindows(
  pool: LimitPool,
  options?: { readonly antigravityOwnModelsOnly?: boolean },
) {
  if (pool.driver === "antigravity") {
    const ownWindows = options?.antigravityOwnModelsOnly
      ? pool.windows.filter((window) => !isAntigravityThirdPartyWindow(window))
      : pool.windows;
    const visible = ownWindows.length > 0 ? ownWindows : pool.windows;
    return [...visible].sort(
      (left, right) =>
        Number(!left.id.startsWith("gemini-")) - Number(!right.id.startsWith("gemini-")) ||
        left.id
          .replace(/-(5h|weekly|quota)$/, "")
          .localeCompare(right.id.replace(/-(5h|weekly|quota)$/, "")) ||
        WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind],
    );
  }
  if (pool.driver !== "cursor") return pool.windows;
  const hasAuto = pool.windows.some((window) => window.id === "autoPercentUsed");
  const hasApi = pool.windows.some((window) => window.id === "apiPercentUsed");
  const hideTotal = (hasAuto && hasApi) || hasDuplicateCursorTotal(pool);
  return pool.windows
    .filter((window) => !hideTotal || window.id !== "totalPercentUsed")
    .sort((left, right) => cursorUsageWindowRank(left.id) - cursorUsageWindowRank(right.id));
}

const WINDOW_KIND_ORDER: Record<ServerProviderUsageWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

function antigravityWindowGroup(window: Pick<ServerProviderUsageWindow, "id" | "label">): {
  readonly rank: number;
  readonly key: string;
} {
  // Older servers separate the family with a dot. The primary family now omits its name.
  const label = window.label.trim().toLowerCase();
  const labelGroup = label.match(/^(.+?)(?: · .+| session| weekly)$/)?.[1]?.trim();
  const idPrefix = window.id.match(/^(.+)-[^-]+$/)?.[1]?.toLowerCase();
  const key =
    idPrefix ?? (labelGroup !== "antigravity" ? labelGroup : null) ?? window.id.toLowerCase();
  if (
    idPrefix === "gemini" ||
    idPrefix?.startsWith("gemini-") ||
    label === "session" ||
    label === "weekly" ||
    label.startsWith("gemini ") ||
    labelGroup?.startsWith("gemini")
  ) {
    return { rank: 0, key: idPrefix ?? "gemini" };
  }
  if (
    idPrefix === "3p" ||
    idPrefix?.startsWith("3p-") ||
    label.startsWith("claude and gpt ") ||
    labelGroup?.includes("claude") ||
    labelGroup?.includes("gpt")
  ) {
    return { rank: 1, key: idPrefix ?? "3p" };
  }
  return { rank: 2, key };
}

function compareUsageWindows(
  driver: ServerProvider["driver"] | undefined,
  left: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
  right: Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
): number {
  if (driver === "antigravity") {
    const leftGroup = antigravityWindowGroup(left);
    const rightGroup = antigravityWindowGroup(right);
    return (
      leftGroup.rank - rightGroup.rank ||
      leftGroup.key.localeCompare(rightGroup.key) ||
      WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind] ||
      left.id.localeCompare(right.id)
    );
  }
  return WINDOW_KIND_ORDER[left.kind] - WINDOW_KIND_ORDER[right.kind];
}

export function sortUsageWindows<
  T extends Pick<ServerProviderUsageWindow, "id" | "kind" | "label">,
>(driver: ServerProvider["driver"] | undefined, windows: readonly T[]): readonly T[] {
  if (driver !== "antigravity" || windows.length < 2) return windows;
  return [...windows].sort((left, right) => compareUsageWindows(driver, left, right));
}

function withOrderedWindows(
  driver: ServerProvider["driver"],
  limits: ServerProviderUsageLimits,
): ServerProviderUsageLimits {
  const windows = sortUsageWindows(driver, limits.windows);
  return windows === limits.windows ? limits : { ...limits, windows };
}

export function collectLimitPools(
  accounts: readonly LimitAccount[],
  now: number,
): readonly LimitPool[] {
  const byDriver = new Map<ServerProvider["driver"], LimitAccount[]>();
  for (const account of accounts) {
    const list = byDriver.get(account.driver);
    if (list) list.push(account);
    else byDriver.set(account.driver, [account]);
  }
  return [...byDriver].map(([driver, members]) => {
    const orderWindow = members
      .flatMap((account) => account.limits.windows)
      .sort((left, right) => compareUsageWindows(driver, left, right))[0];
    const orderReset = (account: LimitAccount) => {
      const window = account.limits.windows.find(
        (window) => orderWindow && poolKey(driver, window) === poolKey(driver, orderWindow),
      );
      return (
        (window ? resetMillis(poolMember(account, window, now).window) : null) ??
        Number.POSITIVE_INFINITY
      );
    };
    const sorted = [...members].sort(
      (left, right) =>
        orderReset(left) - orderReset(right) ||
        accountSortName(left).localeCompare(accountSortName(right)) ||
        left.key.localeCompare(right.key),
    );
    return { driver, accounts: sorted, windows: poolWindows(sorted, now) };
  });
}

function accountSortName(account: LimitAccount): string {
  return (account.displayName ?? account.email ?? account.key).toLowerCase();
}

const CODEX_PLAN_CAPACITY: Record<string, number> = {
  "ChatGPT Plus Subscription": 1,
  "ChatGPT Pro 100 Subscription": 5,
  "ChatGPT Pro 200 Subscription": 20,
};
// Claude's published plan multipliers describe the session allowance only.
const CLAUDE_SESSION_CAPACITY: Record<string, number> = { Pro: 1, Max: 5, Ultra: 20 };

function planCapacity(account: LimitAccount, kind: ServerProviderUsageWindow["kind"]) {
  if (!account.plan) return undefined;
  if (account.driver === "codex" && (kind === "session" || kind === "weekly")) {
    return CODEX_PLAN_CAPACITY[account.plan];
  }
  if (account.driver === "claudeAgent" && kind === "session") {
    return CLAUDE_SESSION_CAPACITY[account.plan];
  }
  return undefined;
}

// Codex primary/secondary ids name slots; its individual credit cap is a separate allowance.
function poolKey(driver: ServerProvider["driver"], window: ServerProviderUsageWindow): string {
  return driver === "codex" && window.id !== "individual"
    ? window.kind
    : `${window.kind}:${window.id}`;
}

function poolMember(account: LimitAccount, reported: ServerProviderUsageWindow, now: number) {
  const spentWeekly =
    reported.kind === "session"
      ? account.limits.windows.find(
          (window) =>
            window.usedPercent >= 100 &&
            (account.driver === "claudeAgent"
              ? window.id === "seven_day"
              : account.driver === "codex"
                ? window.kind === "weekly"
                : account.driver === "antigravity" &&
                  window.kind === "weekly" &&
                  window.id.replace(/-weekly$/, "") === reported.id.replace(/-5h$/, "")),
        )
      : undefined;
  if (!spentWeekly) return { account, window: reported, refillPercent: reported.usedPercent };

  const weeklyReset = resetMillis(spentWeekly);
  const sessionReset = resetMillis(reported);
  const cutoff = Math.max(now, Date.parse(account.limits.checkedAt));
  let resetsAt: string | undefined;
  let refillPercent = 0;
  // A stale or missing clock cannot tell us when blocked quota becomes usable.
  if (
    weeklyReset !== null &&
    sessionReset !== null &&
    weeklyReset > cutoff &&
    sessionReset > cutoff
  ) {
    if (sessionReset <= weeklyReset) {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100;
    } else if (reported.usedPercent >= 100) {
      resetsAt = reported.resetsAt;
      refillPercent = 100;
    } else {
      resetsAt = spentWeekly.resetsAt;
      refillPercent = 100 - Math.max(0, Math.min(100, reported.usedPercent));
    }
  }
  return {
    account,
    // Suppression is not session spending, so it has no session pace clock.
    window: { ...reported, usedPercent: 100, resetsAt, windowDurationMins: undefined },
    refillPercent,
  };
}

/** Neumaier compensated summation. */
function compensatedSum(values: readonly number[]): number {
  let sum = 0;
  let correction = 0;
  for (const value of values) {
    const next = sum + value;
    correction += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum;
    sum = next;
  }
  return sum + correction;
}

function poolWindows(accounts: readonly LimitAccount[], now: number): readonly LimitPoolWindow[] {
  const byKey = new Map<string, LimitPoolMember[]>();
  for (const account of accounts) {
    for (const reported of account.limits.windows) {
      const member = poolMember(account, reported, now);
      const { window } = member;
      const pooled = poolKey(account.driver, window);
      const key = byKey.get(pooled)?.some((member) => member.account === account)
        ? `${window.kind}:${window.id}`
        : pooled;
      const list = byKey.get(key);
      if (list) list.push(member);
      else byKey.set(key, [member]);
    }
  }
  const pools = [...byKey].map(([key, members]): LimitPoolWindow => {
    const memberByAccount = new Map(members.map((member) => [member.account.key, member]));
    const first = members[0]!.window;
    const id = members[0]!.account.driver === "codex" ? key : first.id;
    // One unknown plan makes the pool incomparable by plan, so every member then counts once.
    const capacities = members.map((m) => planCapacity(m.account, first.kind));
    const weights = capacities.every((capacity) => capacity !== undefined)
      ? capacities
      : members.map(() => 1);
    const weightOf = new Map(members.map((m, index) => [m, weights[index]!]));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    // Sum in value order so reset order cannot change the rounded result.
    const usedPercent =
      compensatedSum(
        members.map((m) => m.window.usedPercent * weightOf.get(m)!).sort((a, b) => a - b),
      ) / totalWeight;
    // Judge pace only for windows with reset clocks; others add spend without elapsed time.
    const timed = members.flatMap((m) => {
      const share = elapsedShare(m.window, now);
      return share === null
        ? []
        : [{ used: m.window.usedPercent, elapsed: share, weight: weightOf.get(m)! }];
    });
    const timedWeight = timed.reduce((sum, t) => sum + t.weight, 0);
    const timedUsed = timed.reduce((sum, t) => sum + t.used * t.weight, 0) / timedWeight;
    const meanElapsed =
      timed.length > 0
        ? timed.reduce((sum, t) => sum + t.elapsed * t.weight, 0) / timedWeight
        : null;
    const resets = members
      .flatMap((member) => {
        const at = resetMillis(member.window);
        return at === null
          ? []
          : [
              {
                member,
                at,
                restoresPercent: Math.round(
                  (member.refillPercent * weightOf.get(member)!) / totalWeight,
                ),
              },
            ];
      })
      .sort((left, right) => left.at - right.at);
    const clampedUsed = Math.max(0, Math.min(100, usedPercent));
    return {
      id,
      kind: first.kind,
      label: first.label,
      members,
      columns: accounts.map(
        (account) => memberByAccount.get(account.key) ?? { account, window: null },
      ),
      usedPercent: Math.round(clampedUsed),
      remainingPercent: Math.round(100 - clampedUsed),
      pace: meanElapsed === null ? null : paceOfShares(timedUsed, meanElapsed),
      paceRemainingPercent: meanElapsed === null ? null : Math.round((1 - meanElapsed) * 100),
      resets,
    };
  });
  const driver = accounts[0]?.driver;
  return pools.sort((left, right) => compareUsageWindows(driver, left, right));
}

const DEFAULT_LIMIT_NOTICE_COPY = {
  needsUsageAccess: () => "Allow usage access to show this agent's limits.",
  unsupported: () => "This account has no subscription limits.",
  probeFailed: () => "Could not read limits.",
  noLimitsReported: () => "No limits reported.",
  unreadProviders: (source: string, providers: string) =>
    `${source}: No Codex, Claude, or Grok accounts. Skipped ${providers}.`,
  noAccountsReported: (source: string) => `${source}: No accounts reported.`,
};

type LimitNoticeCopy = typeof DEFAULT_LIMIT_NOTICE_COPY;

export function limitsNotice(
  limits: ServerProviderUsageLimits,
  copy: LimitNoticeCopy = DEFAULT_LIMIT_NOTICE_COPY,
): string | null {
  if (limits.needsUsageAccess) {
    return copy.needsUsageAccess();
  }
  if (limits.unavailable?.reason === "unsupported") {
    return limits.unavailable.message ?? copy.unsupported();
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return limits.unavailable.message ?? copy.probeFailed();
  }
  return limits.windows.length === 0 ? copy.noLimitsReported() : null;
}

export function collectLimitNotices(
  presentations: LimitPresentations,
  copy: LimitNoticeCopy = DEFAULT_LIMIT_NOTICE_COPY,
): readonly string[] {
  const label = (environmentLabel: string, subject: string) =>
    presentations.size > 1 ? `${environmentLabel} · ${subject}` : subject;
  const notices = new Set<string>();
  // A failed hub read needs no notice when another report already shows the account's row.
  const failedAccounts = unshownFailedHubAccounts(presentations);
  for (const presentation of presentations.values()) {
    const environmentLabel = presentation.entry.target.label;
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      const limits = provider.usageLimits;
      // A bare unsupported means the account has no limits; an external usage link shows its message.
      if (
        limits?.unavailable?.reason === "unsupported" &&
        (!limits.unavailable.message ||
          (limits.externalUsage && provider.auth.status !== "unauthenticated"))
      ) {
        continue;
      }
      const notice = limits ? limitsNotice(limits, copy) : null;
      const name = provider.displayName?.trim() || String(provider.driver);
      if (notice) notices.add(`${label(environmentLabel, name)}: ${notice}`);
    }
    for (const source of presentation.serverConfig?.usageLimitSources ?? []) {
      if (source.error) {
        notices.add(`${label(environmentLabel, source.label)}: ${source.error}`);
      } else if (source.accounts.length === 0 && source.unreadProviders?.length) {
        notices.add(
          copy.unreadProviders(
            label(environmentLabel, source.label),
            source.unreadProviders.join(", "),
          ),
        );
      } else if (
        (source.kind === "http" ? (source.quotaAccounts?.length ?? 0) : source.accounts.length) ===
        0
      ) {
        notices.add(copy.noAccountsReported(label(environmentLabel, source.label)));
      }
      for (const account of source.accounts) {
        const name = failedAccounts.get(account);
        if (name === undefined) continue;
        const notice = limitsNotice(account.usageLimits, copy);
        notices.add(`${label(environmentLabel, source.label)} · ${name}: ${notice}`);
      }
    }
  }
  return [...notices];
}

export function remainingPercent(window: ServerProviderUsageWindow): number {
  return Math.round(100 - Math.max(0, Math.min(100, window.usedPercent)));
}

export function usageLimitDisplayPercent(remaining: number, showUsed: boolean): number {
  return showUsed ? 100 - remaining : remaining;
}

function resetMillis(window: ServerProviderUsageWindow): number | null {
  if (window.resetsAt === undefined) return null;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) ? at : null;
}

export function elapsedShare(window: ServerProviderUsageWindow, now: number): number | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null || window.windowDurationMins === undefined) return null;
  const length = window.windowDurationMins * MINUTE;
  if (length <= 0) return null;
  return Math.max(0, Math.min(1, (length - (resetsAt - now)) / length));
}

// The remaining view places even pace at time remaining.
export function paceRemainingPercent(
  window: ServerProviderUsageWindow,
  now: number,
): number | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : Math.round((1 - elapsed) * 100);
}

export type LimitPace = "ahead" | "on" | "under";

export function paceOf(window: ServerProviderUsageWindow, now: number): LimitPace | null {
  const elapsed = elapsedShare(window, now);
  return elapsed === null ? null : paceOfShares(window.usedPercent, elapsed);
}

function paceOfShares(usedPercent: number, elapsed: number): LimitPace {
  const gap = usedPercent - elapsed * 100;
  if (gap > 5) return "ahead";
  if (gap < -5) return "under";
  return "on";
}

/** One redeemable reset as clients offer it; `input` already names the chosen credit. */
export interface ResetCreditChoice {
  readonly key: string;
  readonly summary: string;
  readonly actionLabel: string;
  readonly confirmDescription: string;
  readonly availableCount: number;
  readonly input: ProviderConsumeResetCreditInput;
}

export type ResetCountdown =
  | { readonly kind: "now" }
  | { readonly kind: "momentarily" }
  | { readonly kind: "in"; readonly ms: number };

export function resetCountdown(
  window: ServerProviderUsageWindow,
  now: number,
): ResetCountdown | null {
  const resetsAt = resetMillis(window);
  if (resetsAt === null) return null;
  if (resetsAt <= now) return { kind: "now" };
  if (resetsAt - now < MINUTE) return { kind: "momentarily" };
  return { kind: "in", ms: resetsAt - now };
}

export const USAGE_LIMITS_COMMAND = {
  name: "usage-limits",
  description: "Show this provider's usage limits",
} satisfies ServerProviderSlashCommand;

export function isUsageLimitsCommand(prompt: string): boolean {
  return prompt.trim().toLowerCase() === "/usage-limits";
}

export function hasProviderUsageLimits(
  driver: ServerProvider["driver"],
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): boolean {
  return (
    providersWithLimits(providers).some((provider) => provider.driver === driver) ||
    sources.some(
      (source) =>
        source.accounts.some((account) => account.driver === driver) ||
        (source.kind === "cliproxy" && source.error !== undefined && source.accounts.length === 0),
    )
  );
}

export function sameUsageLimitCommandCoverage(
  previous: UsageLimitSourceSnapshots,
  next: UsageLimitSourceSnapshots,
): boolean {
  const coverage = (sources: UsageLimitSourceSnapshots) =>
    new Set(
      sources.flatMap((source) =>
        source.kind === "cliproxy" && source.error !== undefined && source.accounts.length === 0
          ? ["*"]
          : source.accounts.map((account) => String(account.driver)),
      ),
    );
  const before = coverage(previous);
  const after = coverage(next);
  return before.size === after.size && [...before].every((driver) => after.has(driver));
}

/** Advertise on workspace catalogs too, which replace the global command list. */
export function withUsageLimitsCommands(
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): ServerProvider[] {
  const supportedDrivers = new Set([
    ...providersWithLimits(providers).map((provider) => provider.driver),
    ...sources.flatMap((source) => source.accounts.map((account) => account.driver)),
  ]);
  const unreadableSource = sources.some(
    (source) =>
      source.kind === "cliproxy" && source.error !== undefined && source.accounts.length === 0,
  );
  return providers.map((provider) => {
    if (!unreadableSource && !supportedDrivers.has(provider.driver)) return provider;
    const commands = (items: readonly ServerProviderSlashCommand[]) => [
      ...items.filter((command) => command.name !== USAGE_LIMITS_COMMAND.name),
      USAGE_LIMITS_COMMAND,
    ];
    return {
      ...provider,
      slashCommands: commands(provider.slashCommands),
      ...(provider.workspaceSnapshots
        ? {
            workspaceSnapshots: provider.workspaceSnapshots.map((snapshot) => ({
              ...snapshot,
              slashCommands: commands(snapshot.slashCommands),
            })),
          }
        : {}),
    };
  });
}

/** The hubs an instance sends its requests through: those whose address is its endpoint. */
export function instanceHubs(
  provider: ServerProvider,
  sources: UsageLimitSourceSnapshots,
): UsageLimitSourceSnapshots {
  const endpoint = provider.auth.endpoint;
  return endpoint === undefined ? [] : sources.filter((source) => source.origin === endpoint);
}

// Antigravity meters Gemini Argon, Gemini Carbon, other Gemini, and Claude/GPT models apart.
function antigravityQuotaFamily(id: string) {
  if (!id.startsWith("gemini")) return "shared";
  return id.includes("argon") ? "argon" : id.includes("carbon") ? "carbon" : "gemini";
}

/** Each Antigravity quota blocks only the models it meters. */
export function antigravityWindowLimitsModel(
  window: Pick<ServerProviderUsageWindow, "id">,
  model: string | null,
): boolean {
  // A hub can prefix model ids, such as "ag/gemini-3.1-pro".
  const base = model?.slice(model.lastIndexOf("/") + 1);
  // An alias such as "fast" may route to either quota, so both hold it back.
  if (base === undefined || !/^(gemini|claude|gpt)/.test(base)) return true;
  return antigravityQuotaFamily(window.id) === antigravityQuotaFamily(base);
}

/** The hub accounts that serve a model: those that list it, else every account of the driver. */
export function hubRoutes(
  sources: UsageLimitSourceSnapshots,
  driver: ServerProvider["driver"],
  model: string | null,
): (account: UsageLimitSourceAccount) => boolean {
  // Claude Code's 1M-context suffix is not part of the model id a hub routes.
  const full = model?.replace(/\[1m\]$/i, "");
  // The hub routes a thinking suffix such as "gpt-5.2(high)" by its base model when one lists it.
  const base = full?.replace(/\([^)]*\)$/, "");
  const lists = (id: string | undefined) =>
    sources.some((source) => source.accounts.some((account) => account.models?.includes(id ?? "")));
  const slug = lists(base) ? base : full;
  const listed = (account: UsageLimitSourceAccount) =>
    slug !== undefined && account.models?.includes(slug) === true;
  const serving = new Set(
    sources.flatMap((source) => source.accounts.filter(listed).map((account) => account.driver)),
  );
  // Model ids such as "opus" are aliases no hub lists, so no listing falls back to the driver.
  if (serving.size === 0)
    return (account) => account.driver === driver && account.models?.length !== 0;
  // An account whose model list was unreadable may serve the model too.
  return (account) =>
    account.models ? listed(account) : serving.has(account.driver) || account.driver === driver;
}

export function findMagpieAccountForProvider(
  provider: ServerProvider,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
): UsageLimitSourceAccount | null {
  const magpieSources = sources.filter((source) => source.kind === "magpie");
  if (magpieSources.length === 0) return null;
  const resolveKey = accountKeyResolver([
    ...providers.filter((entry) => entry.enabled).map(nativeReport),
    ...magpieSources.flatMap((source) => source.accounts),
  ]);
  const providerKey = resolveKey(nativeReport(provider));
  if (!providerKey) return null;
  let best: UsageLimitSourceAccount | null = null;
  for (const source of magpieSources) {
    for (const account of source.accounts) {
      if (account.driver !== provider.driver) continue;
      if (limitsNotice(account.usageLimits) !== null) continue;
      if (resolveKey(account) !== providerKey) continue;
      if (
        !best ||
        Date.parse(account.usageLimits.checkedAt) > Date.parse(best.usageLimits.checkedAt)
      ) {
        best = account;
      }
    }
  }
  return best;
}

export function collectProviderUsageLimits(
  instanceId: ProviderInstanceId,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  now: number,
  model: string | null = null,
): UsageLimitsReport | null {
  const selected = providers.find((provider) => provider.instanceId === instanceId);
  if (!selected) return null;
  const effectiveSources =
    selected.usageLimitSource === "native"
      ? sources.filter((source) => source.kind !== "magpie")
      : sources;
  // Only an instance sent to a hub is known to reach the accounts that hub routes its model to.
  const hubs = instanceHubs(selected, effectiveSources);
  const routes =
    hubs.length > 0
      ? hubRoutes(hubs, selected.driver, model)
      : (account: UsageLimitSourceAccount) => account.driver === selected.driver;
  const shownHubs = hubs.length > 0 ? hubs : effectiveSources;
  const drivers = new Set(
    shownHubs.flatMap((source) => source.accounts.filter(routes).map((account) => account.driver)),
  );
  if (drivers.size === 0) drivers.add(selected.driver);
  if (![...drivers].some((driver) => hasProviderUsageLimits(driver, providers, effectiveSources))) {
    return null;
  }
  const resolveKey = accountKeyResolver([
    ...providers.filter((provider) => provider.enabled).map(nativeReport),
    ...effectiveSources.flatMap((source) => source.accounts),
  ]);
  const hasMagpieSource = effectiveSources.some((source) => source.kind === "magpie");
  const magpieAccountsByKey = new Map<string, UsageLimitSourceAccount>();
  if (hasMagpieSource && selected.usageLimitSource !== "native") {
    for (const source of shownHubs) {
      if (source.kind !== "magpie") continue;
      for (const account of source.accounts.filter(routes)) {
        if (limitsNotice(account.usageLimits) !== null) continue;
        const key = resolveKey(account);
        if (key) magpieAccountsByKey.set(key, account);
      }
    }
  }
  // Behind a hub, a local login counts only when it is one of the accounts the hub routes to.
  const routedKeys =
    hubs.length > 0
      ? new Set(hubs.flatMap((source) => source.accounts.filter(routes).map(resolveKey)))
      : null;
  type NativeSnapshot = { provider: ServerProvider; limits: ServerProviderUsageLimits };
  const nativeByAccount = new Map<
    string,
    { usage: NativeSnapshot; credits: NativeSnapshot | null }
  >();
  for (const provider of providersWithLimits(providers)) {
    if (hasMagpieSource && provider.usageLimitSource === "magpie") continue;
    if (!drivers.has(provider.driver) || !provider.usageLimits) continue;
    const accountKey = resolveKey(nativeReport(provider));
    if (routedKeys && (accountKey === null || !routedKeys.has(accountKey))) continue;
    const magpieOverride = accountKey ? magpieAccountsByKey.get(accountKey) : undefined;
    // Magpie reset credits are display-only; keep only the provider's native resetCredits so
    // thread details never wire Magpie's credit count to a clickable native redemption button.
    const effectiveLimits: ServerProviderUsageLimits = magpieOverride
      ? (() => {
          const { resetCredits: _magpieCredits, ...magpieWithoutCredits } =
            magpieOverride.usageLimits;
          return provider.usageLimits.resetCredits
            ? { ...magpieWithoutCredits, resetCredits: provider.usageLimits.resetCredits }
            : magpieWithoutCredits;
        })()
      : provider.usageLimits;
    const snapshot = {
      provider,
      limits: effectiveLimits,
    };
    const key = accountKey ?? `instance:${provider.instanceId}`;
    const previous = nativeByAccount.get(key);
    const previousUsable = previous ? limitsNotice(previous.usage.limits) === null : false;
    const usable = limitsNotice(snapshot.limits) === null;
    const providerWins =
      !previous ||
      (usable && !previousUsable) ||
      (usable === previousUsable &&
        Date.parse(snapshot.limits.checkedAt) > Date.parse(previous.usage.limits.checkedAt));
    const previousCredit = previous?.credits;
    const credits =
      snapshot.limits.resetCredits &&
      (!previousCredit ||
        Date.parse(snapshot.limits.checkedAt) > Date.parse(previousCredit.limits.checkedAt))
        ? snapshot
        : (previousCredit ?? null);
    nativeByAccount.set(key, {
      usage: providerWins ? snapshot : previous.usage,
      credits,
    });
  }
  const native = [...nativeByAccount.values()];
  const nativeAccountKeys = new Set(
    native.flatMap(({ usage: { provider, limits } }) => {
      const key = resolveKey(nativeReport(provider));
      return key && limits.windows.length && !limits.unavailable ? [key] : [];
    }),
  );
  const accounts: Array<UsageLimitsReport["accounts"][number]> = [];
  const notices: string[] = [];
  for (const {
    usage: { provider, limits },
    credits,
  } of native) {
    const key = resolveKey(nativeReport(provider));
    // Only a CLIProxy hub this instance reaches may redeem a credit for its thread.
    const hubCredits = shownHubs
      .filter((source) => source.kind === "cliproxy")
      .flatMap((source) => source.accounts.map((account) => ({ source, account })))
      .filter(
        ({ account }) =>
          key !== null &&
          resolveKey(account) === key &&
          account.usageLimits.resetCredits &&
          !limitsNotice(account.usageLimits),
      )
      .sort(
        (a, b) =>
          Date.parse(b.account.usageLimits.checkedAt) - Date.parse(a.account.usageLimits.checkedAt),
      )[0];
    const hubCreditId = hubCredits?.account.usageLimits.resetCredits?.nextCreditId;
    const showHubCredits =
      hubCredits &&
      (!credits ||
        Date.parse(hubCredits.account.usageLimits.checkedAt) >
          Date.parse(credits.limits.checkedAt));
    const shownCredits = showHubCredits
      ? hubCredits.account.usageLimits.resetCredits
      : credits?.limits.resetCredits;
    const orderedLimits = withOrderedWindows(provider.driver, limits);
    accounts.push({
      id: provider.instanceId,
      driver: provider.driver,
      label: `${provider.displayName?.trim() || String(provider.driver)} [${provider.instanceId}]`,
      ...(provider.auth.label ? { plan: provider.auth.label } : {}),
      instanceId: provider.instanceId,
      resetCreditInput:
        hubCreditId && hubCredits
          ? {
              sourceId: hubCredits.source.id,
              accountId: hubCredits.account.id,
              creditId: hubCreditId,
            }
          : { instanceId: credits?.provider.instanceId ?? provider.instanceId },
      ...(provider.displayName ? { displayName: provider.displayName } : {}),
      ...(provider.accentColor ? { accentColor: provider.accentColor } : {}),
      ...(provider.auth.email ? { email: provider.auth.email } : {}),
      limits: shownCredits ? { ...orderedLimits, resetCredits: shownCredits } : orderedLimits,
    });
  }
  for (const source of shownHubs) {
    const matching = source.accounts.filter(routes);
    for (const account of matching) {
      const key = resolveKey(account);
      if (key && nativeAccountKeys.has(key)) continue;
      accounts.push({
        id: `${source.id}:${account.id}`,
        driver: account.driver,
        label: `${source.label} · ${hubAccountName(account)}`,
        sourceLabel: source.kind === "magpie" ? source.label : "CLI Proxy",
        ...(source.kind === "cliproxy" && account.usageLimits.resetCredits?.nextCreditId
          ? {
              resetCreditInput: {
                sourceId: source.id,
                accountId: account.id,
                creditId: account.usageLimits.resetCredits.nextCreditId,
              },
            }
          : {}),
        ...(account.plan ? { plan: account.plan } : {}),
        ...(account.email ? { email: account.email } : {}),
        limits: withOrderedWindows(account.driver, account.usageLimits),
      });
    }
    if (source.error && (matching.length > 0 || source.accounts.length === 0)) {
      notices.push(`${source.label}: ${source.error}`);
    }
  }
  return { createdAt: DateTime.formatIso(DateTime.makeUnsafe(now)), accounts, notices };
}

export function orderLimitPools<T extends { readonly driver: string }>(
  pools: readonly T[],
  preferredOrder: readonly string[] | undefined,
): readonly T[] {
  if (!preferredOrder || preferredOrder.length === 0) return pools;
  const rank = new Map(preferredOrder.map((driver, index) => [driver, index]));
  // Hermes lacks Array.prototype.toSorted; copy via map before sorting.
  return pools
    .map((pool, index) => ({
      pool,
      rank: rank.get(String(pool.driver)) ?? preferredOrder.length + index,
    }))
    .sort((left, right) => left.rank - right.rank)
    .map((entry) => entry.pool);
}

export function moveLimitPool<T extends { readonly driver: string }>(
  pools: readonly T[],
  preferredOrder: readonly string[] | undefined,
  index: number,
  delta: -1 | 1,
): readonly string[] | null {
  const targetIndex = index + delta;
  if (index < 0 || index >= pools.length || targetIndex < 0 || targetIndex >= pools.length) {
    return null;
  }
  const nextDrivers = pools.map((pool) => String(pool.driver));
  const current = nextDrivers[index]!;
  nextDrivers[index] = nextDrivers[targetIndex]!;
  nextDrivers[targetIndex] = current;
  // Preserve any hidden/offline providers previously saved in preferredOrder.
  const seen = new Set(nextDrivers);
  for (const driver of preferredOrder ?? []) {
    if (!seen.has(driver)) nextDrivers.push(driver);
  }
  return nextDrivers;
}
