import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  isModelCostUnknown,
  type EnvironmentTotals,
  type MergedUsage,
  type ProjectTotals,
} from "@t3tools/shared/usageMerge";
import {
  formatCount,
  formatPercent,
  formatTokens,
  formatUsd,
  type UsageWindowId,
} from "@t3tools/shared/usageFormat";
import { parseUsageModelDisplay } from "@t3tools/shared/usageModelPresentation";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { cn } from "../../../lib/cn";
import { useFormattingLocale } from "../../../i18n/formattingLocale";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "../../settings/components/SettingsSection";
import { UsageModelVendorIcon } from "../UsageBrandIcon";
import type { UsageChartMetric } from "../usageChartData";
import { PROVIDER_LABEL, useProviderColors, useUsageMixColors } from "../usageProviders";
import type { UsageLimitsViewMode } from "./UsageLimitsPooled";

export type UsageBreakdown = "model" | "project" | "environment";

const BREAKDOWN_OPTIONS = [
  { value: "model", label: msg("Model") },
  { value: "project", label: msg("Project") },
  { value: "environment", label: msg("Environment") },
] as const satisfies readonly { value: UsageBreakdown; label: string }[];

export const WINDOW_OPTIONS = [
  {
    value: "5h",
    label: msg({ context: "short label for the past 5 hours" })`5h`,
    accessibilityLabel: msg("Past 5 hours"),
  },
  {
    value: "12h",
    label: msg({ context: "short label for the past 12 hours" })`12h`,
    accessibilityLabel: msg("Past 12 hours"),
  },
  {
    value: "24h",
    label: msg({ context: "short label for the past 24 hours" })`24h`,
    accessibilityLabel: msg("Past 24 hours"),
  },
  {
    value: "7d",
    label: msg({ context: "short label for the past 7 days" })`7d`,
    accessibilityLabel: msg("Past 7 days"),
  },
  {
    value: "30d",
    label: msg({ context: "short label for the past 30 days" })`30d`,
    accessibilityLabel: msg("Past 30 days"),
  },
  {
    value: "90d",
    label: msg({ context: "short label for the past 90 days" })`90d`,
    accessibilityLabel: msg("Past 90 days"),
  },
  {
    value: "180d",
    label: msg({ context: "short label for the past 180 days" })`180d`,
    accessibilityLabel: msg("Past 180 days"),
  },
] as const satisfies readonly {
  readonly value: UsageWindowId;
  readonly label: string | Msg;
  readonly accessibilityLabel: string;
}[];

const LIMITS_VIEW_MODE_OPTIONS = [
  { value: "compact", label: msg({ context: "compact limits grid view" })`Compact` },
  { value: "standard", label: msg({ context: "standard detailed limits view" })`Standard` },
] as const satisfies readonly { value: UsageLimitsViewMode; label: string | Msg }[];

export function useUsageLimitsViewMode() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, "usage limits view mode");
  const mode: UsageLimitsViewMode =
    AsyncResult.isSuccess(preferencesResult) &&
    preferencesResult.value.usageLimitsViewMode === "standard"
      ? "standard"
      : "compact";
  const setMode = (next: UsageLimitsViewMode) => {
    void savePreferences({ usageLimitsViewMode: next });
  };
  return [mode, setMode] as const;
}

export function UsageLimitsViewModeControl() {
  const m = useMessages();
  const [mode, setMode] = useUsageLimitsViewMode();
  const options = LIMITS_VIEW_MODE_OPTIONS.map((option) => ({
    ...option,
    label: m(option.label),
  }));
  return (
    <View className="flex-1 flex-row">
      <SegmentedControl
        options={options}
        selected={mode}
        onSelect={setMode}
        size="compact"
        className="w-48 shrink-0"
      />
    </View>
  );
}

