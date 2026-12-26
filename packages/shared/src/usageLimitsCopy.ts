import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type {
  ProviderConsumeResetCreditInput,
  ServerProviderResetCredits,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import { mSource, msg, part, plural, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  buildLimitCoverageIndex,
  collectExternalUsageLinks as collectExternalUsageLinksWith,
  cursorUsageWindowDetails as cursorUsageWindowDetailsBase,
  isActionableAuthLimitFailure,
  type LimitPool,
  limitsNotice as limitsNoticeWith,
  nativeReport,
  resolveLimitPresentationLabel,
  type LimitPresentations,
  providersWithLimits,
  type ResetCreditChoice,
  resetCountdown,
  unshownFailedHubAccountEntries,
} from "./usageLimits.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const CURSOR_USAGE_WINDOW_COPY: Readonly<
  Record<string, { readonly label: string | Msg; readonly description: string }>
> = {
  totalPercentUsed: {
    label: msg({ context: "usage limit covering the whole plan" })`Overall`,
    description: msg("All usage on your plan this billing cycle."),
  },
  autoPercentUsed: {
    label: msg("Cursor Models"),
    description: msg("Grok, Composer, and Auto use this allowance."),
  },
  apiPercentUsed: {
    label: msg("Other Models"),
    description: msg("Usage allowance for third-party models such as Claude, GPT, and Gemini."),
  },
};

/** @public */
export function cursorUsageWindowDetails(id: string, pool: LimitPool, resolve: M = mSource) {
  const details = cursorUsageWindowDetailsBase(id, pool);
  const copy = CURSOR_USAGE_WINDOW_COPY[id];
  if (!details || !copy) return details;
  return {
    ...details,
    label: details.label === null ? null : resolve(copy.label),
    description: details.description === undefined ? undefined : resolve(copy.description),
  };
}

/** @public */
export function collectExternalUsageLinks(presentations: LimitPresentations, resolve: M = mSource) {
  return collectExternalUsageLinksWith(presentations, (provider, environment) =>
    resolve(msg`${{ provider }} on ${{ environment }}`),
  );
}

const limitNoticeCopy = (resolve: M) => ({
  needsUsageAccess: () => resolve(msg("Allow usage access to show this agent's limits.")),
  unsupported: () => resolve(msg("This account has no subscription limits.")),
  probeFailed: () => resolve(msg("Could not read limits.")),
  noLimitsReported: () => resolve(msg("No limits reported.")),
  unreadProviders: (source: string, providers: string) =>
    resolve(msg`${{ source }}: No Codex, Claude, or Grok accounts. Skipped ${{ providers }}.`),
  noAccountsReported: (source: string) => resolve(msg`${{ source }}: No accounts reported.`),
});

/** @public */
export function limitsNotice(
  limits: ServerProviderUsageLimits,
  resolve: M = mSource,
): string | null {
  return limitsNoticeWith(limits, limitNoticeCopy(resolve));
}

const LOCAL_SOURCE_CONFIG_ERROR_PATTERN =
  /management key|gateway key|gateway_key_held|not valid|restricted|resolve the .* (?:key|token)|invalid http quota source url/i;

/** @public */
export function collectLimitNotices(
  presentations: LimitPresentations,
  resolve: M = mSource,
  now?: number,
): readonly string[] {
  const label = (environmentLabel: string, subject: string) =>
    presentations.size > 1 ? `${environmentLabel} · ${subject}` : subject;
  const notices = new Set<string>();
  const coverage = buildLimitCoverageIndex(presentations);
  // A failed report needs no notice when another fresh report already shows the account's row.
  const failedAccounts = unshownFailedHubAccountEntries(presentations, now);
  const groupedFailedAccounts = new Map<
    string,
    {
      readonly providerName: string;
      readonly accountName: string;
      readonly notice: string;
      readonly sources: Array<{ readonly environmentLabel: string; readonly sourceLabel: string }>;
    }
  >();
  for (const [environmentId, presentation] of presentations) {
    const environmentLabel = resolveLimitPresentationLabel(presentation);
    const sources = presentation.serverConfig?.usageLimitSources ?? [];
    const hasMagpieSource = sources.some((source) => source.kind === "magpie");
    for (const provider of providersWithLimits(presentation.serverConfig?.providers ?? [])) {
      if (hasMagpieSource && provider.usageLimitSource === "magpie") continue;
      const limits = provider.usageLimits;
      // A bare unsupported means the account has no limits; an external usage link shows its message.
      if (
        limits?.unavailable?.reason === "unsupported" &&
        (!limits.unavailable.message ||
          (limits.externalUsage && provider.auth.status !== "unauthenticated"))
      ) {
        continue;
      }
      const notice = limits ? limitsNotice(limits, resolve) : null;
      if (!notice) continue;
      const resolvedKey = coverage.resolveKey(nativeReport(provider));
      if (
        !isActionableAuthLimitFailure(limits?.unavailable?.message) &&
        coverage.isCoveredByOther(
          resolvedKey,
          `native:${environmentId}:${provider.instanceId}`,
          now,
        )
      ) {
        continue;
      }
      const name = provider.displayName?.trim() || String(provider.driver);
      notices.add(`${label(environmentLabel, name)}: ${notice}`);
    }
    for (const source of sources) {
      const sourceCoveredRemotely =
        !LOCAL_SOURCE_CONFIG_ERROR_PATTERN.test(source.error ?? "") &&
        coverage.isSharedSourceCovered(environmentId, source, now);
      if (source.error) {
        if (!sourceCoveredRemotely) {
          notices.add(`${label(environmentLabel, source.label)}: ${source.error}`);
        }
      } else if (
        (source.kind === "http"
          ? (source.quotaAccounts?.length ?? 0)
          : source.kind === "magpie"
            ? source.accounts.length +
              (source.quotaAccounts?.length ?? 0) +
              (source.balances?.length ?? 0)
            : source.accounts.length) === 0
      ) {
        if (!sourceCoveredRemotely) {
          notices.add(
            resolve(
              msg`${{ source: label(environmentLabel, source.label) }}: No accounts reported.`,
            ),
          );
        }
      }
      for (const account of source.accounts) {
        const failed = failedAccounts.get(account);
        if (failed === undefined) continue;
        const notice = limitsNotice(account.usageLimits, resolve);
        if (!notice) continue;
        const providerName = PROVIDER_DISPLAY_NAMES[account.driver] ?? String(account.driver);
        const groupKey = `${failed.rowKey}\0${notice}`;
        const existing = groupedFailedAccounts.get(groupKey);
        if (!existing) {
          groupedFailedAccounts.set(groupKey, {
            providerName,
            accountName: failed.name,
            notice,
            sources: [{ environmentLabel, sourceLabel: source.label }],
          });
        } else if (
          !existing.sources.some(
            (entry) =>
              entry.environmentLabel === environmentLabel && entry.sourceLabel === source.label,
          )
        ) {
          existing.sources.push({ environmentLabel, sourceLabel: source.label });
        }
      }
    }
  }
  for (const entry of groupedFailedAccounts.values()) {
    const uniqueSources = [...new Set(entry.sources.map((item) => item.sourceLabel))];
    const uniqueEnvironments = [...new Set(entry.sources.map((item) => item.environmentLabel))];
    const where =
      presentations.size === 1
        ? uniqueSources.join(", ")
        : uniqueSources.length === 1
          ? `${uniqueSources[0]} · ${uniqueEnvironments.join(", ")}`
          : entry.sources
              .map((item) => `${item.environmentLabel} · ${item.sourceLabel}`)
              .join(", ");
    notices.add(`${entry.providerName} · ${entry.accountName} (${where}): ${entry.notice}`);
  }
  return [...notices];
}

/** @public */
export function formatDuration(ms: number, resolve: M = mSource): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return resolve(msg`${{ days }}d ${{ hours }}h`);
  if (hours > 0) return resolve(msg`${{ hours }}h ${{ minutes }}m`);
  // Time still left under a minute counts as a minute, so a countdown never reads "0m" early.
  return resolve(msg`${{ minutes: remaining > 0 ? Math.max(1, minutes) : 0 }}m`);
}

