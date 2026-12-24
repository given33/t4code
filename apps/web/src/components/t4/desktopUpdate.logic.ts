import type { DesktopAutoUpdateMode, DesktopUpdateState } from "@t3tools/contracts/ipc";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import {
  getDesktopUpdateDisabledReason,
  getDesktopUpdateDownloadedVersion,
  resolveDesktopUpdateButtonAction,
} from "../desktopUpdate.logic";

export interface DesktopUpdateDownloadProgressMeta {
  readonly percent: number | null;
  readonly transferredLabel: string | null;
  readonly totalLabel: string | null;
  readonly speedLabel: string | null;
}

export function formatDesktopUpdateBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDesktopUpdateSpeed(bytesPerSecond: number | null | undefined): string | null {
  if (
    typeof bytesPerSecond !== "number" ||
    !Number.isFinite(bytesPerSecond) ||
    bytesPerSecond <= 0
  ) {
    return null;
  }
  return `${formatDesktopUpdateBytes(bytesPerSecond)}/s`;
}

export function getDesktopUpdateDownloadProgressMeta(
  state: DesktopUpdateState | null,
): DesktopUpdateDownloadProgressMeta | null {
  if (state?.status !== "downloading") return null;
  const percent =
    typeof state.downloadPercent === "number" && Number.isFinite(state.downloadPercent)
      ? Math.min(100, Math.max(0, Math.floor(state.downloadPercent)))
      : null;
  const total =
    typeof state.downloadTotalBytes === "number" &&
    Number.isFinite(state.downloadTotalBytes) &&
    state.downloadTotalBytes > 0
      ? state.downloadTotalBytes
      : null;
  const transferred =
    total !== null &&
    typeof state.downloadTransferredBytes === "number" &&
    Number.isFinite(state.downloadTransferredBytes) &&
    state.downloadTransferredBytes >= 0
      ? Math.min(total, state.downloadTransferredBytes)
      : null;
  return {
    percent,
    transferredLabel: transferred !== null ? formatDesktopUpdateBytes(transferred) : null,
    totalLabel: total !== null ? formatDesktopUpdateBytes(total) : null,
    speedLabel: formatDesktopUpdateSpeed(state.downloadBytesPerSecond),
  };
}

export function formatDesktopAutoInstallTime(
  isoTimestamp: string | null | undefined,
): string | null {
  if (!isoTimestamp) return null;
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) return null;
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(parsed));
}

export function getDesktopAutoUpdateModeLabel(
  mode: DesktopAutoUpdateMode,
  resolve: MessageResolver = mSource,
): string {
  switch (mode) {
    case "auto":
      return resolve(msg("Automatic"));
    case "notify":
      return resolve(msg("Download & notify"));
    case "manual":
      return resolve(msg("Manual"));
  }
}

export function getDesktopAutoUpdateModeDescription(
  mode: DesktopAutoUpdateMode,
  resolve: MessageResolver = mSource,
): string {
  switch (mode) {
    case "auto":
      return resolve(
        msg("Downloads updates automatically and installs when idle, locked, or after 2 hours."),
      );
    case "notify":
      return resolve(
        msg("Downloads updates in the background and notifies you when ready to install."),
      );
    case "manual":
      return resolve(msg("Checks for updates and waits for you to download and install them."));
  }
}

export function getDesktopUpdateAboutDescription(
  state: DesktopUpdateState | null,
  managedDenial?: string,
  resolve: MessageResolver = mSource,
): string {
  const disabledReason = getDesktopUpdateDisabledReason(state, managedDenial, resolve);
  if (disabledReason !== null) return disabledReason;
  if (!state) return resolve(msg("Current version of the application."));

  if (state.installing === true) {
    const version = getDesktopUpdateDownloadedVersion(state);
    return version
      ? resolve(msg`Restarting to install update ${{ version }}…`)
      : resolve(msg("Restarting to install update…"));
  }

  if (state.status === "downloading") {
    const percent =
      typeof state.downloadPercent === "number" ? Math.floor(state.downloadPercent) : null;
    if (state.availableVersion) {
      return percent !== null
        ? resolve(msg`Downloading update ${{ version: state.availableVersion }} (${{ percent }}%)`)
        : resolve(msg`Downloading update ${{ version: state.availableVersion }}`);
    }
    return percent !== null
      ? resolve(msg`Downloading update (${{ percent }}%)`)
      : resolve(msg("Downloading update"));
  }

  const formatReadyDescription = (version: string | null): string => {
    if (!version) return resolve(msg("Update ready to install."));
    if (state.autoUpdateMode === "auto") {
      const time = formatDesktopAutoInstallTime(state.autoInstallAt);
      if (time !== null) {
        return resolve(
          msg`Update ${{ version }} is ready to install. Installs automatically when idle or by ${{ time }}.`,
        );
      }
    }
    return resolve(msg`Update ${{ version }} is ready to install.`);
  };

  const action = resolveDesktopUpdateButtonAction(state);
  if (action === "install") {
    const version = getDesktopUpdateDownloadedVersion(state);
    if (state.errorContext === "install" && state.downloadedVersion) {
      return resolve(
        msg`Install failed for ${{ version: state.downloadedVersion }}. Click to retry.`,
      );
    }
    if (state.notAppliedVersion !== undefined && version === state.notAppliedVersion) {
      return resolve(
        msg`Update ${{ version: state.notAppliedVersion }} did not apply. Click to retry.`,
      );
    }
    return formatReadyDescription(version);
  }

  if (action === "download") {
    if (
      state.notAppliedVersion !== undefined &&
      state.availableVersion === state.notAppliedVersion
    ) {
      return resolve(
        msg`Update ${{ version: state.notAppliedVersion }} did not apply. Click to retry.`,
      );
    }
    if (state.errorContext === "download" && state.availableVersion) {
      return resolve(
        msg`Download failed for ${{ version: state.availableVersion }}. Click to retry.`,
      );
    }
    return state.availableVersion
      ? resolve(msg`Update ${{ version: state.availableVersion }} is available.`)
      : resolve(msg("Update available."));
  }

  // Rechecks keep showing the downloaded version until a newer release replaces it.
  if (state.status === "checking" && state.downloadedVersion) {
    return formatReadyDescription(state.downloadedVersion);
  }

  return resolve(msg("Current version of the application."));
}
