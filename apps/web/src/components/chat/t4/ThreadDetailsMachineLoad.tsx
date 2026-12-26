import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type HostPressureLevel,
  type HostResourcesSnapshot,
  worstHostPressureLevel,
} from "@t3tools/contracts/resourceTelemetry";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, plural, part } from "gt-react";
import { use, useState, useSyncExternalStore, type ReactNode } from "react";

import { formatBytes } from "../../../lib/formatBytes";
import { cn } from "../../../lib/utils";
import { environmentHostPressureAtom, environmentPresentations } from "../../../state/presentation";
import { serverEnvironment } from "../../../state/server";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { HiddenThreadContext } from "../backgroundThread";
import { ThreadDetailsControl } from "../ThreadDetailsControl";
import {
  type ByteUnitBase,
  type HostStorageSummary,
  diskByteUnitBaseForOs,
  formatCompactStoragePair,
  formatDiskBytes,
  formatExpandedStoragePair,
  formatLoadAvg1m,
  formatLoadAvgTriple,
  percentOf,
  summarizeHostStorage,
} from "./ThreadDetailsMachineLoad.logic";
import { THREAD_DETAILS_PANEL_LABEL_CLASS } from "../threadDetailsPanelStyles";

type LoadTone = "error" | "warning" | null;
type LoadChartMode = "bars" | "line";
type DiskFillOrder = "row" | "col";

const CHART_MODE_STORAGE_KEY = "t4code:machine-load-chart-mode";
const DISK_FILL_ORDER_STORAGE_KEY = "t4code:machine-load-disk-fill-order";
const EXPANDED_ENVS_STORAGE_KEY = "t4code:machine-load-expanded-envs";
const HISTORY_SLOTS = 24;
const GRAPH_WIDTH = 120;
const GRAPH_HEIGHT = 12;
const GRAPH_SLOT_STEP = GRAPH_WIDTH / HISTORY_SLOTS;
const GRAPH_BAR_WIDTH = Math.max(2, GRAPH_SLOT_STEP - 1.8);
const DISK_MATRIX_ROWS = 2;
const DISK_MATRIX_SLOTS = HISTORY_SLOTS * DISK_MATRIX_ROWS;
const DISK_MATRIX_HEIGHT = GRAPH_BAR_WIDTH * DISK_MATRIX_ROWS + (GRAPH_SLOT_STEP - GRAPH_BAR_WIDTH);

const IDLE_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(),
).pipe(Atom.withLabel("thread-details:machine-load:idle"));

function subscribeDocumentVisibility(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function readDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const readServerDocumentVisible = () => true;

function readInitialChartMode(): LoadChartMode {
  if (typeof window === "undefined") return "bars";
  try {
    return window.localStorage.getItem(CHART_MODE_STORAGE_KEY) === "line" ? "line" : "bars";
  } catch {
    return "bars";
  }
}

function persistChartMode(mode: LoadChartMode): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CHART_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function readInitialDiskFillOrder(): DiskFillOrder {
  if (typeof window === "undefined") return "row";
  try {
    return window.localStorage.getItem(DISK_FILL_ORDER_STORAGE_KEY) === "col" ? "col" : "row";
  } catch {
    return "row";
  }
}

function persistDiskFillOrder(order: DiskFillOrder): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DISK_FILL_ORDER_STORAGE_KEY, order);
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

const expandedEnvListeners = new Set<() => void>();
let expandedEnvIdsCache: ReadonlySet<string> | null = null;

