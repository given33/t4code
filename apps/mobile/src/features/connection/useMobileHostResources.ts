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
import { useEffect, useState, useSyncExternalStore } from "react";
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

// Preserves the last live snapshot across focused screen transitions (e.g. list -> detail,
// rapid thread/device switching) while liveHostResources (idleTtlMs: 0) briefly resubscribes;
// expires after 2 minutes so stale 2m bar charts never flash, and clears on disconnect/background.
const WARM_CACHE_TTL_MS = 2 * 60_000;

interface WarmHostResourcesEntry {
  readonly snapshot: HostResourcesSnapshot;
  readonly storedAtMs: number;
}

const warmHostResourcesByEnv = new Map<EnvironmentId, WarmHostResourcesEntry>();

function readWarmHostResources(environmentId: EnvironmentId): HostResourcesSnapshot | null {
  const entry = warmHostResourcesByEnv.get(environmentId);
  if (!entry) return null;
  if (Date.now() - entry.storedAtMs > WARM_CACHE_TTL_MS) {
    warmHostResourcesByEnv.delete(environmentId);
    return null;
  }
  return entry.snapshot;
}

function writeWarmHostResources(
  environmentId: EnvironmentId,
  snapshot: HostResourcesSnapshot,
): void {
  const now = Date.now();
  warmHostResourcesByEnv.set(environmentId, { snapshot, storedAtMs: now });
  for (const [id, entry] of warmHostResourcesByEnv) {
    if (now - entry.storedAtMs > WARM_CACHE_TTL_MS) {
      warmHostResourcesByEnv.delete(id);
    }
  }
}

function subscribeAppForeground(listener: () => void): () => void {
  const subscription = AppState.addEventListener("change", (nextState) => {
    if (nextState === "background") {
      warmHostResourcesByEnv.clear();
    }
    listener();
  });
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

export function resolveMemoryLoadTone(
  memoryPercent: number | null,
  fallbackPressure?: HostPressureLevel,
): MobileHostLoadTone {
  if (memoryPercent !== null) {
    if (memoryPercent >= 95) return "error";
    if (memoryPercent > 80) return "warning";
    return null;
  }
  return toneOf(fallbackPressure);
}

function worstMobileTone(...tones: ReadonlyArray<MobileHostLoadTone>): MobileHostLoadTone {
  if (tones.includes("error")) return "error";
  if (tones.includes("warning")) return "warning";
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

  const liveSample =
    connected && rawSample !== null && rawSample !== staleSample ? rawSample : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs the cross-screen warm snapshot cache with live RPC samples so list <-> detail navigation does not flash empty
  useEffect(() => {
    if (!connected) {
      warmHostResourcesByEnv.delete(environmentId);
      return;
    }
    if (liveSample !== null) {
      writeWarmHostResources(environmentId, liveSample);
    }
  }, [connected, environmentId, liveSample]);

  const sample =
    liveSample ?? (connected && isForeground ? readWarmHostResources(environmentId) : null);
  if (!connected || sample === null) {
    return null;
  }

  const cpuPercent = sample.cpuUtilization === null ? null : clampPercent(sample.cpuUtilization);
  const memoryTotalBytes = sample.totalMemoryBytes > 0 ? sample.totalMemoryBytes : null;
  const memoryUsedBytes =
    memoryTotalBytes === null ? null : Math.max(0, memoryTotalBytes - sample.availableMemoryBytes);
  const memoryPercent =
    memoryTotalBytes !== null && memoryUsedBytes !== null
      ? clampPercent(memoryUsedBytes / memoryTotalBytes)
      : null;

  const disks = sample.disks ?? [];
  const primaryDisk = disks.find((disk) => disk.isT3Storage) ?? disks[0] ?? null;
  const fallbackDiskTotal = sample.diskTotalBytes ?? null;
  const diskTotalBytes =
    primaryDisk?.totalBytes ??
    (fallbackDiskTotal !== null && fallbackDiskTotal > 0 ? fallbackDiskTotal : null);
  const diskFreeBytes = primaryDisk?.freeBytes ?? sample.diskFreeBytes ?? null;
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
  const memoryTone = resolveMemoryLoadTone(memoryPercent, pressure?.memory);
  const diskTone = toneOf(pressure?.disk);
  const overallTone = worstMobileTone(cpuTone, memoryTone, diskTone);

  const load1m =
    sample.loadAverage !== undefined && Number.isFinite(sample.loadAverage[0])
      ? sample.loadAverage[0].toFixed(2)
      : null;

  return {
    snapshot: sample,
    cpuCount: sample.cpuCount,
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
    cpuHistory: sample.cpuHistory ?? [],
    memoryHistory: sample.memoryHistory ?? [],
  };
}
