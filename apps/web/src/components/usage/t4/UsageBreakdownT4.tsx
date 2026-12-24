import { useAtomValue } from "@effect/atom-react";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { parseUsageModelDisplay } from "@t3tools/shared/usageModelPresentation";
import { isModelCostUnknown, type MergedUsage, type ModelTotals } from "@t3tools/shared/usageMerge";
import { T, part, plural, useGT, useLocale } from "gt-react";
import type { ReactNode } from "react";

import { cn } from "../../../lib/utils";
import { environmentPresentations } from "../../../state/presentation";
import { EnvironmentMachineIcon } from "../../EnvironmentMachineIcon";
import { UsageModelVendorIcon } from "../UsageBrandIcon";
import { environmentSegments, sortEnvironmentsByMetric } from "../usageBreakdown";
import { PROVIDER_PRESENTATION } from "../usageProviders";
import { UsageShareBar } from "../UsageShareBar";

type Metric = "tokens" | "cost";

export function UsageModelCell({
  model,
  hasBar,
  value,
  peak,
  rowFigures,
  onSelect,
}: {
  readonly model: ModelTotals;
  readonly hasBar: boolean;
  readonly value: number;
  readonly peak: number;
  readonly rowFigures: string;
  readonly onSelect: () => void;
}) {
  const display = parseUsageModelDisplay(model.model, model.provider);
  const provider = PROVIDER_PRESENTATION[model.provider];
  return (
    <div className="flex items-center gap-2.5">
      <UsageModelVendorIcon
        brandIconId={display.brandIconId}
        provider={model.provider}
        className="size-4.5"
      />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onSelect}
          className="flex min-w-0 items-baseline gap-1.5 text-left text-foreground outline-none after:absolute after:inset-0"
        >
          <span className="truncate font-medium">{display.displayName}</span>
          {display.routePrefix !== null ? (
            <span className="truncate font-mono text-2xs text-muted-foreground/80">
              {display.routePrefix}
            </span>
          ) : null}
        </button>
        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: provider.color }}
          />
          <span>{provider.label}</span>
        </div>
        {hasBar ? (
          <div
            aria-hidden
            className={cn(
              "mt-1.5 h-1 max-w-52 overflow-hidden rounded-full bg-border/60",
              rowFigures,
            )}
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `max(0.5rem, ${(value / peak) * 100}%)`,
                backgroundColor: provider.color,
              }}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function UsageEnvironmentShareBar({
  merged,
  metric,
}: {
  readonly merged: MergedUsage;
  readonly metric: Metric;
}) {
  const gt = useGT();
  const locale = useLocale();
  if (merged.environments.length < 2) return null;
  return metric === "tokens" ? (
    <UsageShareBar
      label={gt`Tokens by environment`}
      segments={environmentSegments(merged.environments, "tokens")}
      format={(value) => formatTokens(value, locale)}
      showPercent
    />
  ) : (
    <UsageShareBar
      label={gt`Cost by environment`}
      segments={environmentSegments(merged.environments, "cost")}
      format={(value: number) => formatUsd(value, locale)}
      showPercent
    />
  );
}

interface BreakdownRow {
  readonly key: string;
  readonly label: ReactNode;
  readonly value: number;
  readonly costUsd: number;
  readonly costUnknown: boolean;
  readonly unpricedRecords: number;
  readonly tokenShare: number;
  readonly costShare: number;
  readonly totalTokens: number;
}