function readExpandedEnvIdsFromStorage(): ReadonlySet<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(EXPANDED_ENVS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

function getExpandedEnvIds(): ReadonlySet<string> {
  if (expandedEnvIdsCache === null) {
    expandedEnvIdsCache = readExpandedEnvIdsFromStorage();
  }
  return expandedEnvIdsCache;
}

function emitExpandedEnvIdsChange(): void {
  for (const listener of expandedEnvListeners) {
    listener();
  }
}

function subscribeExpandedEnvIds(listener: () => void): () => void {
  expandedEnvListeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      expandedEnvListeners.delete(listener);
    };
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== EXPANDED_ENVS_STORAGE_KEY) return;
    expandedEnvIdsCache = readExpandedEnvIdsFromStorage();
    emitExpandedEnvIdsChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    expandedEnvListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function toggleExpandedEnvId(environmentId: EnvironmentId): void {
  const next = new Set(getExpandedEnvIds());
  if (next.has(environmentId)) {
    next.delete(environmentId);
  } else {
    next.add(environmentId);
  }
  expandedEnvIdsCache = next;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(EXPANDED_ENVS_STORAGE_KEY, JSON.stringify([...next]));
    } catch {
      // Ignore storage quota / private mode failures.
    }
  }
  emitExpandedEnvIdsChange();
}

const readServerExpanded = () => false;

function toneForPercent(percent: number | null): LoadTone {
  if (percent === null) return null;
  if (percent >= 95) return "error";
  if (percent > 85) return "warning";
  return null;
}

function toneValueClass(tone: LoadTone): string {
  if (tone === "error") return "text-error-foreground font-semibold";
  if (tone === "warning") return "text-warning-foreground font-semibold";
  return "text-foreground/80";
}

function toneSubClass(tone: LoadTone): string {
  if (tone === "error") return "text-error-foreground/75 font-normal";
  if (tone === "warning") return "text-warning-foreground/75 font-normal";
  return "text-muted-foreground font-normal";
}

function toneChartColorClass(tone: LoadTone): {
  readonly base: string;
  readonly latest: string;
  readonly stroke: string;
} {
  if (tone === "error") {
    return {
      base: "fill-error/70",
      latest: "fill-error",
      stroke: "stroke-error",
    };
  }
  if (tone === "warning") {
    return {
      base: "fill-warning/75",
      latest: "fill-warning",
      stroke: "stroke-warning",
    };
  }
  return {
    base: "fill-foreground/65",
    latest: "fill-foreground",
    stroke: "stroke-foreground/75",
  };
}