export function EnvironmentsShareSection(props: {
  readonly merged: MergedUsage;
  readonly metric: UsageChartMetric;
}) {
  const { merged, metric } = props;
  const colors = useUsageMixColors();
  const gt = useGT();
  const locale = useFormattingLocale();
  if (merged.environments.length <= 1) return null;
  const palette = [
    colors.output,
    colors.cacheWrite,
    colors.input,
    colors.other,
    colors.cacheRead,
  ] as const;
  // Hermes lacks toSorted.
  const ordered = [...merged.environments].sort((a, b) =>
    metric === "tokens"
      ? b.totalTokens - a.totalTokens || b.costUsd - a.costUsd
      : b.costUsd - a.costUsd || b.totalTokens - a.totalTokens,
  );
  const segments = ordered.map((environment, index) => ({
    key: environment.environmentId,
    label: environment.label,
    value: metric === "tokens" ? environment.totalTokens : environment.costUsd,
    color: palette[index % palette.length]!,
  }));
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) return null;
  return (
    <SettingsSection
      title={metric === "tokens" ? gt`Tokens by environment` : gt`Cost by environment`}
    >
      <EnvironmentShareBar
        label={gt`By environment`}
        segments={segments}
        format={
          metric === "tokens"
            ? (value) => formatTokens(value, locale)
            : (value) => formatUsd(value, locale)
        }
      />
    </SettingsSection>
  );
}

