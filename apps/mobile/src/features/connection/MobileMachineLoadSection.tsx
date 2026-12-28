import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { Fragment } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListDivider } from "../../components/ui/ListDivider";
import { cn } from "../../lib/cn";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  type MobileHostLoadTone,
  toneForUsagePercent,
  useMobileHostResources,
} from "./useMobileHostResources";

const HISTORY_SLOT_IDS = [
  "s00",
  "s01",
  "s02",
  "s03",
  "s04",
  "s05",
  "s06",
  "s07",
  "s08",
  "s09",
  "s10",
  "s11",
  "s12",
  "s13",
  "s14",
  "s15",
  "s16",
  "s17",
  "s18",
  "s19",
  "s20",
  "s21",
  "s22",
  "s23",
] as const;
const SPARK_HEIGHT = 28;
const EMPTY_HISTORY: ReadonlyArray<number> = [];

function formatMemoryBytes(bytes: number): string {
  if (bytes >= 1024 ** 4) {
    return `${(bytes / 1024 ** 4).toFixed(1)} TB`;
  }
  return formatBytes(bytes);
}

function formatCompactDecimal(value: number): string {
  if (value >= 100) return String(Math.round(value));
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** Formats disk capacity by host OS convention (1000-based on macOS, 1024-based on Windows/Linux). */
function formatDiskBytes(bytes: number, base: 1000 | 1024): string {
  const safe = Math.max(0, bytes);
  if (Math.round(safe) < base) return `${Math.round(safe)} B`;
  const kb = base;
  const mb = kb * base;
  const gb = mb * base;
  const tb = gb * base;
  if (safe >= tb - gb / 2) return `${formatCompactDecimal(safe / tb)} TB`;
  if (safe >= gb - mb / 2) return `${formatCompactDecimal(safe / gb)} GB`;
  if (safe >= mb - kb / 2) return `${formatCompactDecimal(safe / mb)} MB`;
  return `${formatCompactDecimal(safe / kb)} KB`;
}

function toneTextClassName(tone: MobileHostLoadTone, isEmpty: boolean): string {
  if (tone === "error") return "text-danger-foreground/80";
  if (tone === "warning") return "text-warning-foreground/80";
  if (isEmpty) return "text-foreground-muted";
  return "text-foreground";
}

function toneBarClassName(tone: MobileHostLoadTone): string {
  if (tone === "error") return "bg-danger-foreground/65";
  if (tone === "warning") return "bg-warning-foreground/65";
  return "bg-foreground/75";
}

function MiniHistoryBars(props: {
  readonly values: ReadonlyArray<number>;
  readonly tone: MobileHostLoadTone;
}) {
  const visible = props.values.slice(-HISTORY_SLOT_IDS.length);
  const padCount = Math.max(0, HISTORY_SLOT_IDS.length - visible.length);
  const activeBarClass = toneBarClassName(props.tone);

  return (
    <View
      className="h-[28px] min-w-0 max-w-[260px] flex-1 flex-row items-end gap-[2.5px]"
      accessible={false}
    >
      {HISTORY_SLOT_IDS.map((slotId, index) => {
        const valueIndex = index - padCount;
        const sample = valueIndex >= 0 ? visible[valueIndex] : undefined;
        if (sample === undefined || !Number.isFinite(sample)) {
          return (
            <View
              key={slotId}
              className="h-[3px] min-w-[2px] flex-1 rounded-full bg-subtle-strong"
            />
          );
        }
        const clamped = Math.max(0, Math.min(100, sample));
        const height = Math.max(3, (clamped / 100) * SPARK_HEIGHT);
        return (
          <View
            key={slotId}
            className={cn("min-w-[2px] flex-1 rounded-full", activeBarClass)}
            style={{ height }}
          />
        );
      })}
    </View>
  );
}

export function MobileMachineLoadSection(props: {
  readonly environmentId: EnvironmentId;
  readonly connected: boolean;
}) {
  const gt = useGT();
  const load = useMobileHostResources(props.environmentId, props.connected);
  const hostOs = useAtomValue(
    serverEnvironment.configValueAtom(props.environmentId),
    (config) => config?.environment.platform.os ?? null,
  );
  const diskBase: 1000 | 1024 = hostOs === "darwin" ? 1000 : 1024;

  if (!props.connected) {
    return null;
  }

  const cpuSubtitleParts: Array<string> = [];
  if (load !== null && load.cpuCount > 0) {
    cpuSubtitleParts.push(gt`${{ count: load.cpuCount }} cores`);
  }
  if (load?.load1m !== null && load?.load1m !== undefined) {
    cpuSubtitleParts.push(gt`load ${{ value: load.load1m }}`);
  }
  const cpuSubtitle = cpuSubtitleParts.join(" · ");

  const memorySubtitle =
    load !== null && load.memoryUsedBytes !== null && load.memoryTotalBytes !== null
      ? `${formatMemoryBytes(load.memoryUsedBytes)} / ${formatMemoryBytes(load.memoryTotalBytes)}`
      : null;

  const cpuPercent = load?.cpuPercent ?? null;
  const memoryPercent = load?.memoryPercent ?? null;
  const cpuTone = load?.cpuTone ?? null;
  const memoryTone = load?.memoryTone ?? null;

  const diskRows: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly freeBytes: number;
    readonly totalBytes: number;
    readonly percent: number;
  }> =
    load === null
      ? []
      : load.disks.length > 0
        ? load.disks
            .filter((disk) => disk.totalBytes > 0)
            .slice(0, 4)
            .map((disk) => {
              const usedBytes = Math.max(0, disk.totalBytes - disk.freeBytes);
              const percent = Math.max(
                0,
                Math.min(100, Math.round((usedBytes / disk.totalBytes) * 100)),
              );
              return {
                key: disk.mount,
                label: load.disks.length === 1 ? gt`Disk` : (disk.label ?? disk.mount),
                freeBytes: disk.freeBytes,
                totalBytes: disk.totalBytes,
                percent,
              };
            })
        : load.diskTotalBytes !== null && load.diskFreeBytes !== null && load.diskPercent !== null
          ? [
              {
                key: "primary",
                label: gt`Disk`,
                freeBytes: load.diskFreeBytes,
                totalBytes: load.diskTotalBytes,
                percent: load.diskPercent,
              },
            ]
          : [];

  return (
    <SettingsSection
      title={gt`Machine load`}
      trailing={
        <Text textRole="footnote" className="px-2 text-foreground-muted">
          {gt`Last 2m`}
        </Text>
      }
    >
      <View className="min-h-[64px] flex-row items-center gap-2.5 px-4 py-3">
        <View className="w-[116px] shrink-0 gap-0.5">
          <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={1}>
            CPU
          </Text>
          <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
            {cpuSubtitle || "--"}
          </Text>
        </View>
        <View className="min-w-0 flex-1 flex-row items-center justify-end gap-2.5">
          <MiniHistoryBars values={load?.cpuHistory ?? EMPTY_HISTORY} tone={cpuTone} />
          <Text
            className={cn(
              "w-[42px] shrink-0 text-right text-[15px] font-t3-semibold tabular-nums",
              toneTextClassName(cpuTone, cpuPercent === null),
            )}
            numberOfLines={1}
          >
            {cpuPercent === null ? "--" : `${cpuPercent}%`}
          </Text>
        </View>
      </View>

      <ListDivider inset="text" />

      <View className="min-h-[64px] flex-row items-center gap-2.5 px-4 py-3">
        <View className="w-[116px] shrink-0 gap-0.5">
          <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={1}>
            {gt`Memory`}
          </Text>
          <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
            {memorySubtitle ?? "--"}
          </Text>
        </View>
        <View className="min-w-0 flex-1 flex-row items-center justify-end gap-2.5">
          <MiniHistoryBars values={load?.memoryHistory ?? EMPTY_HISTORY} tone={memoryTone} />
          <Text
            className={cn(
              "w-[42px] shrink-0 text-right text-[15px] font-t3-semibold tabular-nums",
              toneTextClassName(memoryTone, memoryPercent === null),
            )}
            numberOfLines={1}
          >
            {memoryPercent === null ? "--" : `${memoryPercent}%`}
          </Text>
        </View>
      </View>

      {diskRows.length > 0 ? (
        diskRows.map((disk) => {
          const rowTone = toneForUsagePercent(disk.percent);
          return (
            <Fragment key={disk.key}>
              <ListDivider inset="text" />
              <View className="min-h-[60px] justify-center gap-2 px-4 py-3">
                <View className="flex-row items-baseline justify-between gap-3">
                  <Text
                    textRole="body"
                    className="min-w-0 flex-1 font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {disk.label}
                  </Text>
                  <View className="shrink-0 flex-row items-baseline gap-2">
                    <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
                      {gt`${{ free: formatDiskBytes(disk.freeBytes, diskBase) }} free`}
                      {" / "}
                      {formatDiskBytes(disk.totalBytes, diskBase)}
                    </Text>
                    <Text
                      className={cn(
                        "min-w-[38px] text-right text-[14px] font-t3-semibold tabular-nums",
                        toneTextClassName(rowTone, false),
                      )}
                    >
                      {`${disk.percent}%`}
                    </Text>
                  </View>
                </View>
                <View className="h-[4px] w-full overflow-hidden rounded-full bg-subtle-strong">
                  <View
                    className={cn("h-full rounded-full", toneBarClassName(rowTone))}
                    style={{ width: `${Math.max(4, Math.min(100, disk.percent))}%` }}
                  />
                </View>
              </View>
            </Fragment>
          );
        })
      ) : (
        <>
          <ListDivider inset="text" />
          <View className="min-h-[60px] justify-center gap-2 px-4 py-3">
            <View className="flex-row items-baseline justify-between gap-3">
              <Text
                textRole="body"
                className="min-w-0 flex-1 font-t3-medium text-foreground"
                numberOfLines={1}
              >
                {gt`Disk`}
              </Text>
              <View className="shrink-0 flex-row items-baseline gap-2">
                <Text className="text-xs tabular-nums text-foreground-muted">--</Text>
                <Text
                  className={cn(
                    "min-w-[38px] text-right text-[14px] font-t3-semibold tabular-nums",
                    toneTextClassName(null, true),
                  )}
                >
                  --
                </Text>
              </View>
            </View>
            <View className="h-[4px] w-full overflow-hidden rounded-full bg-subtle-strong" />
          </View>
        </>
      )}
    </SettingsSection>
  );
}