function DiskTooltip({
  storage,
  diskPressure,
  pressureFreeBytes,
  diskBase,
  switchHint,
}: {
  readonly storage: HostStorageSummary;
  readonly diskPressure: HostPressureLevel | undefined;
  readonly pressureFreeBytes: number | null | undefined;
  readonly diskBase: ByteUnitBase;
  readonly switchHint?: string | null;
}) {
  const gt = useGT();
  const primaryFree = formatDiskBytes(storage.primary.freeBytes, diskBase);
  const primaryTotal = formatDiskBytes(storage.primary.totalBytes, diskBase);
  const totalUsed = formatDiskBytes(storage.usedAllBytes, diskBase);
  const totalCapacity = formatDiskBytes(storage.totalAllBytes, diskBase);
  const totalFree = formatDiskBytes(storage.freeAllBytes, diskBase);
  const diskCount = storage.disks.length;
  const hasWarning = diskPressure === "severe" || diskPressure === "elevated";
  const warningFreeBytes =
    storage.primarySource === "t3"
      ? pressureFreeBytes != null
        ? Math.min(storage.primary.freeBytes, pressureFreeBytes)
        : storage.primary.freeBytes
      : (pressureFreeBytes ?? null);
  const warningFree =
    warningFreeBytes === null ? null : formatDiskBytes(warningFreeBytes, diskBase);
  const singleDiskMatchesGauge =
    diskCount === 1 &&
    (storage.primarySource === "disks" ||
      (storage.disks[0]!.totalBytes === storage.primary.totalBytes &&
        storage.disks[0]!.freeBytes === storage.primary.freeBytes));
  const showDiskBreakdown = diskCount > 1 || (diskCount === 1 && !singleDiskMatchesGauge);

  let summaryHeadline: string;
  let summaryDetail: string;
  if (diskCount > 1) {
    summaryHeadline = gt`${{ free: totalFree }} free across ${plural(
      { count: diskCount },
      {
        one: part`${{ count: diskCount }} disk`,
        other: part`${{ count: diskCount }} disks`,
      },
    )}`;
    summaryDetail = gt`${{ used: totalUsed }} / ${{ total: totalCapacity }} used (${{ percent: storage.allUsedPercent }}%)`;
  } else if (singleDiskMatchesGauge) {
    summaryHeadline = gt`${{ free: totalFree }} free of ${{ total: totalCapacity }}`;
    summaryDetail = gt`${{ percent: storage.allUsedPercent }}% used · 1 disk · ${{ name: storage.disks[0]!.displayName }}`;
  } else {
    summaryHeadline = gt`${{ free: primaryFree }} free of ${{ total: primaryTotal }}`;
    summaryDetail = gt`${{ percent: storage.primary.usedPercent }}% used`;
  }

  return (
    <>
      {diskPressure === "severe" ? (
        <>
          <span className="text-error-foreground">
            {warningFree !== null
              ? gt`Almost out of disk space · ${{ free: warningFree }} free`
              : gt`Almost out of disk space`}
          </span>
          <span className="text-muted-foreground">
            {gt`Agents fail once the disk is full. Free space or remove unused worktrees.`}
          </span>
        </>
      ) : diskPressure === "elevated" ? (
        <span className="text-warning-foreground">
          {warningFree !== null
            ? gt`Running low on disk space · ${{ free: warningFree }} free`
            : gt`Running low on disk space`}
        </span>
      ) : null}
      <div
        className={
          hasWarning
            ? "mt-1.5 flex flex-col gap-0.5 border-t border-border/60 pt-1.5"
            : "flex flex-col gap-0.5"
        }
      >
        <span className="text-foreground">{summaryHeadline}</span>
        <span className="text-muted-foreground">{summaryDetail}</span>
      </div>
      {showDiskBreakdown ? (
        <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto_auto] items-baseline gap-x-3 gap-y-0.5 border-t border-border/60 pt-1.5 tabular-nums">
          {storage.disks.map((disk) => (
            <div key={disk.mount} className="col-span-3 grid grid-cols-subgrid items-baseline">
              <span className="flex min-w-0 items-baseline gap-1.5">
                <span className="truncate text-foreground">{disk.displayName}</span>
                {disk.isT3Storage ? (
                  <span className="shrink-0 text-3xs text-muted-foreground">T4</span>
                ) : null}
              </span>
              <span className="whitespace-nowrap text-end text-foreground/80">
                {`${formatDiskBytes(disk.usedBytes, diskBase)} / ${formatDiskBytes(disk.totalBytes, diskBase)}`}
              </span>
              <span className="whitespace-nowrap text-end text-muted-foreground">
                {`${disk.usedPercent}%`}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {switchHint ? <span className="mt-1 text-muted-foreground">{switchHint}</span> : null}
    </>
  );
}

/** Bare inline SVG history (no box background, no shaded fill); clicking toggles bars <-> line. */
function LoadHistoryGraph({
  points,
  fallbackPercent,
  mode,
  tone,
  ariaLabel,
  onToggleMode,
}: {
  readonly points: ReadonlyArray<number>;
  readonly fallbackPercent: number | null;
  readonly mode: LoadChartMode;
  readonly tone: LoadTone;
  readonly ariaLabel: string;
  readonly onToggleMode: () => void;
}) {
  const colors = toneChartColorClass(tone);
  const usablePoints =
    points.length >= 2
      ? points.slice(-HISTORY_SLOTS)
      : fallbackPercent !== null
        ? [fallbackPercent]
        : [];

  if (usablePoints.length < 2) {
    return (
      <span className="relative h-[3px] w-full rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20">
        {fallbackPercent !== null && fallbackPercent > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/75",
            )}
            style={{ width: `max(${fallbackPercent}%, 6px)` }}
          />
        ) : null}
      </span>
    );
  }

  const width = GRAPH_WIDTH;
  const height = GRAPH_HEIGHT;
  const baseline = height - 0.5;
  const slotStep = GRAPH_SLOT_STEP;
  const barWidth = GRAPH_BAR_WIDTH;
  const startSlot = HISTORY_SLOTS - usablePoints.length;

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onToggleMode();
      }}
      aria-label={ariaLabel}
      className="flex h-5 w-full cursor-pointer items-center bg-transparent p-0 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="block h-3 w-full -translate-y-px overflow-visible"
        aria-hidden
      >
        <line
          x1={0}
          y1={baseline}
          x2={width}
          y2={baseline}
          className="stroke-muted-foreground/20"
          strokeWidth={0.75}
        />
        {mode === "bars" ? (
          usablePoints.map((raw, index) => {
            const pct = Math.min(100, Math.max(0, raw));
            const barHeight = Math.max(1.6, (pct / 100) * (height - 1.5));
            const x = (startSlot + index) * slotStep;
            const y = baseline - barHeight;
            const isLatest = index === usablePoints.length - 1;
            return (
              <rect
                key={`bar-${x}`}
                x={x}
                y={y}
                width={barWidth}
                height={barHeight}
                rx={0.9}
                className={isLatest ? colors.latest : colors.base}
              />
            );
          })
        ) : (
          <>
            <path
              d={usablePoints
                .map((raw, index) => {
                  const pct = Math.min(100, Math.max(0, raw));
                  const x =
                    usablePoints.length === 1
                      ? width - 2
                      : ((startSlot + index) / (HISTORY_SLOTS - 1)) * (width - 3) + 1;
                  const y = baseline - Math.max(1, (pct / 100) * (height - 2.5));
                  return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
                })
                .join(" ")}
              fill="none"
              className={colors.stroke}
              strokeWidth={1.75}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {(() => {
              const last = Math.min(100, Math.max(0, usablePoints[usablePoints.length - 1]!));
              const x = width - 2;
              const y = baseline - Math.max(1, (last / 100) * (height - 2.5));
              return <circle cx={x} cy={y} r={1.5} className={colors.latest} />;
            })()}
          </>
        )}
      </svg>
    </button>
  );
}