function EnvironmentShareBar(props: {
  readonly label: string;
  readonly segments: readonly { key: string; label: string; value: number; color: string }[];
  readonly format: (value: number) => string;
}) {
  const locale = useFormattingLocale();
  const visible = props.segments.filter((segment) => segment.value > 0);
  const total = visible.reduce((sum, segment) => sum + segment.value, 0);
  if (visible.length === 0 || total <= 0) return null;

  return (
    <View className="gap-2.5 px-4 py-[18px]">
      <Text className="text-[13px] text-foreground-muted">{props.label}</Text>
      <View className="h-2 flex-row gap-0.5">
        {visible.map((segment) => (
          <View
            key={segment.key}
            className="h-full rounded-sm"
            // Grow by percent share: flex-grow values summing under 1 leave part of the track empty.
            style={{ flex: (segment.value / total) * 100, backgroundColor: segment.color }}
          />
        ))}
      </View>
      <View className="flex-row flex-wrap gap-x-4 gap-y-1.5">
        {visible.map((segment) => (
          <View key={segment.key} className="flex-row items-center gap-1.5">
            <View className="size-2 rounded-full" style={{ backgroundColor: segment.color }} />
            <Text className="text-[13px] text-foreground-muted">{segment.label}</Text>
            <Text className="text-[13px] tabular-nums text-foreground">
              {props.format(segment.value)}
            </Text>
            <Text className="text-[13px] tabular-nums text-foreground-muted">
              {formatPercent(segment.value / total, undefined, locale)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function chunkRows<T>(items: readonly T[], columns: 1 | 2): readonly (readonly T[])[] {
  if (columns === 1) return items.map((item) => [item]);
  const rows: (readonly T[])[] = [];
  for (let index = 0; index < items.length; index += columns) {
    rows.push(items.slice(index, index + columns));
  }
  return rows;
}

export function UsageBreakdownSection(props: {
  readonly merged: MergedUsage;
  readonly metric: UsageChartMetric;
  readonly columns: 1 | 2;
  readonly breakdown: UsageBreakdown;
  readonly onBreakdownChange: (value: UsageBreakdown) => void;
  readonly showEnvironment: boolean;
}) {
  const { merged, metric } = props;
  const colors = useProviderColors();
  const gt = useGT();
  const locale = useFormattingLocale();
  const m = useMessages();
  if (
    merged.models.length === 0 &&
    merged.projects.length === 0 &&
    merged.environments.length === 0
  )
    return null;

  const breakdownOptions = BREAKDOWN_OPTIONS.map((option) => ({
    ...option,
    label: m(option.label),
  }));

  // Hermes lacks toSorted.
  const ordered = [...merged.models].sort((a, b) =>
    metric === "cost"
      ? b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
      : b.totalTokens - a.totalTokens || b.costUsd - a.costUsd,
  );
  const peak =
    ordered[0] === undefined
      ? 0
      : metric === "tokens"
        ? ordered[0].totalTokens
        : ordered[0].costUsd;
  const unpricedLabel = gt({ context: "model with no known price" })`Unpriced`;

  return (
    <SettingsSection
      title={gt`Breakdown`}
      trailing={
        <SegmentedControl
          options={breakdownOptions}
          selected={props.breakdown}
          onSelect={props.onBreakdownChange}
          size="compact"
          role="tab"
          className="w-60 shrink-0"
        />
      }
    >
      {props.breakdown === "project" ? (
        <ProjectRows
          projects={merged.projects}
          metric={metric}
          columns={props.columns}
          showEnvironment={props.showEnvironment}
        />
      ) : props.breakdown === "environment" ? (
        <EnvironmentRows
          environments={merged.environments}
          metric={metric}
          columns={props.columns}
        />
      ) : (
        <View className="gap-3.5 px-4 py-[18px]">
          {chunkRows(ordered, props.columns).map((row) => (
            <View
              key={row.map((model) => `${model.provider}:${model.model}`).join("|")}
              className={props.columns === 2 ? "flex-row gap-4" : undefined}
            >
              {row.map((model) => {
                const presentation = parseUsageModelDisplay(model.model, model.provider);
                const unknown = isModelCostUnknown(model);
                const harnessLabel = PROVIDER_LABEL[model.provider];
                const harnessColor = colors[model.provider];
                const share =
                  metric === "tokens" ? model.tokenShare : unknown ? null : model.costShare;
                const magnitude =
                  metric === "tokens" ? model.totalTokens : unknown ? 0 : model.costUsd;
                const barPercent =
                  magnitude > 0 && peak > 0 ? Math.max(2, (magnitude / peak) * 100) : 0;
                const primaryValue =
                  metric === "tokens"
                    ? formatTokens(model.totalTokens, locale)
                    : unknown
                      ? unpricedLabel
                      : formatUsd(model.costUsd, locale);
                const secondaryValue =
                  metric === "tokens"
                    ? unknown
                      ? unpricedLabel
                      : formatUsd(model.costUsd, locale)
                    : formatTokens(model.totalTokens, locale);
                const subtitle =
                  share !== null
                    ? `${harnessLabel} · ${formatPercent(share, undefined, locale)}`
                    : harnessLabel;
                const accessibilityLabel = [
                  presentation.displayName,
                  presentation.routePrefix,
                  subtitle,
                  primaryValue,
                  secondaryValue,
                ]
                  .filter((part): part is string => part !== null && part.length > 0)
                  .join(", ");

                return (
                  <View
                    key={`${model.provider}:${model.model}`}
                    accessible
                    accessibilityLabel={accessibilityLabel}
                    className={
                      props.columns === 2
                        ? "min-w-0 flex-1 flex-row items-center gap-3"
                        : "flex-row items-center gap-3"
                    }
                  >
                    <View className="shrink-0 items-center justify-center">
                      <UsageModelVendorIcon
                        brandIconId={presentation.brandIconId}
                        provider={model.provider}
                        size={props.columns === 2 ? 20 : 19}
                      />
                    </View>
                    <View className="min-w-0 flex-1 gap-1">
                      <View className="min-w-0 flex-row items-baseline gap-1.5">
                        <Text
                          className="shrink text-[15px] font-t3-medium text-foreground"
                          numberOfLines={1}
                        >
                          {presentation.displayName}
                        </Text>
                        {presentation.routePrefix !== null ? (
                          <Text
                            className="max-w-[42%] shrink-0 font-mono text-[11px] text-foreground-tertiary"
                            numberOfLines={1}
                          >
                            {presentation.routePrefix}
                          </Text>
                        ) : null}
                      </View>
                      <View className="flex-row items-center gap-1.5">
                        <View
                          className="size-1.5 shrink-0 rounded-full"
                          style={{ backgroundColor: harnessColor }}
                        />
                        <Text
                          className="min-w-0 flex-1 text-xs tabular-nums text-foreground-muted"
                          numberOfLines={1}
                        >
                          {subtitle}
                        </Text>
                      </View>
                      <View className="mt-0.5 h-[3.5px] overflow-hidden rounded-full bg-border-subtle">
                        {barPercent > 0 ? (
                          <View
                            className="h-full rounded-full"
                            style={{ width: `${barPercent}%`, backgroundColor: harnessColor }}
                          />
                        ) : null}
                      </View>
                    </View>
                    <View className="shrink-0 items-end justify-center gap-0.5 pl-1">
                      <Text
                        className={cn(
                          "text-[15px] font-t3-semibold tabular-nums",
                          metric === "cost" && unknown
                            ? "text-foreground-muted"
                            : "text-foreground",
                        )}
                        numberOfLines={1}
                      >
                        {primaryValue}
                      </Text>
                      <Text
                        className="text-xs tabular-nums text-foreground-muted"
                        numberOfLines={1}
                      >
                        {secondaryValue}
                      </Text>
                    </View>
                  </View>
                );
              })}
              {props.columns === 2 && row.length === 1 ? (
                <View aria-hidden className="flex-1" />
              ) : null}
            </View>
          ))}
        </View>
      )}
    </SettingsSection>
  );
}

function ProjectRows(props: {
  readonly projects: readonly ProjectTotals[];
  readonly metric: UsageChartMetric;
  readonly columns: 1 | 2;
  readonly showEnvironment: boolean;
}) {
  const { metric } = props;
  const gt = useGT();
  const locale = useFormattingLocale();
  // Hermes lacks toSorted.
  const ordered = [...props.projects].sort((a, b) =>
    metric === "cost"
      ? b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
      : b.totalTokens - a.totalTokens || b.costUsd - a.costUsd,
  );
  const peak =
    ordered[0] === undefined
      ? 0
      : metric === "tokens"
        ? ordered[0].totalTokens
        : ordered[0].costUsd;

  return (
    <View className="gap-3.5 px-4 py-[18px]">
      {chunkRows(ordered, props.columns).map((row) => (
        <View
          key={row.map((project) => project.key).join("|")}
          className={props.columns === 2 ? "flex-row gap-4" : undefined}
        >
          {row.map((project) => {
            const unknown = isModelCostUnknown(project);
            const magnitude = metric === "tokens" ? project.totalTokens : project.costUsd;
            const label = project.kind === "project" ? project.title : gt`No project`;
            const value =
              metric === "tokens"
                ? formatTokens(project.totalTokens, locale)
                : unknown
                  ? gt({ context: "model with no known price" })`Unpriced`
                  : formatUsd(project.costUsd, locale);
            const detail = [
              project.kind === "project" && props.showEnvironment ? project.environmentLabel : null,
              project.duplicateTitleId !== null ? gt`ID ${{ id: project.duplicateTitleId }}` : null,
              metric === "tokens"
                ? unknown
                  ? gt`${{ share: formatPercent(project.tokenShare, undefined, locale) }} of tokens · no known rates`
                  : gt`${{ share: formatPercent(project.tokenShare, undefined, locale) }} of tokens · ${{ cost: formatUsd(project.costUsd, locale) }}`
                : unknown
                  ? gt`no known rates · ${{ tokens: formatTokens(project.totalTokens, locale) }} tokens`
                  : gt`${{ share: formatPercent(project.costShare, undefined, locale) }} of cost · ${{ tokens: formatTokens(project.totalTokens, locale) }} tokens`,
              !unknown && project.unpricedRecords > 0 ? gt`Some unpriced` : null,
            ]
              .filter((part) => part !== null)
              .join(" · ");

            return (
              <View
                key={project.key}
                accessible
                accessibilityLabel={`${label}, ${value}, ${detail}`}
                className={
                  props.columns === 2
                    ? "min-w-0 flex-1 flex-row items-center gap-3"
                    : "flex-row items-center gap-3"
                }
              >
                <View className="min-w-0 flex-1 gap-1">
                  <Text
                    className={
                      project.kind === "project"
                        ? "text-[15px] font-t3-medium text-foreground"
                        : "text-[15px] font-t3-medium text-foreground-muted"
                    }
                    numberOfLines={1}
                  >
                    {label}
                  </Text>
                  <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
                    {detail}
                  </Text>
                  {magnitude > 0 && peak > 0 ? (
                    <View className="mt-0.5 h-[3.5px] overflow-hidden rounded-full bg-border-subtle">
                      <View
                        className="h-full rounded-full bg-foreground-muted"
                        style={{ width: `${(magnitude / peak) * 100}%` }}
                      />
                    </View>
                  ) : null}
                </View>
                <Text
                  className="shrink-0 text-[15px] font-t3-semibold tabular-nums text-foreground"
                  numberOfLines={1}
                >
                  {value}
                </Text>
              </View>
            );
          })}
          {props.columns === 2 && row.length === 1 ? <View aria-hidden className="flex-1" /> : null}
        </View>
      ))}
    </View>
  );
}

function EnvironmentRows(props: {
  readonly environments: readonly EnvironmentTotals[];
  readonly metric: UsageChartMetric;
  readonly columns: 1 | 2;
}) {
  const { metric } = props;
  const gt = useGT();
  const locale = useFormattingLocale();
  // Hermes lacks toSorted.
  const ordered = [...props.environments].sort((a, b) =>
    metric === "cost"
      ? b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
      : b.totalTokens - a.totalTokens || b.costUsd - a.costUsd,
  );
  const peak =
    ordered[0] === undefined
      ? 0
      : metric === "tokens"
        ? ordered[0].totalTokens
        : ordered[0].costUsd;

  return (
    <View className="gap-3.5 px-4 py-[18px]">
      {chunkRows(ordered, props.columns).map((row) => (
        <View
          key={row.map((environment) => environment.environmentId).join("|")}
          className={props.columns === 2 ? "flex-row gap-4" : undefined}
        >
          {row.map((environment) => {
            const unknown = isModelCostUnknown(environment);
            const magnitude = metric === "tokens" ? environment.totalTokens : environment.costUsd;
            const value =
              metric === "tokens"
                ? formatTokens(environment.totalTokens, locale)
                : unknown
                  ? gt({ context: "model with no known price" })`Unpriced`
                  : formatUsd(environment.costUsd, locale);
            const sessionLabel = gt`${plural({ count: environment.sessions }, { one: part`${{ formatted: formatCount(environment.sessions, locale) }} session`, other: part`${{ formatted: formatCount(environment.sessions, locale) }} sessions` })}`;
            const detail = [
              sessionLabel,
              metric === "tokens"
                ? unknown
                  ? gt`${{ share: formatPercent(environment.tokenShare, undefined, locale) }} of tokens · no known rates`
                  : gt`${{ share: formatPercent(environment.tokenShare, undefined, locale) }} of tokens · ${{ cost: formatUsd(environment.costUsd, locale) }}`
                : unknown
                  ? gt`no known rates · ${{ tokens: formatTokens(environment.totalTokens, locale) }} tokens`
                  : gt`${{ share: formatPercent(environment.costShare, undefined, locale) }} of cost · ${{ tokens: formatTokens(environment.totalTokens, locale) }} tokens`,
              !unknown && environment.unpricedRecords > 0 ? gt`Some unpriced` : null,
            ]
              .filter((part) => part !== null)
              .join(" · ");

            return (
              <View
                key={environment.environmentId}
                accessible
                accessibilityLabel={`${environment.label}, ${value}, ${detail}`}
                className={
                  props.columns === 2
                    ? "min-w-0 flex-1 flex-row items-center gap-3"
                    : "flex-row items-center gap-3"
                }
              >
                <View className="min-w-0 flex-1 gap-1">
                  <Text className="text-[15px] font-t3-medium text-foreground" numberOfLines={1}>
                    {environment.label}
                  </Text>
                  <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
                    {detail}
                  </Text>
                  {magnitude > 0 && peak > 0 ? (
                    <View className="mt-0.5 h-[3.5px] overflow-hidden rounded-full bg-border-subtle">
                      <View
                        className="h-full rounded-full bg-foreground-muted"
                        style={{ width: `${(magnitude / peak) * 100}%` }}
                      />
                    </View>
                  ) : null}
                </View>
                <Text
                  className="shrink-0 text-[15px] font-t3-semibold tabular-nums text-foreground"
                  numberOfLines={1}
                >
                  {value}
                </Text>
              </View>
            );
          })}
          {props.columns === 2 && row.length === 1 ? <View aria-hidden className="flex-1" /> : null}
        </View>
      ))}
    </View>
  );
}
