import type { HostDiskSnapshot, HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";

export const percentOf = (fraction: number) => Math.round(Math.max(0, Math.min(1, fraction)) * 100);

const percentUsed = (used: number, total: number) => (total > 0 ? percentOf(used / total) : 0);

const WINDOWS_DRIVE_ROOT = /^([A-Za-z]):\\?$/;

function formatHostDiskName(disk: Pick<HostDiskSnapshot, "mount" | "label">): string {
  const driveMatch = WINDOWS_DRIVE_ROOT.exec(disk.mount);
  if (driveMatch) {
    const drive = `${driveMatch[1]!.toUpperCase()}:`;
    return disk.label ? `${disk.label} (${drive})` : drive;
  }
  return disk.label ?? disk.mount;
}

interface HostDiskEntry {
  readonly mount: string;
  readonly displayName: string;
  readonly freeBytes: number;
  readonly usedBytes: number;
  readonly totalBytes: number;
  readonly usedPercent: number;
  readonly isT3Storage: boolean;
}

export interface HostStorageSummary {
  /** Volume shown by the card's Disk gauge: T3's active volume, or local host totals if that path was unreadable. */
  readonly primary: {
    readonly freeBytes: number;
    readonly usedBytes: number;
    readonly totalBytes: number;
    readonly usedPercent: number;
  };
  readonly primarySource: "t3" | "disks";
  /** All mounted local disks reported by the server, sorted with T3 storage first. */
  readonly disks: ReadonlyArray<HostDiskEntry>;
  readonly totalAllBytes: number;
  readonly freeAllBytes: number;
  readonly usedAllBytes: number;
  readonly allUsedPercent: number;
}

export function summarizeHostStorage(
  snapshot: Pick<HostResourcesSnapshot, "diskFreeBytes" | "diskTotalBytes" | "disks">,
): HostStorageSummary | null {
  const disks: Array<HostDiskEntry> = [];
  let totalAllBytes = 0;
  let freeAllBytes = 0;
  for (const entry of snapshot.disks ?? []) {
    if (entry.totalBytes <= 0) continue;
    const freeBytes = Math.min(entry.totalBytes, Math.max(0, entry.freeBytes));
    const usedBytes = entry.totalBytes - freeBytes;
    totalAllBytes += entry.totalBytes;
    freeAllBytes += freeBytes;
    disks.push({
      mount: entry.mount,
      displayName: formatHostDiskName(entry),
      freeBytes,
      usedBytes,
      totalBytes: entry.totalBytes,
      usedPercent: percentUsed(usedBytes, entry.totalBytes),
      isT3Storage: entry.isT3Storage === true,
    });
  }
  const usedAllBytes = Math.max(0, totalAllBytes - freeAllBytes);
  const allUsedPercent = percentUsed(usedAllBytes, totalAllBytes);

  const diskFree = snapshot.diskFreeBytes ?? null;
  const diskTotal = snapshot.diskTotalBytes ?? null;
  if (diskFree !== null && diskTotal !== null && diskTotal > 0) {
    const primaryFree = Math.min(diskTotal, Math.max(0, diskFree));
    const primaryUsed = diskTotal - primaryFree;
    return {
      primary: {
        freeBytes: primaryFree,
        usedBytes: primaryUsed,
        totalBytes: diskTotal,
        usedPercent: percentUsed(primaryUsed, diskTotal),
      },
      primarySource: "t3",
      disks,
      totalAllBytes,
      freeAllBytes,
      usedAllBytes,
      allUsedPercent,
    };
  }

  if (disks.length > 0 && totalAllBytes > 0) {
    return {
      primary: {
        freeBytes: freeAllBytes,
        usedBytes: usedAllBytes,
        totalBytes: totalAllBytes,
        usedPercent: allUsedPercent,
      },
      primarySource: "disks",
      disks,
      totalAllBytes,
      freeAllBytes,
      usedAllBytes,
      allUsedPercent,
    };
  }

  return null;
}

export type ByteUnitBase = 1000 | 1024;

/** macOS Finder & System Settings report disk sizes in decimal GB (1000^3); Windows & Linux use binary (1024^3). */
export function diskByteUnitBaseForOs(os: string | null | undefined): ByteUnitBase {
  return os === "darwin" ? 1000 : 1024;
}

function pickByteUnit(
  bytes: number,
  base: ByteUnitBase,
): { readonly divisor: number; readonly shortUnit: string; readonly fullUnit: string } {
  const kb = base;
  const mb = kb * base;
  const gb = mb * base;
  const tb = gb * base;
  // Promote right before rounding so e.g. 999.6 GB displays as "1 TB" instead of "1000 GB".
  if (bytes >= tb - gb / 2) return { divisor: tb, shortUnit: "T", fullUnit: "TB" };
  if (bytes >= gb - mb / 2) return { divisor: gb, shortUnit: "G", fullUnit: "GB" };
  if (bytes >= mb - kb / 2) return { divisor: mb, shortUnit: "M", fullUnit: "MB" };
  return { divisor: kb, shortUnit: "K", fullUnit: "KB" };
}

function formatCompactNumber(value: number, allowDecimal: boolean): string {
  if (!allowDecimal || value >= 100) return String(Math.round(value));
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** Formats disk byte counts using the host OS convention (1000-based on macOS, 1024-based elsewhere). */
export function formatDiskBytes(bytes: number, base: ByteUnitBase = 1024): string {
  const safe = Math.max(0, bytes);
  if (Math.round(safe) < base) return `${Math.round(safe)} B`;
  const unit = pickByteUnit(safe, base);
  const scaled = safe / unit.divisor;
  return `${formatCompactNumber(scaled, true)} ${unit.fullUnit}`;
}

/** Compact `used` + `/total` pair for the collapsed 1-row status summary (e.g. `18` + `/32G`, `412G` + `/1T`). */
export function formatCompactStoragePair(
  usedBytes: number,
  totalBytes: number,
  base: ByteUnitBase = 1024,
): { readonly used: string; readonly total: string } {
  const safeTotal = Math.max(0, totalBytes);
  const safeUsed = Math.min(safeTotal, Math.max(0, usedBytes));
  const totalUnit = pickByteUnit(safeTotal, base);
  const usedUnit = safeUsed === 0 ? totalUnit : pickByteUnit(safeUsed, base);
  const totalText = `${formatCompactNumber(safeTotal / totalUnit.divisor, totalUnit.shortUnit === "T")}${totalUnit.shortUnit}`;
  if (usedUnit.shortUnit === totalUnit.shortUnit) {
    const usedText = formatCompactNumber(safeUsed / totalUnit.divisor, totalUnit.shortUnit === "T");
    return { used: usedText, total: `/${totalText}` };
  }
  const usedText = `${formatCompactNumber(safeUsed / usedUnit.divisor, usedUnit.shortUnit === "T")}${usedUnit.shortUnit}`;
  return { used: usedText, total: `/${totalText}` };
}

/** Expanded `used` + `/ total` pair aligned across Memory & Disk rows (e.g. `18.4` + `/ 32 GB`, `412 GB` + `/ 1 TB`). */
export function formatExpandedStoragePair(
  usedBytes: number,
  totalBytes: number,
  base: ByteUnitBase = 1024,
): { readonly used: string; readonly total: string } {
  const safeTotal = Math.max(0, totalBytes);
  const safeUsed = Math.min(safeTotal, Math.max(0, usedBytes));
  const totalUnit = pickByteUnit(safeTotal, base);
  const usedUnit = safeUsed === 0 ? totalUnit : pickByteUnit(safeUsed, base);
  const totalNum = formatCompactNumber(safeTotal / totalUnit.divisor, true);
  if (usedUnit.fullUnit === totalUnit.fullUnit) {
    const usedNum = formatCompactNumber(safeUsed / totalUnit.divisor, true);
    return { used: usedNum, total: `/ ${totalNum} ${totalUnit.fullUnit}` };
  }
  const usedNum = formatCompactNumber(safeUsed / usedUnit.divisor, true);
  return {
    used: `${usedNum} ${usedUnit.fullUnit}`,
    total: `/ ${totalNum} ${totalUnit.fullUnit}`,
  };
}

export function formatLoadAvg1m(
  loadAverage: readonly [number, number, number] | undefined,
): string | null {
  if (!loadAverage) return null;
  const value = loadAverage[0];
  if (!Number.isFinite(value)) return null;
  return value >= 100 ? String(Math.round(value)) : value.toFixed(1);
}

export function formatLoadAvgTriple(
  loadAverage: readonly [number, number, number] | undefined,
): string | null {
  if (!loadAverage) return null;
  if (!loadAverage.every(Number.isFinite)) return null;
  return loadAverage.map((v) => v.toFixed(2)).join(" / ");
}
