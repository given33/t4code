import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Fragment } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListDivider } from "../../components/ui/ListDivider";
import { cn } from "../../lib/cn";
import { formatBytes } from "../../lib/formatBytes";
import { SettingsSection } from "../settings/components/SettingsSection";
import { type MobileHostLoadTone, useMobileHostResources } from "./useMobileHostResources";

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
const SPARK_HEIGHT = 24;

function formatStorageBytes(bytes: number): string {
  if (bytes >= 1024 ** 4) {
    return `${(bytes / 1024 ** 4).toFixed(1)} TB`;
  }
  return formatBytes(bytes);
}

function toneTextClassName(tone: MobileHostLoadTone, isEmpty: boolean): string {
  if (tone === "error") return "text-danger-foreground";
  if (tone === "warning") return "text-warning-foreground";
  if (isEmpty) return "text-foreground-muted";
  return "text-foreground";
}

function toneBarClassName(tone: MobileHostLoadTone): string {
  if (tone === "error") return "bg-danger-foreground";
  if (tone === "warning") return "bg-warning-foreground";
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
    <View className="h-[24px] flex-row items-end gap-[1.5px]" accessible={false}>
      {HISTORY_SLOT_IDS.map((slotId, index) => {
        const valueIndex = index - padCount;
        const sample = valueIndex >= 0 ? visible[valueIndex] : undefined;
        if (sample === undefined || !Number.isFinite(sample)) {
          return <View key={slotId} className="h-[2px] w-[2px] rounded-full bg-subtle-strong" />;
        }
        const clamped = Math.max(0, Math.min(100, sample));
        const height = Math.max(2.5, (clamped / 100) * SPARK_HEIGHT);
        return (
          <View
            key={slotId}
            className={cn("w-[2px] rounded-full", activeBarClass)}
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

  if (!props.connected || load === null) {
    return null;
  }

  const cpuSubtitleParts: Array<string> = [];
  if (load.cpuCount > 0) {
    cpuSubtitleParts.push(gt`${{ count: load.cpuCount }} cores`);
  }
  if (load.load1m !== null) {
    cpuSubtitleParts.push(gt`load ${{ value: load.load1m }}`);
  }
  const cpuSubtitle = cpuSubtitleParts.join(" · ");

  const memorySubtitle =
    load.memoryUsedBytes !== null && load.memoryTotalBytes !== null
      ? `${formatStorageBytes(load.memoryUsedBytes)} / ${formatStorageBytes(load.memoryTotalBytes)}`
      : null;

  const diskRows: ReadonlyArray<{
    readonly key: string;
    readonly label: string;
    readonly freeBytes: number;
    readonly totalBytes: number;
    readonly percent: number;
  }> =
    load.disks.length > 0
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
      <View className="flex-row items-center justify-between gap-3 px-4 py-3.5">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text textRole="body" className="font-t3-medium text-foreground">
            CPU
          </Text>
          {cpuSubtitle ? (
            <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
              {cpuSubtitle}
            </Text>
          ) : null}
        </View>
        <View className="shrink-0 flex-row items-center gap-3">
          <MiniHistoryBars values={load.cpuHistory} tone={load.cpuTone} />
          <Text
            className={cn(
              "min-w-[40px] text-right text-[15px] font-t3-semibold tabular-nums",
              toneTextClassName(load.cpuTone, load.cpuPercent === null),
            )}
          >
            {load.cpuPercent === null ? "--" : `${load.cpuPercent}%`}
          </Text>
        </View>
      </View>

      <ListDivider inset="text" />

      <View className="flex-row items-center justify-between gap-3 px-4 py-3.5">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text textRole="body" className="font-t3-medium text-foreground">
            {gt`Memory`}
          </Text>
          {memorySubtitle ? (
            <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
              {memorySubtitle}
            </Text>
          ) : null}
        </View>
        <View className="shrink-0 flex-row items-center gap-3">
          <MiniHistoryBars values={load.memoryHistory} tone={load.memoryTone} />
          <Text
            className={cn(
              "min-w-[40px] text-right text-[15px] font-t3-semibold tabular-nums",
              toneTextClassName(load.memoryTone, load.memoryPercent === null),
            )}
          >
            {load.memoryPercent === null ? "--" : `${load.memoryPercent}%`}
          </Text>
        </View>
      </View>

      {diskRows.map((disk) => (
        <Fragment key={disk.key}>
          <ListDivider inset="text" />
          <View className="gap-2 px-4 py-3.5">
            <View className="flex-row items-baseline justify-between gap-3">
              <Text
                textRole="body"
                className="min-w-0 flex-1 font-t3-medium text-foreground"
                numberOfLines={1}
              >
                {disk.label}
              </Text>
              <View className="shrink-0 flex-row items-baseline gap-2">
                <Text className="text-xs tabular-nums text-foreground-muted">
                  {gt`${{ free: formatStorageBytes(disk.freeBytes) }} free`}
                  {" / "}
                  {formatStorageBytes(disk.totalBytes)}
                </Text>
                <Text
                  className={cn(
                    "min-w-[38px] text-right text-[14px] font-t3-semibold tabular-nums",
                    toneTextClassName(load.diskTone, false),
                  )}
                >
                  {`${disk.percent}%`}
                </Text>
              </View>
            </View>
            <View className="h-[4px] w-full overflow-hidden rounded-full bg-subtle-strong">
              <View
                className={cn("h-full rounded-full", toneBarClassName(load.diskTone))}
                style={{ width: `${Math.max(4, Math.min(100, disk.percent))}%` }}
              />
            </View>
          </View>
        </Fragment>
      ))}
    </SettingsSection>
  );
}
