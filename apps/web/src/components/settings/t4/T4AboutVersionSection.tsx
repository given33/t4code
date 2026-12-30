import type { AboutVersionSection } from "../SettingsPanels";
import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  managedUpdatesDenial,
  managedUpdatesMessage,
} from "@t3tools/client-runtime/contract-labels";
import type { DesktopAutoUpdateMode, DesktopUpdateChannel } from "@t3tools/contracts/ipc";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import * as Atom from "effect/reactivity/Atom";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { CheckCircle2Icon, DownloadIcon, RotateCwIcon } from "lucide-react";
import { useState } from "react";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { environmentSessionStatesAtom } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { APP_VERSION, HOSTED_APP_CHANNEL, HOSTED_APP_CHANNEL_LABEL } from "../../../branding";
import {
  canCheckForUpdate,
  getDesktopAutoUpdateModeDescription,
  getDesktopAutoUpdateModeLabel,
  getDesktopUpdateAboutDescription,
  getDesktopUpdateActionError,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDisabledReason,
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateDownloadProgressMeta,
  getDesktopUpdateInstallConfirmationMessage,
  installDesktopUpdate,
  isDesktopUpdateButtonDisabled,
  resolveDesktopUpdateButtonAction,
} from "../../desktopUpdate.logic";
import { buildHostedChannelSelectionUrl, type HostedAppChannel } from "../../../hostedPairing";
import { ensureLocalApi } from "../../../localApi";
import { useDesktopUpdateState } from "../../../state/desktopUpdate";
import { useEnvironments } from "../../../state/environments";
import { usePrimaryManagedPolicy } from "../../../state/managedPolicy";
import { useCheckProviderUpdates } from "../../ProviderUpdatesAction";
import { canUpdateServer } from "../../ServerUpdateAction";
import { downloadLocalUpdate } from "../../sidebar/SidebarUpdatePill";
import { useUpdateEverythingRun } from "../../sidebar/updateEverythingRun";
import { awaitsTrackSwitch, channelSwitchLabel } from "../../sidebar/updateEverything.logic";
import { isHostedByThisApp } from "../../sidebar/useUpdateEverything";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Spinner } from "../../ui/spinner";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { AboutVersionTitle } from "../AboutVersionTitle";
import { CliCommandSettingsRow } from "../CliCommandSettingsRow";
import { SettingsRow } from "../settingsLayout";
import { useSearchableSetting } from "../settingsSearch";
import { UpdateTrackSwitchDialog } from "../UpdateTrackSwitchDialog";

const isAboutThreadRunning = (status: string) =>
  status === "preparing" || status === "starting" || status === "running";

const aboutRunningThreadCountAtom = Atom.family((environmentIds: string) =>
  Atom.make((get) =>
    environmentIds
      .split("\n")
      .filter((id) => id !== "")
      .reduce(
        (count, id) =>
          count +
          get(environmentThreadShells.environmentThreadsAtom(EnvironmentId.make(id))).filter(
            (thread) => isAboutThreadRunning(thread.status),
          ).length,
        0,
      ),
  ).pipe(Atom.withLabel(`about-update-running-threads:${environmentIds}`)),
);

type PendingAboutUpdateAction = "check" | "download" | "confirm-install" | "install" | null;