function DiskCapacityGauge({
  usedPercent,
  mode,
  fillOrder,
  tone,
  ariaLabel,
  onToggleFillOrder,
}: {
  readonly usedPercent: number;
  readonly mode: LoadChartMode;
  readonly fillOrder: DiskFillOrder;
  readonly tone: LoadTone;
  readonly ariaLabel: string;
  readonly onToggleFillOrder: () => void;
}) {
  if (mode === "line") {
    return (
      <span className="relative h-[3.5px] w-full rounded-full bg-muted-foreground/24 dark:bg-muted-foreground/20">
        {usedPercent > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/75",
            )}
            style={{ width: `max(${usedPercent}%, 6px)` }}
          />
        ) : null}
      </span>
    );
  }

  const filledSlots =
    usedPercent <= 0
      ? 0
      : usedPercent >= 100
        ? DISK_MATRIX_SLOTS
        : Math.max(
            1,
            Math.min(DISK_MATRIX_SLOTS - 1, Math.round((usedPercent / 100) * DISK_MATRIX_SLOTS)),
          );
  const colors = toneChartColorClass(tone);

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onToggleFillOrder();
      }}
      aria-label={ariaLabel}
      className="flex h-5 w-full cursor-pointer items-center bg-transparent p-0 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <svg
        viewBox={`0 0 ${GRAPH_WIDTH} ${DISK_MATRIX_HEIGHT}`}
        className="block h-auto w-full overflow-visible"
        aria-hidden
      >
        {Array.from({ length: DISK_MATRIX_SLOTS }, (_, cell) => {
          const row = Math.floor(cell / HISTORY_SLOTS);
          const col = cell % HISTORY_SLOTS;
          const idx = fillOrder === "col" ? col * DISK_MATRIX_ROWS + row : cell;
          const isFilled = idx < filledSlots;
          const isBoundary = isFilled && idx === filledSlots - 1;
          return (
            <rect
              key={`disk-${row}-${col}`}
              x={col * GRAPH_SLOT_STEP}
              y={row * GRAPH_SLOT_STEP}
              width={GRAPH_BAR_WIDTH}
              height={GRAPH_BAR_WIDTH}
              rx={0.9}
              className={
                isBoundary
                  ? colors.latest
                  : isFilled
                    ? colors.base
                    : "fill-muted-foreground/22 dark:fill-muted-foreground/20"
              }
            />
          );
        })}
      </svg>
    </button>
  );
}

