import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import { resolveEnvironmentLabel } from "@t3tools/contracts";
import {
  type LimitPace,
  type LimitPoolWindow,
  paceOf,
  paceRemainingPercent,
  remainingPercent,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import { Fragment, useSyncExternalStore, type ReactNode } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useUsagePagePreferences } from "../usage/usagePagePreferences";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { THREAD_DETAILS_PANEL_LABEL_CLASS } from "./threadDetailsPanelStyles";
import {
  formatCompactUsageWindowLabels,
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
  resolveUsageHeaderReset,
  usageLimitTone,
  type UsageLimitTone,
} from "./ThreadDetailsUsage.logic";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: msg("Ahead of pace"),
  on: msg("On pace"),
  under: msg("Under pace"),
};

const USAGE_EXPANDED_STORAGE_KEY = "t4code:thread-details-usage-expanded";
const usageExpandedListeners = new Set<() => void>();
let usageExpandedCache: boolean | null = null;

function readUsageExpandedFromStorage(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(USAGE_EXPANDED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function getUsageExpanded(): boolean {
  if (usageExpandedCache === null) {
    usageExpandedCache = readUsageExpandedFromStorage();
  }
  return usageExpandedCache;
}

function emitUsageExpandedChange(): void {
  for (const listener of usageExpandedListeners) {
    listener();
  }
}

function subscribeUsageExpanded(listener: () => void): () => void {
  usageExpandedListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      usageExpandedListeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== USAGE_EXPANDED_STORAGE_KEY) return;
    usageExpandedCache = readUsageExpandedFromStorage();
    emitUsageExpandedChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    usageExpandedListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function toggleUsageExpanded(): void {
  const next = !getUsageExpanded();
  usageExpandedCache = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(USAGE_EXPANDED_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Ignore storage quota / private mode failures.
    }
  }
  emitUsageExpandedChange();
}

const readServerUsageExpanded = () => false;

export interface ThreadDetailsUsageInput {
  readonly environmentId?: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
}

function toneValueClass(tone: UsageLimitTone): string {
  if (tone === "error") return "text-error-foreground font-semibold";
  if (tone === "warning") return "text-warning-foreground font-semibold";
  return "text-foreground/85";
}

interface CompactSummaryItem {
  readonly key: string;
  readonly label: string;
  readonly left: number;
}

/**
 * Collapsible single-row usage limits section (`Limits` + compact `5H 92% · 7D 34%`).
 * Clicking the header toggles the expanded bar view without shifting the header row.
 */
export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  model,
  providers,
  sources,
}: Omit<ThreadDetailsUsageInput, "contextWindow">) {
  const gt = useGT();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const expanded = useSyncExternalStore(
    subscribeUsageExpanded,
    getUsageExpanded,
    readServerUsageExpanded,
  );
  // Enabled and currently connected environments only so disk-cached offline configs never override live limits.
  const presentationsWithProviders = useAtomValue(
    environmentPresentations.presentationsWithProvidersAtom,
  );
  const usagePreferences = useUsagePagePreferences();
  const otherEnvironments = [...presentationsWithProviders.entries()]
    .filter(([, presentation]) => presentation.connection.phase === "connected")
    .map(([peerEnvironmentId, presentation]) => ({
      environmentId: peerEnvironmentId,
      label: resolveEnvironmentLabel(presentation.serverConfig, presentation.entry.target.label),
      providers: presentation.serverConfig?.providers ?? [],
      sources: presentation.serverConfig?.usageLimitSources ?? [],
    }));
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now, {
    ...(environmentId !== undefined ? { currentEnvironmentId: environmentId } : {}),
    otherEnvironments,
    ...(usagePreferences.hiddenLimitWindows !== undefined
      ? { hiddenWindowKeys: usagePreferences.hiddenLimitWindows }
      : {}),
  });
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources);
  if (!resolved && quotas.length === 0) return null;

  const instanceNotice = resolved?.kind === "instance" ? limitsNotice(resolved.limits, m) : null;
  const showInstanceRows =
    resolved?.kind === "instance" && (quotas.length === 0 || instanceNotice === null);

  const labelInputs: Array<{
    readonly id: string;
    readonly kind: ServerProviderUsageWindow["kind"];
    readonly label: string;
  }> = [];
  if (resolved?.kind === "pool") {
    for (const window of resolved.windows) {
      labelInputs.push({ id: `pool:${window.id}`, kind: window.kind, label: window.label });
    }
  } else if (showInstanceRows && instanceNotice === null) {
    for (const window of resolved.limits.windows) {
      labelInputs.push({ id: `inst:${window.id}`, kind: window.kind, label: window.label });
    }
  }
  for (const quota of quotas) {
    labelInputs.push({
      id: `quota:${quota.key}`,
      kind: quota.window.kind,
      label: quota.window.label,
    });
  }
  const shortLabels = formatCompactUsageWindowLabels(labelInputs);

  const compactItems: CompactSummaryItem[] = [];
  if (resolved?.kind === "pool") {
    for (const window of resolved.windows) {
      compactItems.push({
        key: `pool:${window.id}`,
        label: shortLabels.get(`pool:${window.id}`) ?? window.label,
        left: window.remainingPercent,
      });
    }
  } else if (showInstanceRows && instanceNotice === null) {
    for (const window of resolved.limits.windows) {
      compactItems.push({
        key: `inst:${window.id}`,
        label: shortLabels.get(`inst:${window.id}`) ?? window.label,
        left: remainingPercent(window),
      });
    }
  }
  for (const quota of quotas) {
    compactItems.push({
      key: `quota:${quota.key}`,
      label: shortLabels.get(`quota:${quota.key}`) ?? quota.window.label,
      left: remainingPercent(quota.window),
    });
  }
  const visibleCompactItems = compactItems.slice(0, 2);

  const headerReset = resolveUsageHeaderReset({ resolved, quotas, now });
  const headerResetText = headerReset
    ? headerReset.isWeekly
      ? gt`Weekly resets in ${{ duration: formatDuration(headerReset.remainingMs, m) }}`
      : gt`Resets in ${{ duration: formatDuration(headerReset.remainingMs, m) }}`
    : null;

  return (
    <section
      aria-label={gt`Usage limits`}
      className={cn("px-2 pt-2", expanded ? "pb-2.5" : "pb-2")}
    >
      <div className="flex flex-col">
        <ThreadDetailsControl
          variant="ghost"
          size="sm"
          part="row"
          aria-expanded={expanded}
          onClick={toggleUsageExpanded}
        >
          <span className={cn("shrink-0 text-xs", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            {gt({ context: "thread details usage header" })`Limits`}
          </span>
          <span className="flex-1" />
          {expanded ? (
            headerResetText ? (
              <span className="text-2xs font-normal tabular-nums text-muted-foreground/65">
                {headerResetText}
              </span>
            ) : null
          ) : visibleCompactItems.length > 0 ? (
            <span className="inline-flex items-baseline text-xs font-medium tabular-nums">
              {visibleCompactItems.map((item, index) => (
                <Fragment key={item.key}>
                  {index > 0 ? (
                    <span aria-hidden className="mx-1.5 font-normal text-muted-foreground/45">
                      ·
                    </span>
                  ) : null}
                  <span className="mr-1 text-2xs font-normal text-muted-foreground/80">
                    {item.label}
                  </span>
                  <span
                    className={toneValueClass(usageLimitTone(item.left))}
                  >{`${item.left}%`}</span>
                </Fragment>
              ))}
            </span>
          ) : instanceNotice ? (
            <span className="text-xs font-normal text-muted-foreground">{gt`Unavailable`}</span>
          ) : null}
        </ThreadDetailsControl>

        {expanded ? (
          <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 pt-0.5 text-xs">
            {resolved?.kind === "pool"
              ? resolved.windows.map((window) => (
                  <PoolRow
                    key={window.id}
                    displayLabel={shortLabels.get(`pool:${window.id}`) ?? window.label}
                    window={window}
                    now={now}
                    {...(resolved.sourceLabel ? { environmentLabel: resolved.sourceLabel } : {})}
                  />
                ))
              : showInstanceRows && (
                  <InstanceRows
                    limits={resolved.limits}
                    now={now}
                    shortLabels={shortLabels}
                    {...(resolved.sourceLabel ? { sourceLabel: resolved.sourceLabel } : {})}
                  />
                )}
            {quotas.map(({ key, accountLabel, window }) => (
              <LimitRow
                key={key}
                displayLabel={shortLabels.get(`quota:${key}`) ?? window.label}
                window={window}
                now={now}
                accountLabel={accountLabel}
              />
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function InstanceRows({
  limits,
  now,
  shortLabels,
  sourceLabel,
}: {
  readonly limits: ServerProviderUsageLimits;
  readonly now: number;
  readonly shortLabels: ReadonlyMap<string, string>;
  readonly sourceLabel?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const notice = limitsNotice(limits, m);
  if (notice) {
    return (
      <UsageRow
        label={gt({ context: "usage limits row label" })`Limits`}
        fill={null}
        tone={null}
        value={gt`Unavailable`}
        tooltip={<span className="text-foreground">{notice}</span>}
        opensUsage
      />
    );
  }
  return limits.windows.map((window) => (
    <LimitRow
      key={window.id}
      displayLabel={shortLabels.get(`inst:${window.id}`) ?? window.label}
      window={window}
      now={now}
      {...(sourceLabel ? { sourceLabel } : {})}
    />
  ));
}

function LimitRow({
  displayLabel,
  window,
  now,
  accountLabel,
  sourceLabel,
}: {
  readonly displayLabel: string;
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
  readonly accountLabel?: string;
  readonly sourceLabel?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = remainingPercent(window);
  const pace = paceOf(window, now);
  const timeLeft = paceRemainingPercent(window, now);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  return (
    <UsageRow
      label={displayLabel}
      fill={left}
      tone={usageLimitTone(left)}
      tick={timeLeft}
      value={`${left}%`}
      ariaValue={gt`${{ left }}% left`}
      opensUsage
      tooltip={
        <>
          <span className="text-foreground">
            {gt`${{ label: window.label }}: ${{ left }}% left`}
          </span>
          {accountLabel ? <span className="text-muted-foreground">{accountLabel}</span> : null}
          {pace && timeLeft !== null ? (
            <span className="text-muted-foreground">
              {m(PACE_LABEL[pace])} · {gt`${{ timeLeft }}% of the window left`}
            </span>
          ) : null}
          {window.resetsAt && resetsAt > now ? (
            <span className="text-muted-foreground">
              {gt`Resets in ${{ duration: formatDuration(resetsAt - now, m) }} · ${{ time: formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m) }}`}
            </span>
          ) : null}
          {sourceLabel ? (
            <span className="text-muted-foreground">{gt`From ${{ sources: sourceLabel }}`}</span>
          ) : null}
        </>
      }
    />
  );
}

function PoolRow({
  displayLabel,
  window,
  now,
  environmentLabel,
}: {
  readonly displayLabel: string;
  readonly window: LimitPoolWindow;
  readonly now: number;
  readonly environmentLabel?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const left = window.remainingPercent;
  const accounts = window.members.length;
  const from = poolSources(window);
  const hubLabels = environmentLabel
    ? from.hubs.map((hubLabel) => `${environmentLabel} (${hubLabel})`)
    : from.hubs;
  const sourceLabels = [
    ...hubLabels,
    ...(from.signedIn ? [environmentLabel ?? gt`Signed-in accounts`] : []),
  ];
  const next = nextPoolReset(window, now);
  const resetsAt = next?.member.window.resetsAt;
  const reset =
    next && resetsAt
      ? {
          duration: formatDuration(next.at - now, m),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, m),
        }
      : null;
  return (
    <UsageRow
      label={displayLabel}
      fill={left}
      tone={usageLimitTone(left)}
      value={`${left}%`}
      ariaValue={gt`${{ left }}% left`}
      opensUsage
      tooltip={
        <>
          <span className="text-foreground">
            {accounts > 1
              ? gt`${{ label: window.label }}: ${{ left }}% left across ${{ accounts }} accounts`
              : gt`${{ label: window.label }}: ${{ left }}% left`}
          </span>
          {window.pace ? (
            <span className="text-muted-foreground">{m(PACE_LABEL[window.pace])}</span>
          ) : null}
          {next && reset ? (
            <span className="text-muted-foreground">
              {accounts > 1
                ? gt`+${{ percent: next.restoresPercent }}% in ${{ duration: reset.duration }} · ${{ time: reset.time }}`
                : gt`Resets in ${{ duration: reset.duration }} · ${{ time: reset.time }}`}
            </span>
          ) : null}
          {sourceLabels.length > 0 ? (
            <span className="text-muted-foreground">
              {gt`From ${{ sources: sourceLabels.join(", ") }}`}
            </span>
          ) : null}
        </>
      }
    />
  );
}

/** One label, bar, and value row; hovering opens the details tooltip and clicking opens `/usage`. */
function UsageRow({
  label,
  fill,
  tone,
  tick = null,
  value,
  ariaValue = value,
  tooltip,
  muted = false,
  opensUsage = false,
}: {
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly fill: number | null;
  readonly tone: UsageLimitTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: string;
  readonly ariaValue?: string;
  readonly tooltip: ReactNode;
  readonly muted?: boolean;
  readonly opensUsage?: boolean;
}) {
  const gt = useGT();
  const rowProps = {
    "aria-label": gt`${{ label }}: ${{ value: ariaValue }}`,
    className: cn(
      "col-span-3 grid h-6 grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]",
      opensUsage
        ? "group cursor-pointer active:bg-black/[0.06] dark:active:bg-white/[0.12]"
        : "cursor-default",
    ),
  };
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          opensUsage ? <Link to="/usage" {...rowProps} /> : <div tabIndex={0} {...rowProps} />
        }
      >
        <span className="max-w-28 truncate text-muted-foreground group-hover:text-foreground">
          {label}
        </span>
        {fill !== null ? (
          <span className="relative h-[5px] rounded-full bg-muted-foreground/22 dark:bg-muted-foreground/20">
            {fill > 0 ? (
              <span
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  tone === "error"
                    ? "bg-error"
                    : tone === "warning"
                      ? "bg-warning"
                      : muted
                        ? "bg-muted-foreground"
                        : "bg-foreground/80",
                )}
                style={{ width: `max(${fill}%, 6px)` }}
              />
            ) : null}
            {tick !== null ? (
              <span
                aria-hidden
                className="absolute -top-[1.5px] h-[8px] w-[2px] -translate-x-1/2 rounded-full bg-foreground/85 ring-1 ring-card"
                style={{ left: `clamp(1px, ${tick}%, calc(100% - 1px))` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            // Text-only rows span the bar column so they never widen the shared value column.
            "text-end font-medium whitespace-nowrap tabular-nums",
            fill === null && "col-span-2",
            tone === "error"
              ? "text-error-foreground font-semibold"
              : tone === "warning"
                ? "text-warning-foreground font-semibold"
                : fill === null
                  ? "text-muted-foreground"
                  : "text-foreground/80",
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">
          {tooltip}
          {opensUsage ? <span className="text-muted-foreground">{gt`Open usage`}</span> : null}
        </div>
      </TooltipPopup>
    </Tooltip>
  );
}