/** @public */
export function resetCreditChoices(
  credits: ServerProviderResetCredits,
  input: ProviderConsumeResetCreditInput,
  now: number,
  compact = false,
  resolve: M = mSource,
): ReadonlyArray<ResetCreditChoice> {
  const expiresIn = (at: string | undefined) =>
    at ? formatDuration(Date.parse(at) - now, resolve) : null;
  if (credits.options && "instanceId" in input) {
    return credits.options.map((option) => {
      const expires = expiresIn(option.expiresAt);
      return {
        key: option.creditId,
        summary: expires
          ? resolve(
              msg`${{ label: option.label }} · ${{ count: option.availableCount }} left · expires in ${{ expires }}`,
            )
          : resolve(msg`${{ label: option.label }} · ${{ count: option.availableCount }} left`),
        actionLabel: resolve(msg({ context: "button that redeems a reset credit" })`Use`),
        confirmDescription: resolve(
          msg`${{ label: option.label }}: ${{ description: option.description }} This cannot be undone.`,
        ),
        availableCount: option.availableCount,
        input: { ...input, creditId: option.creditId },
      };
    });
  }
  const count = credits.availableCount;
  const expires = expiresIn(credits.nextExpiresAt);
  return [
    {
      key: "next",
      summary:
        count === 0
          ? resolve(msg("No reset credits banked"))
          : compact
            ? expires
              ? resolve(msg`${{ count }} banked · expires in ${{ expires }}`)
              : resolve(msg`${{ count }} banked`)
            : expires
              ? resolve(
                  msg`${plural({ count }, { one: part`${{ count }} reset credit banked · next expires in ${{ expires }}`, other: part`${{ count }} reset credits banked · next expires in ${{ expires }}` })}`,
                )
              : resolve(
                  msg`${plural({ count }, { one: part`${{ count }} reset credit banked`, other: part`${{ count }} reset credits banked` })}`,
                ),
      actionLabel: resolve(msg("Use reset")),
      confirmDescription: resolve(
        msg(
          "This redeems one credit on your account and clears the current rate-limit windows. It cannot be undone.",
        ),
      ),
      availableCount: count,
      input,
    },
  ];
}

/**
 * `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m".
 * @public
 */
export function formatResetsIn(
  window: ServerProviderUsageWindow,
  now: number,
  resolve: M = mSource,
  style: "full" | "in" | "refill" = "full",
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") return resolve(msg("resets now"));
  if (countdown.kind === "momentarily") return resolve(msg("Resets momentarily"));
  const duration = formatDuration(countdown.ms, resolve);
  if (style === "in") {
    return resolve(msg({ context: "time until a usage window resets" })`in ${{ duration }}`);
  }
  if (style === "refill") return resolve(msg`↻ ${{ duration }}`);
  return resolve(msg`resets in ${{ duration }}`);
}