function LoadDetailRow({
  label,
  middle,
  value,
  ariaValue,
  tooltip,
}: {
  readonly label: string;
  readonly middle: ReactNode;
  readonly value: ReactNode;
  readonly ariaValue: string;
  readonly tooltip: ReactNode;
}) {
  const gt = useGT();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <div
            tabIndex={0}
            aria-label={gt`${{ label }}: ${{ value: ariaValue }}`}
            className="col-span-3 grid h-7 cursor-default grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]"
          />
        }
      >
        <span className="max-w-20 truncate text-muted-foreground">{label}</span>
        {middle}
        <span className="text-end font-medium tabular-nums">{value}</span>
      </TooltipTrigger>
      <TooltipPopup side="left" sideOffset={16}>
        <div className="flex flex-col gap-0.5">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}

/**
 * Collapsible single-row machine load section (`Load` + right-aligned compact numbers).
 * Clicking toggles the expanded 3-row history view without shifting the header row position.
 */
export function ThreadDetailsMachineLoad({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const hiddenThread = use(HiddenThreadContext);
  const documentVisible = useSyncExternalStore(
    subscribeDocumentVisibility,
    readDocumentVisible,
    readServerDocumentVisible,
  );
  const expanded = useSyncExternalStore(
    subscribeExpandedEnvIds,
    () => getExpandedEnvIds().has(environmentId),
    readServerExpanded,
  );
  const [chartMode, setChartMode] = useState<LoadChartMode>(readInitialChartMode);
  const [diskFillOrder, setDiskFillOrder] = useState<DiskFillOrder>(readInitialDiskFillOrder);

  const toggleChartMode = () => {
    setChartMode((current) => {
      const next: LoadChartMode = current === "bars" ? "line" : "bars";
      persistChartMode(next);
      return next;
    });
  };

  const toggleDiskFillOrder = () => {
    setDiskFillOrder((current) => {
      const next: DiskFillOrder = current === "row" ? "col" : "row";
      persistDiskFillOrder(next);
      return next;
    });
  };

  const pollingActive = !hiddenThread && documentVisible;
  const result = useAtomValue(
    pollingActive
      ? serverEnvironment.liveHostResources({ environmentId, input: {} })
      : IDLE_HOST_RESOURCES_ATOM,
  );
  const pressure = useAtomValue(environmentHostPressureAtom, (pressures) =>
    pressures.get(environmentId),
  );
  const hostOs = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.platform.os ?? null,
  );
  const diskBase = diskByteUnitBaseForOs(hostOs);
  const connected = useAtomValue(
    environmentPresentations.presentationsAtom,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  // A reconnecting query keeps its last sample, also briefly after it reconnects. Live gauges
  // stay hidden until a sample newer than the one held when the connection dropped arrives.
  // While still connected, keep showing the last good reading if a single 2s sample times out.
  const sample = Option.getOrNull(AsyncResult.value(result));
  const [staleSample, setStaleSample] = useState<typeof sample>(null);
  if (!connected && sample !== null && sample !== staleSample) setStaleSample(sample);
  if (!connected || sample === null || sample === staleSample) return null;

  const snapshot = sample;
  const cpuPercent = snapshot.cpuUtilization === null ? null : percentOf(snapshot.cpuUtilization);
  const usedMemory = Math.max(0, snapshot.totalMemoryBytes - snapshot.availableMemoryBytes);
  const memoryPercent =
    snapshot.totalMemoryBytes > 0 ? percentOf(usedMemory / snapshot.totalMemoryBytes) : null;
  const storage = summarizeHostStorage(snapshot);

  const cpuPressure =
    pressure === undefined
      ? "none"
      : worstHostPressureLevel({ ...pressure, memory: "none", disk: "none" });
  const cpuTone = toneForPercent(cpuPercent);
  const memoryTone = toneForPercent(memoryPercent);
  const diskTone = toneForPercent(storage?.primary.usedPercent ?? null);

  const compactMem =
    snapshot.totalMemoryBytes > 0
      ? formatCompactStoragePair(usedMemory, snapshot.totalMemoryBytes)
      : null;
  const compactDisk =
    storage !== null
      ? formatCompactStoragePair(storage.primary.usedBytes, storage.primary.totalBytes, diskBase)
      : null;

  const expandedMem =
    snapshot.totalMemoryBytes > 0
      ? formatExpandedStoragePair(usedMemory, snapshot.totalMemoryBytes)
      : null;
  const expandedDisk =
    storage !== null
      ? formatExpandedStoragePair(storage.primary.usedBytes, storage.primary.totalBytes, diskBase)
      : null;

  const load1m = formatLoadAvg1m(snapshot.loadAverage);
  const loadTriple = formatLoadAvgTriple(snapshot.loadAverage);
  const cpuHistory = snapshot.cpuHistory ?? [];
  const memoryHistory = snapshot.memoryHistory ?? [];

  const switchChartAriaLabel =
    chartMode === "bars"
      ? gt`Switch history graph to line chart`
      : gt`Switch history graph to bar chart`;
  const switchChartTooltip =
    chartMode === "bars"
      ? gt`Click graph to switch to line chart`
      : gt`Click graph to switch to bar chart`;
  const switchDiskFillAriaLabel =
    diskFillOrder === "row"
      ? gt`Switch disk blocks to column fill`
      : gt`Switch disk blocks to row fill`;
  const switchDiskFillTooltip =
    diskFillOrder === "row" ? gt`Click blocks to fill by column` : gt`Click blocks to fill by row`;

  return (
    <section
      aria-label={gt`Machine load`}
      className={cn("px-2 pt-2", expanded ? "pb-2.5" : "pb-2")}
    >
      <div className="flex flex-col">
        <ThreadDetailsControl
          variant="ghost"
          size="sm"
          part="row"
          aria-expanded={expanded}
          onClick={() => toggleExpandedEnvId(environmentId)}
        >
          <span className={cn("shrink-0 text-xs", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            {gt({ context: "thread details machine load header" })`Load`}
          </span>
          <span className="flex-1" />
          {expanded ? (
            <span className="text-2xs font-normal tabular-nums text-muted-foreground/65">
              {gt`Last 2m`}
            </span>
          ) : (
            <span className="inline-flex items-baseline text-xs font-medium tabular-nums">
              <span className={toneValueClass(cpuTone)}>
                {cpuPercent === null ? "--" : `${cpuPercent}%`}
              </span>
              {compactMem !== null ? (
                <>
                  <span aria-hidden className="mx-1.5 font-normal text-muted-foreground/45">
                    ·
                  </span>
                  <span className={toneValueClass(memoryTone)}>
                    {compactMem.used}
                    <span className={toneSubClass(memoryTone)}>{compactMem.total}</span>
                  </span>
                </>
              ) : null}
              {compactDisk !== null ? (
                <>
                  <span aria-hidden className="mx-1.5 font-normal text-muted-foreground/45">
                    ·
                  </span>
                  <span className={toneValueClass(diskTone)}>
                    {compactDisk.used}
                    <span className={toneSubClass(diskTone)}>{compactDisk.total}</span>
                  </span>
                </>
              ) : null}
            </span>
          )}
        </ThreadDetailsControl>

        {expanded ? (
          <div className="grid grid-cols-[auto_minmax(56px,1fr)_auto] gap-x-3 pt-0.5 text-xs">
            <LoadDetailRow
              label={gt({ context: "machine load row label" })`CPU`}
              middle={
                <LoadHistoryGraph
                  points={cpuHistory}
                  fallbackPercent={cpuPercent}
                  mode={chartMode}
                  tone={cpuTone}
                  ariaLabel={switchChartAriaLabel}
                  onToggleMode={toggleChartMode}
                />
              }
              value={
                cpuPercent === null ? (
                  <span className="text-muted-foreground">{gt`Unavailable`}</span>
                ) : load1m !== null ? (
                  <span className={toneValueClass(cpuTone)}>
                    {`${cpuPercent}%`}{" "}
                    <span className={toneSubClass(cpuTone)}>{`/ ${load1m}`}</span>
                  </span>
                ) : (
                  <span className={toneValueClass(cpuTone)}>{`${cpuPercent}%`}</span>
                )
              }
              ariaValue={
                cpuPercent === null
                  ? gt`Unavailable`
                  : load1m !== null
                    ? `${cpuPercent}% / ${load1m}`
                    : `${cpuPercent}%`
              }
              tooltip={
                <>
                  <span className="text-foreground">
                    {cpuPressure === "none"
                      ? gt`${plural(
                          { count: snapshot.cpuCount },
                          {
                            one: part`${{ count: snapshot.cpuCount }} CPU`,
                            other: part`${{ count: snapshot.cpuCount }} CPUs`,
                          },
                        )}`
                      : gt`Work waits for a free CPU or for the disk, so agents run slowly.`}
                  </span>
                  {loadTriple !== null ? (
                    <span className="text-muted-foreground tabular-nums">
                      {gt`Load average: ${{ load: loadTriple }}`}
                    </span>
                  ) : null}
                  {cpuHistory.length >= 2 ? (
                    <span className="text-muted-foreground">{switchChartTooltip}</span>
                  ) : null}
                </>
              }
            />

            <LoadDetailRow
              label={gt({ context: "machine load row label" })`Memory`}
              middle={
                <LoadHistoryGraph
                  points={memoryHistory}
                  fallbackPercent={memoryPercent}
                  mode={chartMode}
                  tone={memoryTone}
                  ariaLabel={switchChartAriaLabel}
                  onToggleMode={toggleChartMode}
                />
              }
              value={
                expandedMem !== null ? (
                  <span className={toneValueClass(memoryTone)}>
                    {expandedMem.used}{" "}
                    <span className={toneSubClass(memoryTone)}>{expandedMem.total}</span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">{gt`Unavailable`}</span>
                )
              }
              ariaValue={`${formatBytes(usedMemory)} / ${formatBytes(snapshot.totalMemoryBytes)}`}
              tooltip={
                <>
                  <span className="text-foreground">
                    {pressure?.memory === undefined || pressure.memory === "none"
                      ? gt`${{ available: formatBytes(snapshot.availableMemoryBytes) }} available`
                      : gt`Agents keep waiting while the system frees up memory.`}
                  </span>
                  {memoryHistory.length >= 2 ? (
                    <span className="text-muted-foreground">{switchChartTooltip}</span>
                  ) : null}
                </>
              }
            />

            {storage !== null && expandedDisk !== null ? (
              <LoadDetailRow
                label={gt({ context: "machine load row label" })`Disk`}
                middle={
                  <DiskCapacityGauge
                    usedPercent={storage.primary.usedPercent}
                    mode={chartMode}
                    fillOrder={diskFillOrder}
                    tone={diskTone}
                    ariaLabel={switchDiskFillAriaLabel}
                    onToggleFillOrder={toggleDiskFillOrder}
                  />
                }
                value={
                  <span className={toneValueClass(diskTone)}>
                    {expandedDisk.used}{" "}
                    <span className={toneSubClass(diskTone)}>{expandedDisk.total}</span>
                  </span>
                }
                ariaValue={gt`${{ used: formatDiskBytes(storage.primary.usedBytes, diskBase) }} of ${{ total: formatDiskBytes(storage.primary.totalBytes, diskBase) }} used, ${{ free: formatDiskBytes(storage.primary.freeBytes, diskBase) }} free`}
                tooltip={
                  <DiskTooltip
                    storage={storage}
                    diskPressure={pressure?.disk}
                    pressureFreeBytes={pressure?.diskFreeBytes}
                    diskBase={diskBase}
                    switchHint={chartMode === "bars" ? switchDiskFillTooltip : null}
                  />
                }
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