function BreakdownTable({
  heading,
  rows,
  metric,
  className,
}: {
  readonly heading: ReactNode;
  readonly rows: readonly BreakdownRow[];
  readonly metric: Metric;
  readonly className: string;
}) {
  const locale = useLocale();
  const peak = rows.reduce((max, row) => Math.max(max, row.value), 0);
  return (
    <table className={className}>
      <thead>
        <tr className="border-b border-border text-right text-xs text-muted-foreground">
          <th className="py-2 pr-3 pl-2 text-left font-normal">#</th>
          <th className="w-full py-2 text-left font-normal">{heading}</th>
          <th className="py-2 pl-6 font-normal">
            <T>Cost</T>
          </th>
          <th className="hidden py-2 pl-6 font-normal sm:table-cell">
            <T context="column heading, percentage share">Share</T>
          </th>
          <th className="py-2 pr-2 pl-6 font-normal">
            <T>Tokens</T>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={5} className="py-6 text-center text-muted-foreground">
              <T>No activity in this window.</T>
            </td>
          </tr>
        ) : (
          rows.map((row, index) => (
            <tr
              key={row.key}
              className="border-b border-border/50 text-right whitespace-nowrap text-muted-foreground tabular-nums"
            >
              <td className="py-2.5 pr-3 pl-2 text-left text-xs">{index + 1}</td>
              <td className="py-2.5 text-left whitespace-normal">
                {row.label}
                {row.value > 0 && peak > 0 ? (
                  <div aria-hidden className="mt-1.5 h-0.5 max-w-48">
                    <div
                      className="h-full rounded-full bg-foreground/60"
                      style={{ width: `max(0.5rem, ${(row.value / peak) * 100}%)` }}
                    />
                  </div>
                ) : null}
              </td>
              <td className="py-2.5 pl-6 text-foreground">
                {row.costUnknown ? (
                  <span className="text-muted-foreground">
                    <T>Unpriced</T>
                  </span>
                ) : (
                  <>
                    {formatUsd(row.costUsd, locale)}
                    {row.unpricedRecords > 0 ? (
                      <span className="block text-xs text-muted-foreground">
                        <T>Some unpriced</T>
                      </span>
                    ) : null}
                  </>
                )}
              </td>
              <td className="hidden py-2.5 pl-6 sm:table-cell">
                {metric === "tokens"
                  ? formatPercent(row.tokenShare, undefined, locale)
                  : row.costUnknown
                    ? ""
                    : formatPercent(row.costShare, undefined, locale)}
              </td>
              <td className="py-2.5 pr-2 pl-6">{formatTokens(row.totalTokens)}</td>
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
}

export function UsageProjectBreakdownTable({
  merged,
  metric,
  showEnvironment,
  className,
}: {
  readonly merged: MergedUsage;
  readonly metric: Metric;
  readonly showEnvironment: boolean;
  readonly className: string;
}) {
  const gt = useGT();
  const projects =
    metric === "tokens"
      ? merged.projects.toSorted((a, b) => b.totalTokens - a.totalTokens || b.costUsd - a.costUsd)
      : merged.projects;
  const rows = projects.map((project): BreakdownRow => ({
    key: project.key,
    value: metric === "tokens" ? project.totalTokens : project.costUsd,
    costUsd: project.costUsd,
    costUnknown: isModelCostUnknown(project),
    unpricedRecords: project.unpricedRecords,
    tokenShare: project.tokenShare,
    costShare: project.costShare,
    totalTokens: project.totalTokens,
    label: (
      <>
        <span className={project.kind === "project" ? "text-foreground" : ""}>
          {project.kind === "project" ? project.title : gt`No project`}
        </span>
        {project.kind === "project" && showEnvironment ? (
          <span className="ml-1.5 text-xs">{project.environmentLabel}</span>
        ) : null}
        {project.duplicateTitleId !== null ? (
          <span className="block text-xs">{gt`ID ${{ id: project.duplicateTitleId }}`}</span>
        ) : null}
      </>
    ),
  }));
  return (
    <BreakdownTable heading={<T>Project</T>} rows={rows} metric={metric} className={className} />
  );
}

export function UsageEnvironmentBreakdownTable({
  merged,
  metric,
  className,
}: {
  readonly merged: MergedUsage;
  readonly metric: Metric;
  readonly className: string;
}) {
  const gt = useGT();
  const locale = useLocale();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const rows = sortEnvironmentsByMetric(merged.environments, metric).map(
    (environment): BreakdownRow => {
      const formatted = formatCount(environment.sessions, locale);
      return {
        key: environment.environmentId,
        value: metric === "tokens" ? environment.totalTokens : environment.costUsd,
        costUsd: environment.costUsd,
        costUnknown: isModelCostUnknown(environment),
        unpricedRecords: environment.unpricedRecords,
        tokenShare: environment.tokenShare,
        costShare: environment.costShare,
        totalTokens: environment.totalTokens,
        label: (
          <div className="flex items-center gap-2">
            <EnvironmentMachineIcon
              kind={resolveEnvironmentMachineKind(
                presentations.get(environment.environmentId)?.serverConfig ?? null,
              )}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="text-foreground">{environment.label}</span>
            <span className="text-xs text-muted-foreground">
              {gt`${plural(
                { count: environment.sessions },
                { one: part`${{ formatted }} session`, other: part`${{ formatted }} sessions` },
              )}`}
            </span>
          </div>
        ),
      };
    },
  );
  return (
    <BreakdownTable
      heading={<T>Environment</T>}
      rows={rows}
      metric={metric}
      className={className}
    />
  );
}
