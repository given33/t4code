import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import {
  type EnvironmentId,
  type HostDiskSnapshot,
  type HostPressureLevel,
  type HostResourcesSnapshot,
  worstHostPressureLevel,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { serverEnvironment } from "../../state/server";

export type MobileHostLoadTone = "error" | "warning" | null;

export interface MobileHostLoadView {
  readonly snapshot: HostResourcesSnapshot;
  readonly cpuCount: number;
  readonly cpuPercent: number | null;
  readonly memoryPercent: number | null;
  readonly memoryUsedBytes: number | null;
  readonly memoryTotalBytes: number | null;
  readonly diskPercent: number | null;
  readonly diskUsedBytes: number | null;
  readonly diskFreeBytes: number | null;
  readonly diskTotalBytes: number | null;
  readonly disks: ReadonlyArray<HostDiskSnapshot>;
  readonly cpuTone: MobileHostLoadTone;
  readonly memoryTone: MobileHostLoadTone;
  readonly diskTone: MobileHostLoadTone;
  readonly overallTone: MobileHostLoadTone;
  readonly load1m: string | null;
  readonly cpuHistory: ReadonlyArray<number>;
  readonly memoryHistory: ReadonlyArray<number>;
}

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("mobile:host-resources:idle"));

function subscribeAppForeground(listener: () => void): () => void {
  const subscription = AppState.addEventListener("change", listener);
  return () => {
    subscription.remove();
  };
}

function readAppForeground(): boolean {
  return AppState.currentState !== "background";
}

function toneOf(level: HostPressureLevel | undefined): MobileHostLoadTone {
  if (level === "severe") return "error";
  if (level === "elevated") return "warning";
  return null;
}

function clampPercent(fraction: number): number {
  return Math.max(0, Math.min(100, Math.round(fraction * 100)));
}

/**
 * Subscribes to 5s live host resources only while the device is connected, the owning screen is
 * focused, and the app is in the foreground—zero background polling or battery drain.
 */
export function useMobileHostResources(
  environmentId: EnvironmentId,
  connected: boolean,
): MobileHostLoadView | null {
  const isFocused = useIsFocused();
  const isForeground = useSyncExternalStore(subscribeAppForeground, readAppForeground);
  const pollingActive = connected && isFocused && isForeground;

  const result = useAtomValue(
    pollingActive
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const pressure = serverConfig?.hostPressure;

  const rawSample = Option.getOrNull(AsyncResult.value(result));
  const [staleSample, setStaleSample] = useState<HostResourcesSnapshot | null>(null);
  if (!connected && rawSample !== null && rawSample !== staleSample) {
    setStaleSample(rawSample);
  }
  if (!connected || rawSample === null || rawSample === staleSample) {
    return null;
  }

  const cpuPercent =
    rawSample.cpuUtilization === null ? null : clampPercent(rawSample.cpuUtilization);
  const memoryTotalBytes = rawSample.totalMemoryBytes > 0 ? rawSample.totalMemoryBytes : null;
  const memoryUsedBytes =
    memoryTotalBytes === null
      ? null
      : Math.max(0, memoryTotalBytes - rawSample.availableMemoryBytes);
  const memoryPercent =
    memoryTotalBytes !== null && memoryUsedBytes !== null
      ? clampPercent(memoryUsedBytes / memoryTotalBytes)
      : null;

  const disks = rawSample.disks ?? [];
  const primaryDisk = disks.find((disk) => disk.isT3Storage) ?? disks[0] ?? null;
  const fallbackDiskTotal = rawSample.diskTotalBytes ?? null;
  const diskTotalBytes =
    primaryDisk?.totalBytes ??
    (fallbackDiskTotal !== null && fallbackDiskTotal > 0 ? fallbackDiskTotal : null);
  const diskFreeBytes = primaryDisk?.freeBytes ?? rawSample.diskFreeBytes ?? null;
  const diskUsedBytes =
    diskTotalBytes !== null && diskFreeBytes !== null
      ? Math.max(0, diskTotalBytes - diskFreeBytes)
      : null;
  const diskPercent =
    diskTotalBytes !== null && diskUsedBytes !== null && diskTotalBytes > 0
      ? clampPercent(diskUsedBytes / diskTotalBytes)
      : null;

  const cpuTone =
    pressure === undefined
      ? null
      : toneOf(worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" }));
  const memoryTone = toneOf(pressure?.memory);
  const diskTone = toneOf(pressure?.disk);
  const overallTone = pressure === undefined ? null : toneOf(worstHostPressureLevel(pressure));

  const load1m =
    rawSample.loadAverage !== undefined && Number.isFinite(rawSample.loadAverage[0])
      ? rawSample.loadAverage[0].toFixed(2)
      : null;

  return {
    snapshot: rawSample,
    cpuCount: rawSample.cpuCount,
    cpuPercent,
    memoryPercent,
    memoryUsedBytes,
    memoryTotalBytes,
    diskPercent,
    diskUsedBytes,
    diskFreeBytes,
    diskTotalBytes,
    disks,
    cpuTone,
    memoryTone,
    diskTone,
    overallTone,
    load1m,
    cpuHistory: rawSample.cpuHistory ?? [],
    memoryHistory: rawSample.memoryHistory ?? [],
  };
}