export const T4AboutVersionSection: typeof AboutVersionSection = function T4AboutVersionSection() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const messages = useMessages();
  const updateState = useDesktopUpdateState();
  const [switchChannel, setSwitchChannel] = useState<DesktopUpdateChannel | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAboutUpdateAction>(null);
  const { environments } = useEnvironments();
  const environmentIds = environmentIdsKey(environments.map(({ environmentId }) => environmentId));
  const sessionStates = useAtomValue(environmentSessionStatesAtom(environmentIds));
  const runningThreadCount = useAtomValue(aboutRunningThreadCountAtom(environmentIds));
  // A second run would replace the first run's progress and local download.
  const updateRun = useUpdateEverythingRun();
  const checkProviderUpdates = useCheckProviderUpdates();

  const hasDesktopBridge = typeof window !== "undefined" && Boolean(window.desktopBridge);
  const selectedUpdateChannel = updateState?.channel ?? "latest";
  const selectedAutoUpdateMode: DesktopAutoUpdateMode = updateState?.autoUpdateMode ?? "auto";
  const [isUpdatingAutoMode, setIsUpdatingAutoMode] = useState(false);
  // The desktop updates this machine, whose policy the primary environment reports.
  const primaryPolicy = usePrimaryManagedPolicy();
  const updatesDenial = hasDesktopBridge
    ? managedUpdatesDenial(primaryPolicy, messages)
    : undefined;
  const nightlyDeniedBy =
    hasDesktopBridge && primaryPolicy?.limits?.updates?.allowNightly === false
      ? primaryPolicy.organization
      : undefined;
  const selectedHostedAppChannel = hasDesktopBridge ? null : HOSTED_APP_CHANNEL;
  // A switch that failed part way leaves this app or a server on the other track.
  // With its updater off, a switch cannot move this app, so it is not counted.
  const appOffTrack =
    updateState?.enabled !== false && desktopUpdateChannelOf(APP_VERSION) !== selectedUpdateChannel;
  const unswitchedMachines =
    (appOffTrack ? 1 : 0) +
    environments.filter(
      (environment, index) =>
        environment.connection.phase === "connected" &&
        canUpdateServer(sessionStates[index]!) &&
        awaitsTrackSwitch(
          {
            serverConfig: environment.serverConfig,
            hostedByThisApp: isHostedByThisApp(environment),
          },
          selectedUpdateChannel,
          messages,
        ),
    ).length;

  const handleButtonClick = async () => {
    const bridge = window.desktopBridge;
    if (!bridge || pendingAction !== null) return;

    const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";

    if (action === "download") {
      setPendingAction("download");
      void downloadLocalUpdate(bridge, { notifyDownloaded: false }).finally(() =>
        setPendingAction(null),
      );
      return;
    }

    if (action === "install") {
      if (runningThreadCount > 0) {
        setPendingAction("confirm-install");
        let confirmed = false;
        try {
          confirmed = await ensureLocalApi().dialogs.confirm(
            getDesktopUpdateInstallConfirmationMessage(
              updateState ?? { availableVersion: null, downloadedVersion: null },
            ),
            { initialFocus: "confirm" },
          );
        } catch (error) {
          setPendingAction(null);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not confirm update`,
              description:
                error instanceof Error
                  ? (thrownErrorMessage(error, messages) ?? error.message)
                  : gt`Update confirmation failed.`,
            }),
          );
          return;
        }
        if (!confirmed) {
          setPendingAction(null);
          return;
        }
      }
      setPendingAction("install");
      void installDesktopUpdate(bridge)
        .then((result) => {
          const actionError = getDesktopUpdateActionError(result);
          if (!actionError) return;
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not install update`,
              description: actionError,
            }),
          );
        })
        .catch((error: unknown) => {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not install update`,
              description:
                error instanceof Error
                  ? (thrownErrorMessage(error, messages) ?? error.message)
                  : gt`Install failed.`,
            }),
          );
        })
        .finally(() => setPendingAction(null));
      return;
    }

    if (typeof bridge.checkForUpdate !== "function") return;
    setPendingAction("check");
    const providersChecked = checkProviderUpdates();
    const appCheck = bridge
      .checkForUpdate()
      .then((result) => {
        if (!result.checked) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Could not check for updates`,
              description:
                updatesDenial ??
                result.state.message ??
                gt`Automatic updates are not available in this build.`,
            }),
          );
        }
      })
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not check for updates`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : gt`Update check failed.`,
          }),
        );
      });
    void Promise.allSettled([appCheck, providersChecked]).finally(() => setPendingAction(null));
  };

  const handleAutoUpdateModeChange = (nextMode: DesktopAutoUpdateMode) => {
    const setMode = window.desktopBridge?.setAutoUpdateMode;
    if (!setMode || nextMode === selectedAutoUpdateMode || isUpdatingAutoMode) return;
    setIsUpdatingAutoMode(true);
    void setMode(nextMode)
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not update automatic update mode`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : gt`Failed to save automatic update preference.`,
          }),
        );
      })
      .finally(() => setIsUpdatingAutoMode(false));
  };

  const action = updateState ? resolveDesktopUpdateButtonAction(updateState) : "none";
  const isRestarting = updateState?.installing === true || pendingAction === "install";
  const isStartingDownload =
    pendingAction === "download" &&
    updateState?.status !== "downloading" &&
    updateState?.status !== "downloaded";
  const isDownloading = updateState?.status === "downloading" || isStartingDownload;
  const isChecking = updateState?.status === "checking" || pendingAction === "check";
  const isConfirmingInstall = pendingAction === "confirm-install";
  const downloadProgress = isDownloading
    ? (getDesktopUpdateDownloadProgressMeta(updateState) ?? {
        percent: null,
        transferredLabel: null,
        totalLabel: null,
        speedLabel: null,
      })
    : null;
  const disabledReason = getDesktopUpdateDisabledReason(updateState, updatesDenial, messages);
  const buttonTooltip =
    action === "none" && disabledReason !== null
      ? null
      : updateState
        ? getDesktopUpdateButtonTooltip(updateState, messages)
        : null;
  const buttonDisabled =
    isRestarting ||
    isDownloading ||
    isChecking ||
    isConfirmingInstall ||
    (action === "none"
      ? !canCheckForUpdate(updateState)
      : isDesktopUpdateButtonDisabled(updateState));

  const isDownloadRetry =
    action === "download" &&
    (updateState?.errorContext === "download" ||
      (updateState?.notAppliedVersion !== undefined &&
        updateState.availableVersion === updateState.notAppliedVersion));
  const isInstallRetry =
    action === "install" &&
    (updateState?.errorContext === "install" ||
      (updateState?.notAppliedVersion !== undefined &&
        getDesktopUpdateDownloadedVersion(updateState) === updateState.notAppliedVersion));

  const buttonVariant =
    isRestarting ||
    (!isDownloading && !isChecking && (action === "download" || action === "install"))
      ? "default"
      : "outline";

  const buttonLabel = isRestarting
    ? gt`Restarting…`
    : isDownloading
      ? downloadProgress?.percent !== null && downloadProgress?.percent !== undefined
        ? gt`Downloading ${{ percent: downloadProgress.percent }}%`
        : gt`Starting…`
      : isChecking
        ? gt`Checking…`
        : action === "install"
          ? isInstallRetry
            ? gt`Retry Restart`
            : gt`Restart to Update`
          : action === "download"
            ? isDownloadRetry
              ? gt`Retry Download`
              : gt`Download`
            : !appOffTrack && updateState?.status === "up-to-date"
              ? gt`Up to Date`
              : gt`Check for Updates`;

  const buttonIcon =
    isRestarting || isDownloading || isChecking ? (
      <Spinner aria-hidden />
    ) : action === "install" || isDownloadRetry ? (
      <RotateCwIcon aria-hidden />
    ) : action === "download" ? (
      <DownloadIcon aria-hidden />
    ) : null;

  const description = isRestarting
    ? getDesktopUpdateAboutDescription(
        updateState ? { ...updateState, installing: true } : null,
        updatesDenial,
        messages,
      )
    : isStartingDownload
      ? updateState?.availableVersion
        ? gt`Starting download for ${{ version: updateState.availableVersion }}…`
        : gt`Starting download…`
      : getDesktopUpdateAboutDescription(updateState, updatesDenial, messages);

  const versionStatus =
    isDownloading && downloadProgress !== null ? (
      <div className="mt-1 flex max-w-md flex-col gap-1.5" data-slot="update-download-progress">
        <div
          role="progressbar"
          aria-label={gt`Update download progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={downloadProgress.percent ?? undefined}
          className="relative h-1.5 w-full overflow-hidden rounded-full bg-muted"
        >
          {downloadProgress.percent !== null ? (
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out motion-reduce:transition-none"
              style={{ width: `${Math.max(2, downloadProgress.percent)}%` }}
            />
          ) : (
            <div className="h-full w-1/4 rounded-full bg-primary/45" />
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-2xs tabular-nums text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            {downloadProgress.percent === null ? (
              <>
                <Spinner size="xs" aria-hidden />
                <span>{gt`Connecting to release server…`}</span>
              </>
            ) : downloadProgress.transferredLabel && downloadProgress.totalLabel ? (
              <span>{`${downloadProgress.transferredLabel} / ${downloadProgress.totalLabel}`}</span>
            ) : (
              <span>{gt`Downloading…`}</span>
            )}
          </span>
          <span className="inline-flex items-center gap-2">
            {downloadProgress.speedLabel ? <span>{downloadProgress.speedLabel}</span> : null}
            {downloadProgress.percent !== null ? (
              <span className="font-medium text-foreground">{`${downloadProgress.percent}%`}</span>
            ) : null}
          </span>
        </div>
      </div>
    ) : isRestarting ? (
      <div className="inline-flex items-center gap-1.5 text-foreground">
        <Spinner size="xs" aria-hidden />
        <span>{gt`Stopping services and restarting T4 Code…`}</span>
      </div>
    ) : action === "install" && !isInstallRetry ? (
      <div className="inline-flex items-center gap-1.5 text-success-foreground">
        <CheckCircle2Icon className="size-3.5 shrink-0" aria-hidden />
        <span>{gt`Downloaded and ready to restart`}</span>
      </div>
    ) : undefined;

  return (
    <>
      <SettingsRow
        id={setting("app-version").id}
        title={<AboutVersionTitle />}
        description={description}
        status={versionStatus}
        managed={updatesDenial}
        control={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="sm"
                  variant={buttonVariant}
                  disabled={buttonDisabled}
                  onClick={handleButtonClick}
                >
                  {buttonIcon}
                  {buttonLabel}
                </Button>
              }
            />
            {buttonTooltip ? <TooltipPopup>{buttonTooltip}</TooltipPopup> : null}
          </Tooltip>
        }
      />
      {hasDesktopBridge &&
      (selectedUpdateChannel === "nightly" ||
        desktopUpdateChannelOf(APP_VERSION) === "nightly" ||
        import.meta.env.VITE_T4_ENABLE_NIGHTLY === "1") ? (
        <SettingsRow
          {...setting("update-track")}
          description={
            nightlyDeniedBy !== undefined ? (
              selectedUpdateChannel === "nightly" ? (
                gt`${{ policy: managedUpdatesMessage(nightlyDeniedBy, messages) }} Nightly builds are not available; switch to Stable to keep getting updates.`
              ) : (
                gt`${{ policy: managedUpdatesMessage(nightlyDeniedBy, messages) }} Nightly builds are not available.`
              )
            ) : unswitchedMachines > 0 ? (
              <>
                {gt`${plural(
                  { count: unswitchedMachines },
                  {
                    one: part`${{ count: unswitchedMachines }} machine still runs ${{
                      track: channelSwitchLabel(
                        selectedUpdateChannel === "nightly" ? "latest" : "nightly",
                        messages,
                      ),
                    }}.`,
                    other: part`${{ count: unswitchedMachines }} machines still run ${{
                      track: channelSwitchLabel(
                        selectedUpdateChannel === "nightly" ? "latest" : "nightly",
                        messages,
                      ),
                    }}.`,
                  },
                )}`}{" "}
                {/* The dialog moves what it can and says why it skips the rest. */}
                <Button
                  size="xs"
                  variant="link"
                  disabled={updateRun !== null}
                  onClick={() => setSwitchChannel(selectedUpdateChannel)}
                >
                  <T>Review</T>
                </Button>
              </>
            ) : (
              gt`Switches this app and every connected machine whose database the target release supports.`
            )
          }
          managed={updatesDenial}
          control={
            <Select
              value={selectedUpdateChannel}
              onValueChange={(value) => {
                if (value !== selectedUpdateChannel) {
                  setSwitchChannel(value as DesktopUpdateChannel);
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-40"
                aria-label={gt`Update track`}
                disabled={switchChannel !== null || updateRun !== null}
              >
                <SelectValue>{channelSwitchLabel(selectedUpdateChannel, messages)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="latest">
                  <T>Stable</T>
                </SelectItem>
                <SelectItem
                  hideIndicator
                  value="nightly"
                  disabled={nightlyDeniedBy !== undefined && selectedUpdateChannel !== "nightly"}
                >
                  <T>Nightly</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ) : selectedHostedAppChannel ? (
        <SettingsRow
          {...setting("update-track")}
          description={gt`Switches the hosted app release channel.`}
          control={
            <Select
              value={selectedHostedAppChannel}
              onValueChange={(value) => {
                if (value === selectedHostedAppChannel) return;
                window.location.assign(
                  buildHostedChannelSelectionUrl({ channel: value as HostedAppChannel }),
                );
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={gt`Update track`}>
                <SelectValue>{HOSTED_APP_CHANNEL_LABEL}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="latest">
                  <T>Latest</T>
                </SelectItem>
                <SelectItem hideIndicator value="nightly">
                  <T>Nightly</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
      {hasDesktopBridge && window.desktopBridge?.setAutoUpdateMode ? (
        <SettingsRow
          {...setting("auto-update-mode")}
          description={getDesktopAutoUpdateModeDescription(selectedAutoUpdateMode, messages)}
          managed={updatesDenial}
          control={
            <Select
              value={selectedAutoUpdateMode}
              onValueChange={(value) => {
                if (value === "auto" || value === "notify" || value === "manual") {
                  handleAutoUpdateModeChange(value);
                }
              }}
            >
              <SelectTrigger
                size="sm"
                className="w-full sm:w-44"
                aria-label={gt`Automatic updates`}
                disabled={
                  updatesDenial !== undefined ||
                  updateState?.enabled === false ||
                  isUpdatingAutoMode
                }
              >
                <SelectValue>
                  {getDesktopAutoUpdateModeLabel(selectedAutoUpdateMode, messages)}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem hideIndicator value="auto">
                  <T>Automatic</T>
                </SelectItem>
                <SelectItem hideIndicator value="notify">
                  <T>Download &amp; notify</T>
                </SelectItem>
                <SelectItem hideIndicator value="manual">
                  <T>Manual</T>
                </SelectItem>
              </SelectPopup>
            </Select>
          }
        />
      ) : null}
      {hasDesktopBridge ? <CliCommandSettingsRow /> : null}
      {switchChannel === null ? null : (
        <UpdateTrackSwitchDialog channel={switchChannel} onClose={() => setSwitchChannel(null)} />
      )}
    </>
  );
};
