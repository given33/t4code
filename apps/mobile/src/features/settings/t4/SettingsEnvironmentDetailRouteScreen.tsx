import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { providerUpdateCheckFailed } from "@t3tools/client-runtime/provider-update";
import {
  connectionRouteAddress,
  connectionRouteId,
  connectionRouteKind,
  connectionRouteLabelText,
  connectionRoutes,
  environmentMcpUrl,
  hasRelayRoute,
  hasSavedBearerRoute,
  hostFreezeNotice,
} from "@t3tools/client-runtime/connection";
import { managedUpdatesDenial } from "@t3tools/client-runtime/contract-labels";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { refusedUpdateReason, serverUpdateFailureText } from "@t3tools/client-runtime/state/server";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
} from "@t3tools/contracts/auth";
import {
  ENVIRONMENT_MACHINE_KINDS,
  isEnvironmentMachineKind,
  ENVIRONMENT_NAME_MAX_LENGTH,
  type EnvironmentMachineKind,
} from "@t3tools/contracts/environment";
import {
  resolveEnvironmentDefaultLabel,
  resolveEnvironmentMachineKind,
  type ServerProvider,
} from "@t3tools/contracts/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { sessionPermissionsUnavailableMessage } from "@t3tools/shared/authScopeOptions";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  ENVIRONMENT_MACHINE_KIND_LABELS,
  ENVIRONMENT_MACHINE_SYMBOLS,
  EnvironmentMachineSymbol,
} from "../../../components/EnvironmentMachineSymbol";
import { ProviderIcon } from "../../../components/ProviderIcon";
import { AppActivityIndicator } from "../../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { ListActionRow as SettingsActionRow } from "../../../components/ui/ListActionRow";
import { ListDivider } from "../../../components/ui/ListDivider";
import { ListRow } from "../../../components/ui/ListRow";
import { Menu } from "../../../components/ui/Menu";
import { ScreenScrollView } from "../../../components/ui/ScreenScrollView";
import { SettingsIconTile } from "../../../components/ui/SettingsIconTile";
import type { MessageResolver } from "../../../i18n/messages";
import { cn } from "../../../lib/cn";
import { tryCopyTextWithHaptic } from "../../../lib/copyTextWithHaptic";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { environmentCatalog } from "../../../connection/catalog";
import { appAtomRegistry } from "../../../state/atom-registry";
import { environmentPresentations } from "../../../state/presentation";
import { relayEnvironmentDiscovery } from "../../../state/relay";
import type { ConnectedEnvironmentSummary } from "../../../state/remote-runtime-types";
import { serverEnvironment } from "../../../state/server";
import {
  environmentSession,
  readEnvironmentScope,
  useEnvironmentScope,
} from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useRemoteConnections } from "../../../state/use-remote-environment-registry";
import {
  ConnectionDiagnosisDetails,
  HostTailscaleNotice,
  useConnectionDiagnosis,
} from "../../connection/ConnectionDiagnosisDetails";
import { ConnectionFormField } from "../../connection/ConnectionFormField";
import { ConnectionStatusDot } from "../../connection/ConnectionStatusDot";
import { ConnectionTraceId } from "../../connection/ConnectionTraceId";
import { LinkSeveralEnvironmentsAction } from "../../connection/LinkSeveralEnvironments";
import { LinkedEnvironmentsSection } from "../../connection/LinkedEnvironmentsSection";
import { MobileMachineLoadSection } from "../../connection/MobileMachineLoadSection";
import { EnvironmentPullRequestRoutingRow } from "../../connection/PullRequestRoutingSettings";
import { TailnetDevicesSection } from "../../connection/TailnetDevicesSection";
import { environmentStatusText } from "../../connection/environmentStatusText";
import { EnvironmentRoutesSection } from "../EnvironmentRoutesSection";
import { OutdatedServerUpdateSection } from "../OutdatedServerUpdateSection";
import { SettingsScreen } from "../components/SettingsScreen";
import { SettingsSection } from "../components/SettingsSection";
import { SettingsSwitchRow } from "../components/SettingsSwitchRow";
import {
  canManagedInstallUpdateProvider,
  canMaintainEnvironment,
  canUpdateEnvironmentProvider,
  supportsEnvironmentUpdate,
} from "../environment-maintenance";
import { environmentReleaseCheckAtom, releaseCheckValue } from "../environmentUpdateCheck";

function heroConnectionStatusLabel(
  environment: ConnectedEnvironmentSummary,
  resolve: MessageResolver,
): string | null {
  if (!environment.isEnabled && environment.connectionState !== "unsupported") {
    return resolve(msg({ context: "environment is switched off" })`Off`);
  }
  return environmentStatusText(
    {
      phase: environment.connectionState,
      error: environment.connectionError,
      ...(environment.i18nConnectionError === undefined
        ? {}
        : { i18nError: environment.i18nConnectionError }),
      traceId: environment.connectionErrorTraceId,
    },
    resolve,
  );
}

export function SettingsEnvironmentDetailRouteScreen({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
}>) {
  return (
    <EnvironmentDetail
      key={route.params.environmentId}
      environmentId={route.params.environmentId}
    />
  );
}

function EnvironmentDetail({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const connections = useRemoteConnections();
  const environment = connections.connectedEnvironments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const session = useAtomValue(environmentSession.sessionStateValueAtom(environmentId));
  const sessionResult = useAtomValue(environmentSession.sessionStateAtom(environmentId));
  const updateState = useAtomValue(serverEnvironment.updateStateAtom(environmentId));
  const presentation = useAtomValue(environmentPresentations.presentationAtom(environmentId));
  const catalogEntry = useAtomValue(environmentCatalog.catalogValueAtom).entries.get(environmentId);
  const prepared = useAtomValue(environmentSession.preparedConnectionValueAtom(environmentId));
  const outdated = presentation?.entry.serverUpdateRequired === true;
  const updateServer = useAtomCommand(serverEnvironment.updateServer);
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider);
  const startProviderInstall = useAtomCommand(serverEnvironment.startProviderInstall);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const [urlEditorOpen, setUrlEditorOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState(environment?.displayUrl ?? "");
  const [draggedRoute, setDraggedRoute] = useState<string | null>(null);
  const [expandedProviders, setExpandedProviders] = useState<Readonly<Record<string, boolean>>>({});
  const [pending, setPending] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const [updatingProviders, setUpdatingProviders] = useState<
    ReadonlySet<ServerProvider["instanceId"]>
  >(() => new Set());
  const updatingProvidersRef = useRef(new Set<ServerProvider["instanceId"]>());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [releaseCheck, checkRelease] = useAtom(environmentReleaseCheckAtom(environmentId), {
    mode: "promiseExit",
  });
  const release = releaseCheckValue(releaseCheck);

  const { diagnosis, state: connectionState } = useConnectionDiagnosis(environmentId, presentation);

  const connected = environment?.isEnabled === true && environment.connectionState === "connected";
  const discoveredRelayHttpUrl = useAtomValue(
    relayEnvironmentDiscovery.stateValueAtom,
    ({ environments }) => environments.get(environmentId)?.environment.endpoint.httpBaseUrl,
  );
  const [lastRelayHttpUrl, setLastRelayHttpUrl] = useState(discoveredRelayHttpUrl);
  if (discoveredRelayHttpUrl !== undefined && discoveredRelayHttpUrl !== lastRelayHttpUrl) {
    setLastRelayHttpUrl(discoveredRelayHttpUrl);
  }
  const mcpUrl = catalogEntry
    ? environmentMcpUrl({
        entry: catalogEntry,
        relayHttpBaseUrl:
          discoveredRelayHttpUrl ?? (hasRelayRoute(catalogEntry) ? lastRelayHttpUrl : undefined),
        connectedTarget: connected && Option.isSome(prepared) ? prepared.value.target : null,
      })
    : null;
  const unsupported = environment?.connectionState === "unsupported";
  const enabled = Boolean(environment?.isEnabled) && !unsupported;
  const canRetry = presentation !== null && hasSavedBearerRoute(presentation.entry);
  const allowed =
    !AsyncResult.isFailure(sessionResult) && canMaintainEnvironment(session, connected);
  const running = updateState.status === "running";
  const providerBusy =
    config?.providers.some(
      (provider) =>
        provider.updateState?.status === "running" || provider.updateState?.status === "queued",
    ) ?? false;
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canEditServerIdentity = connected && canWriteSettings && config !== null;
  const canRename =
    canEditServerIdentity || (environment !== undefined && !environment.isRelayManaged);
  // Provider updates run concurrently on the server; only environment-wide actions wait for them.
  const providerUpdateBlocked = !connected || pending !== null || running;
  const busy = providerUpdateBlocked || providerBusy || updatingProviders.size > 0;
  const disabled = !allowed || busy;
  const version = config?.environment.serverVersion;
  const checkedRelease = release?.fromVersion === version ? release : null;
  const capabilities = config?.environment.capabilities;
  const managedPolicy = config?.managedPolicy;
  const supportUrl = managedPolicy?.supportUrl;
  // The server refuses checks and installs; say so instead of offering them.
  const updatesDenial = managedUpdatesDenial(managedPolicy, messages);

  const systemLabel = resolveEnvironmentDefaultLabel(config);
  const hasCustomLabel = Boolean(config?.settings?.environmentName?.trim());
  const detectedMachineKind = config?.environment.platform.machine ?? "server";
  const resolvedMachineKind = resolveEnvironmentMachineKind(config);

  const statusLabel = environment ? heroConnectionStatusLabel(environment, messages) : null;
  const statusTraceId = enabled ? (environment?.connectionErrorTraceId ?? null) : null;
  const hasConnectionFailure = enabled && environment?.connectionError !== null;
  const freeze =
    enabled && environment
      ? hostFreezeNotice(environment.environmentLabel, config?.lastEventLoopStall, messages)
      : null;

  async function run(label: string, action: () => Promise<void>) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(label);
    setError(null);
    setNotice(null);
    const result = await settlePromise(action);
    pendingRef.current = false;
    setPending(null);
    reportFailure(result);
  }

  function reportFailure(result: Awaited<ReturnType<typeof settlePromise>>) {
    if (AsyncResult.isFailure(result)) {
      const cause = squashAtomCommandFailure(result);
      setError(
        cause instanceof Error
          ? (errorDisplayMessage(cause, messages) ?? cause.message)
          : gt`The action could not be completed. Try again.`,
      );
    }
  }

  function handleRenamePress() {
    if (!environment) return;
    if (!canRename) {
      Dialog.alert(
        gt`Cannot rename right now`,
        !connected
          ? gt`Connect to this environment to rename it.`
          : gt`Your session on this environment cannot change its settings.`,
      );
      return;
    }

    const promptMessage =
      canEditServerIdentity && systemLabel
        ? gt`Leave empty to restore the system name (${{ systemLabel }}).`
        : gt`Set a custom display name for this device.`;

    Dialog.prompt({
      title: gt`Rename device`,
      message: promptMessage,
      placeholder: systemLabel || gt`My MacBook`,
      initialValue: environment.environmentLabel,
      confirmText: gt`Save`,
      onConfirm: (nextRaw) => {
        const trimmed = nextRaw.trim();
        if (canEditServerIdentity) {
          // An empty name gives the environment its machine's name.
          const nextName =
            systemLabel !== "" && trimmed === systemLabel
              ? ""
              : trimmed.slice(0, ENVIRONMENT_NAME_MAX_LENGTH).trim();
          void run("rename", async () => {
            const result = await updateSettings({
              environmentId,
              input: { patch: { environmentName: nextName } },
            });
            if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
            setNotice(
              nextName === ""
                ? gt`Restored system name.`
                : gt`Device renamed to ${{ name: nextName }}.`,
            );
          });
        }
      },
    });
  }

  function handleSelectMachineIcon(kind: EnvironmentMachineKind) {
    if (!canEditServerIdentity) return;
    const nextIcon = kind === detectedMachineKind ? null : kind;
    void run("icon", async () => {
      const result = await updateSettings({
        environmentId,
        input: { patch: { environmentIcon: nextIcon } },
      });
      if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
    });
  }

  async function handleSaveDirectUrl() {
    if (!environment || environment.isRelayManaged) return;
    const trimmedUrl = urlDraft.trim();
    if (!trimmedUrl) return;
    await run("url", async () => {
      const result = await connections.onUpdateEnvironment(environmentId, {
        displayUrl: trimmedUrl,
      });
      if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
      setUrlEditorOpen(false);
      setNotice(gt`Connection URL updated.`);
    });
  }

  function requestServerUpdate() {
    const targetVersion = checkedRelease?.targetVersion;
    if (disabled || !targetVersion || !capabilities || !supportsEnvironmentUpdate(capabilities))
      return;
    Dialog.alert(
      environment
        ? gt`Update ${{ environment: environment.environmentLabel }}?`
        : gt`Update environment?`,
      capabilities.serverSelfUpdate === "desktop-managed"
        ? gt`Install ${{ product: "T4 Code" }} ${{ version: targetVersion }}. The desktop app will close and relaunch. Running threads may be interrupted.`
        : gt`Install ${{ product: "T4 Code" }} ${{ version: targetVersion }}. The server will restart and reconnect. Running threads may be interrupted.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt({ context: "verb, install an update" })`Update`,
          onPress: () =>
            void run("server", async () => {
              if (
                AsyncResult.isFailure(
                  appAtomRegistry.get(environmentSession.sessionStateAtom(environmentId)),
                ) ||
                !canMaintainEnvironment(
                  appAtomRegistry.get(environmentSession.sessionStateValueAtom(environmentId)),
                  connected,
                )
              )
                return;
              const result = await updateServer({
                environmentId,
                input: { targetVersion },
              });
              if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
              setNotice(gt`Updated to ${{ version: result.value.targetVersion }}.`);
            }),
        },
      ],
    );
  }

  function requestProviderUpdate(provider: ServerProvider) {
    const instanceId = provider.instanceId;
    const canCliUpdate = canUpdateEnvironmentProvider(provider);
    const canManagedUpdate = canManagedInstallUpdateProvider(provider);
    if (
      providerUpdateBlocked ||
      pendingRef.current ||
      updatingProvidersRef.current.has(instanceId) ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope) ||
      (!canCliUpdate && !canManagedUpdate)
    )
      return;
    updatingProvidersRef.current.add(instanceId);
    setUpdatingProviders((previous) => new Set(previous).add(instanceId));
    setError(null);
    setNotice(null);
    void settlePromise(async () => {
      if (canManagedUpdate) {
        const result = await startProviderInstall({
          environmentId,
          input: { instanceId },
        });
        if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
        setNotice(gt`Updating ${{ provider: provider.displayName ?? provider.driver }}…`);
        return;
      }
      const result = await updateProvider({
        environmentId,
        input: { provider: provider.driver, instanceId },
      });
      if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
    }).then((result) => {
      updatingProvidersRef.current.delete(instanceId);
      setUpdatingProviders((previous) => {
        const next = new Set(previous);
        next.delete(instanceId);
        return next;
      });
      reportFailure(result);
    });
  }

  const machineIconMenuActions = ENVIRONMENT_MACHINE_KINDS.map((kind) => ({
    id: kind,
    title: messages(ENVIRONMENT_MACHINE_KIND_LABELS[kind]),
    subtitle:
      kind === detectedMachineKind
        ? config?.environment.platform.machine
          ? gt`Detected`
          : gt`Default`
        : undefined,
    image: ENVIRONMENT_MACHINE_SYMBOLS[kind],
    state: (kind === resolvedMachineKind ? "on" : "off") as "on" | "off",
  }));

  const enabledProviders = config
    ? config.providers
        .filter((provider) => provider.enabled)
        .sort((a, b) => {
          if (a.installed !== b.installed) return a.installed ? -1 : 1;
          return (a.displayName ?? a.driver).localeCompare(b.displayName ?? b.driver);
        })
    : [];

  const iconBadge = (
    <View className="size-16 shrink-0 items-center justify-center rounded-[18px] border border-border/60 border-continuous bg-grouped-card">
      <EnvironmentMachineSymbol
        kind={resolvedMachineKind}
        size={28}
        tintColorClassName="accent-foreground"
      />
      {canEditServerIdentity ? (
        <View className="absolute -right-1 -bottom-1 size-5 items-center justify-center rounded-full border border-screen bg-subtle-strong">
          <SymbolView
            name="pencil"
            size={10}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
            weight="semibold"
          />
        </View>
      ) : null}
    </View>
  );

  const activeRoute =
    connected && catalogEntry && Option.isSome(prepared)
      ? connectionRoutes(catalogEntry).find(
          (route) => connectionRouteId(route.target) === connectionRouteId(prepared.value.target),
        )
      : undefined;
  const activeTransportLabel = activeRoute
    ? (() => {
        const label = connectionRouteLabelText(activeRoute, messages);
        const address = connectionRouteAddress(activeRoute);
        return connectionRouteKind(activeRoute) === "lan" && address
          ? `${label} · ${address}`
          : label;
      })()
    : environment?.isRelayManaged
      ? "T4 Connect"
      : environment?.displayUrl.trim() || null;

  const heroSubtitleParts = [
    hasCustomLabel && systemLabel !== "" && systemLabel !== environment?.environmentLabel
      ? systemLabel
      : null,
    version ? `v${version}` : null,
  ].filter(Boolean);

  const effectiveStatusState =
    enabled || unsupported ? (environment?.connectionState ?? "available") : "available";

  const environmentLabelsById = new Map(
    connections.connectedEnvironments.map(
      (candidate) => [candidate.environmentId, candidate.environmentLabel] as const,
    ),
  );

  const refusal = checkedRelease?.targetVersion
    ? refusedUpdateReason(config, checkedRelease.targetVersion)
    : null;
  const serverUpdateAvailable =
    Boolean(checkedRelease?.targetVersion) &&
    !updatesDenial &&
    refusal === null &&
    config !== null &&
    supportsEnvironmentUpdate(config.environment.capabilities);
  const serverUpdateInProgress = pending === "server" || running;
  const serverSectionFooter = updatesDenial
    ? updatesDenial
    : checkedRelease?.targetVersion &&
        !updatesDenial &&
        config !== null &&
        !supportsEnvironmentUpdate(config.environment.capabilities)
      ? capabilities?.serverSelfUpdate === "desktop-managed"
        ? gt`Update the desktop app on this machine.`
        : gt`Update and restart ${{ product: "T4 Code" }} on this machine.`
      : checkedRelease && !checkedRelease.targetVersion && !updatesDenial
        ? gt`You are up to date.`
        : managedPolicy
          ? gt`Managed by ${{ organization: managedPolicy.organization }}`
          : undefined;

  return (
    <SettingsScreen title={environment?.environmentLabel ?? gt`Environment`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        scrollEnabled={draggedRoute === null}
        className="flex-1"
        contentContainerClassName="gap-5 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {!environment ? (
          <Text className="px-2 text-base text-foreground-muted">
            <T>This environment is no longer saved on this device.</T>
          </Text>
        ) : (
          <>
            {/* Apple Settings-style centered device hero */}
            <View className="items-center gap-2.5 px-4 pb-1 pt-2">
              {canEditServerIdentity ? (
                <Menu
                  title={gt`Device icon`}
                  actions={machineIconMenuActions}
                  onPressAction={({ nativeEvent }) => {
                    if (isEnvironmentMachineKind(nativeEvent.event)) {
                      handleSelectMachineIcon(nativeEvent.event);
                    }
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Change device icon`}
                    className="active:opacity-75"
                  >
                    {iconBadge}
                  </Pressable>
                </Menu>
              ) : (
                iconBadge
              )}

              <View className="items-center gap-0.5">
                <Pressable
                  disabled={!canRename || pending !== null}
                  accessibilityRole={canRename ? "button" : undefined}
                  accessibilityLabel={canRename ? gt`Rename` : undefined}
                  onPress={canRename ? handleRenamePress : undefined}
                  className="active:opacity-70"
                >
                  <Text
                    className="text-center text-[22px] font-t3-bold leading-snug text-foreground"
                    numberOfLines={1}
                  >
                    {environment.environmentLabel}
                  </Text>
                </Pressable>
                {heroSubtitleParts.length > 0 ? (
                  <Text className="text-center text-xs tabular-nums text-foreground-muted">
                    {heroSubtitleParts.join(" · ")}
                  </Text>
                ) : null}
              </View>

              <View className="max-w-full flex-row items-center gap-1.5 rounded-full border border-border/60 bg-grouped-card px-3 py-1">
                <ConnectionStatusDot
                  state={effectiveStatusState}
                  pulse={
                    enabled &&
                    (environment.connectionState === "connecting" ||
                      environment.connectionState === "reconnecting")
                  }
                  size={7}
                />
                <Text
                  className={cn(
                    "shrink text-xs font-t3-medium",
                    diagnosis || hasConnectionFailure
                      ? "text-danger-foreground"
                      : "text-foreground-muted",
                  )}
                  numberOfLines={1}
                  selectable
                >
                  {diagnosis
                    ? diagnosis.headline
                    : connected && activeTransportLabel
                      ? `${statusLabel ?? gt`Connected`} · ${activeTransportLabel}`
                      : (statusLabel ?? gt`Offline`)}
                  {statusTraceId ? (
                    <ConnectionTraceId
                      traceId={statusTraceId}
                      tone={hasConnectionFailure ? "danger" : "muted"}
                      activation="longPress"
                    />
                  ) : null}
                </Text>
              </View>

              {diagnosis && connectionState.attempt > 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {connectionState.retryAt === null
                    ? gt`Attempt ${{ attempt: connectionState.attempt }}`
                    : gt`Retrying · attempt ${{ attempt: connectionState.attempt }}`}
                </Text>
              ) : null}
            </View>

            {diagnosis ? (
              <View className="rounded-[20px] border border-danger-border/50 bg-grouped-card px-4 py-3.5">
                <ConnectionDiagnosisDetails
                  hostLabel={environment.environmentLabel}
                  diagnosis={diagnosis}
                />
              </View>
            ) : null}

            {!diagnosis && enabled && presentation !== null ? (
              <HostTailscaleNotice presentation={presentation} />
            ) : null}

            {freeze ? (
              <View className="rounded-[20px] bg-warning/15 px-4 py-3">
                <Text className="text-xs leading-relaxed text-warning-foreground">
                  {`${freeze.title}. ${freeze.description}`}
                </Text>
              </View>
            ) : null}

            {error ? (
              <View className="rounded-[20px] border border-danger-border/60 bg-danger/15 px-4 py-3">
                <Text selectable className="text-xs leading-relaxed text-danger-foreground">
                  {error}
                </Text>
              </View>
            ) : null}

            {notice ? (
              <View className="rounded-[20px] bg-grouped-card px-4 py-3">
                <Text className="text-xs leading-relaxed text-foreground-muted">{notice}</Text>
              </View>
            ) : null}

            <MobileMachineLoadSection environmentId={environmentId} connected={connected} />

            <SettingsSection
              title={gt`Connection`}
              footer={
                environment.isRelayManaged
                  ? gt`Managed by ${{ product: "T4 Connect" }}. Tunnel details update automatically.`
                  : gt`Pull request routing applies only to this client.`
              }
            >
              <SettingsSwitchRow
                label={gt`Enabled`}
                value={enabled}
                disabled={unsupported && !canRetry}
                onValueChange={(next) => {
                  void connections.onSetEnvironmentEnabled(environment.environmentId, next);
                }}
              />

              <ListDivider inset="text" />
              <ListRow
                label={gt`Rename`}
                detail={pending === "rename" ? undefined : environment.environmentLabel}
                disabled={!canRename || pending !== null}
                onPress={handleRenamePress}
              />

              <ListDivider inset="text" />
              <SettingsSwitchRow
                icon="pin"
                label={gt({ context: "verb, keep the environment at the top" })`Pin`}
                value={environment.isPinned}
                onValueChange={(pinned) =>
                  void connections.onSetEnvironmentPinned(environmentId, pinned)
                }
              />

              <EnvironmentPullRequestRoutingRow environmentId={environmentId} topDivider />

              {mcpUrl !== null ? (
                <>
                  <ListDivider inset="text" />
                  <SettingsActionRow
                    label={gt`Copy MCP URL`}
                    onPress={() => void tryCopyTextWithHaptic(mcpUrl, { target: "MCP URL" })}
                  />
                </>
              ) : null}

              {!environment.isRelayManaged ? (
                <>
                  <ListDivider inset="text" />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: urlEditorOpen }}
                    onPress={() => {
                      if (!urlEditorOpen) setUrlDraft(environment.displayUrl);
                      setUrlEditorOpen((open) => !open);
                    }}
                    className="min-h-[52px] flex-row items-center justify-between gap-3 px-4 py-3 active:opacity-70"
                  >
                    <Text textRole="body" className="text-foreground">
                      <T>Connection URL</T>
                    </Text>
                    <View className="max-w-[55%] shrink flex-row items-center gap-2">
                      {environment.displayUrl.trim() ? (
                        <Text
                          className="shrink text-right text-sm text-foreground-muted"
                          numberOfLines={1}
                          ellipsizeMode="middle"
                        >
                          {environment.displayUrl}
                        </Text>
                      ) : null}
                      <SymbolView
                        name="chevron.down"
                        size={12}
                        tintColorClassName="accent-chevron"
                        type="monochrome"
                        weight="semibold"
                        style={{ transform: [{ rotate: urlEditorOpen ? "180deg" : "0deg" }] }}
                      />
                    </View>
                  </Pressable>
                  {urlEditorOpen ? (
                    <>
                      <ListDivider inset="text" />
                      <View className="gap-3 px-4 py-3.5">
                        <ConnectionFormField
                          label="URL"
                          autoCapitalize="none"
                          autoCorrect={false}
                          keyboardType="url"
                          placeholder="192.168.1.100:8080"
                          value={urlDraft}
                          onChangeText={setUrlDraft}
                        />
                        <Button
                          label={gt`Save`}
                          tone="primary"
                          fullWidth
                          disabled={pending !== null || urlDraft.trim().length === 0}
                          onPress={() => void handleSaveDirectUrl()}
                        />
                      </View>
                    </>
                  ) : null}
                </>
              ) : null}

              <ListDivider inset="text" />
              <SettingsActionRow
                label={gt`Reconnect`}
                tone="primary"
                disabled={!enabled}
                onPress={() => connections.onReconnectEnvironment(environment.environmentId)}
              />
            </SettingsSection>

            {presentation ? (
              <EnvironmentRoutesSection
                presentation={presentation}
                active={activeRoute ?? null}
                failure={connectionState.lastFailure}
                onDragging={setDraggedRoute}
                onOpen={(routeId) =>
                  navigation.navigate("SettingsEnvironmentRoute", { environmentId, routeId })
                }
                onAdd={() =>
                  navigation.navigate("SettingsEnvironmentNew", { routeFor: environmentId })
                }
              />
            ) : null}

            {connected ? (
              <View className="gap-3">
                <LinkedEnvironmentsSection
                  environmentId={environmentId}
                  environmentLabel={environment.environmentLabel}
                  environmentLabelsById={environmentLabelsById}
                  title={gt`Linked from ${{ environment: environment.environmentLabel }}`}
                />
                <LinkSeveralEnvironmentsAction
                  environmentId={environmentId}
                  environmentLabel={environment.environmentLabel}
                />
              </View>
            ) : null}

            {outdated ? (
              <OutdatedServerUpdateSection
                environmentId={environmentId}
                label={environment.environmentLabel}
              />
            ) : !connected ? (
              <SettingsSection>
                <View className="px-4 py-3.5">
                  <Text className="text-sm text-foreground-muted">
                    <T>Connect this environment to manage it.</T>
                  </Text>
                </View>
              </SettingsSection>
            ) : !allowed ? (
              <SettingsSection>
                <View className="px-4 py-3.5">
                  <Text className="text-sm text-foreground-muted">
                    {AsyncResult.isFailure(sessionResult) ||
                    session === null ||
                    !session.authenticated
                      ? sessionPermissionsUnavailableMessage(
                          {
                            connected,
                            failed: AsyncResult.isFailure(sessionResult),
                            rejected:
                              !AsyncResult.isFailure(sessionResult) &&
                              session?.authenticated === false,
                          },
                          messages,
                        )
                      : gt`This connection does not have permission to manage the environment.`}
                  </Text>
                </View>
              </SettingsSection>
            ) : null}

            {connected ? (
              <TailnetDevicesSection
                environmentId={environmentId}
                environmentLabel={environment.environmentLabel}
                className="gap-3"
              />
            ) : null}

            {config && !outdated ? (
              <>
                <SettingsSection title="T4 Code" footer={serverSectionFooter}>
                  <View className="min-h-[52px] flex-row items-center justify-between gap-3 px-4 py-3">
                    <Text textRole="body" className="text-foreground">
                      <T>Server</T>
                    </Text>
                    <Text
                      className="shrink text-right text-sm tabular-nums text-foreground-muted"
                      numberOfLines={1}
                    >
                      {connected
                        ? version
                          ? `v${version}`
                          : gt`Running normally`
                        : version
                          ? gt`Last known host version ${{ version }}`
                          : gt`Offline`}
                    </Text>
                  </View>

                  {updateState.status === "failed" || refusal !== null ? (
                    <>
                      <ListDivider inset="text" />
                      <View className="px-4 py-3">
                        <Text selectable className="text-xs leading-relaxed text-danger-foreground">
                          {updateState.status === "failed"
                            ? serverUpdateFailureText(updateState, messages)
                            : refusal}
                        </Text>
                      </View>
                    </>
                  ) : null}

                  {supportUrl && managedPolicy ? (
                    <>
                      <ListDivider inset="text" />
                      <SettingsActionRow
                        label={gt`Get help from ${{ organization: managedPolicy.organization }}`}
                        tone="primary"
                        onPress={() => void tryOpenExternalUrl(supportUrl)}
                      />
                    </>
                  ) : null}

                  {updatesDenial ? null : (
                    <>
                      <ListDivider inset="text" />
                      {serverUpdateInProgress ? (
                        <SettingsActionRow
                          label={
                            updateState.status === "running" && updateState.stage === "resuming"
                              ? gt`Restarting and reconnecting…`
                              : gt`Downloading update…`
                          }
                          disabled
                          loading
                          onPress={() => {}}
                        />
                      ) : serverUpdateAvailable && checkedRelease?.targetVersion ? (
                        <SettingsActionRow
                          label={gt`Update to ${{ version: checkedRelease.targetVersion }}`}
                          tone="primary"
                          disabled={disabled}
                          onPress={requestServerUpdate}
                        />
                      ) : (
                        <SettingsActionRow
                          label={gt`Check for updates`}
                          tone="primary"
                          disabled={disabled}
                          loading={pending === "check"}
                          onPress={() => {
                            if (disabled) return;
                            const fromVersion = config.environment.serverVersion;
                            void run("check", async () => {
                              const exit = await checkRelease(async () => fromVersion);
                              // `run` owns the error message, so a failed lookup rethrows to it.
                              if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
                            });
                          }}
                        />
                      )}
                    </>
                  )}
                </SettingsSection>

                <SettingsSection
                  title={gt`Providers`}
                  trailing={
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Refresh providers`}
                      disabled={busy || !canRead}
                      onPress={() => {
                        if (busy || !canRead) return;
                        void run("refresh", async () => {
                          if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
                            return;
                          const result = await refreshProviders({
                            environmentId,
                            input: {
                              refreshModels: true,
                              reloadSecrets: true,
                              refreshUsageLimits: true,
                            },
                          });
                          if (AsyncResult.isFailure(result)) throw squashAtomCommandFailure(result);
                          setNotice(gt`Provider status refreshed.`);
                        });
                      }}
                      className={cn(
                        "flex-row items-center gap-1.5 rounded-full px-2.5 py-1 active:opacity-70",
                        (busy || !canRead) && "opacity-40",
                      )}
                    >
                      {pending === "refresh" ? (
                        <AppActivityIndicator
                          size="small"
                          colorClassName="accent-foreground-muted"
                        />
                      ) : (
                        <SymbolView
                          name="arrow.clockwise"
                          size={12}
                          tintColorClassName="accent-foreground-muted"
                          type="monochrome"
                          weight="semibold"
                        />
                      )}
                      <Text className="text-xs font-t3-medium text-foreground-muted">
                        <T>Refresh</T>
                      </Text>
                    </Pressable>
                  }
                >
                  {enabledProviders.map((provider, index) => (
                    <ProviderStatusRow
                      key={provider.instanceId}
                      provider={provider}
                      isFirst={index === 0}
                      expanded={expandedProviders[provider.instanceId] === true}
                      onToggleExpanded={() =>
                        setExpandedProviders((current) => ({
                          ...current,
                          [provider.instanceId]: !current[provider.instanceId],
                        }))
                      }
                      providerUpdateBlocked={providerUpdateBlocked}
                      canManageProviders={canManageProviders}
                      updating={updatingProviders.has(provider.instanceId)}
                      onRequestUpdate={() => requestProviderUpdate(provider)}
                    />
                  ))}
                </SettingsSection>
              </>
            ) : null}

            <SettingsSection>
              <SettingsActionRow
                label={gt`Remove environment`}
                tone="danger"
                onPress={() => connections.onRemoveEnvironmentPress(environment.environmentId)}
              />
            </SettingsSection>
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function ProviderStatusRow({
  provider,
  isFirst,
  expanded,
  onToggleExpanded,
  providerUpdateBlocked,
  canManageProviders,
  updating,
  onRequestUpdate,
}: {
  readonly provider: ServerProvider;
  readonly isFirst: boolean;
  readonly expanded: boolean;
  readonly onToggleExpanded: () => void;
  readonly providerUpdateBlocked: boolean;
  readonly canManageProviders: boolean;
  readonly updating: boolean;
  readonly onRequestUpdate: () => void;
}) {
  const gt = useGT();
  const updateStatusText =
    provider.updateState && provider.updateState.status !== "idle"
      ? (provider.updateState.message ??
        {
          queued: gt`Update queued`,
          running: gt`Update running`,
          succeeded: gt`Update succeeded`,
          failed: gt`Update failed`,
          unchanged: gt`Update unchanged`,
        }[provider.updateState.status])
      : null;

  const updateCheckFailed = providerUpdateCheckFailed(
    provider.versionAdvisory,
    provider.compatibilityAdvisory,
  );
  const diagnosticMessage = provider.unavailableReason ?? provider.message ?? null;
  const compatibilityMessage = provider.compatibilityAdvisory?.message ?? null;
  const canUpdate =
    canUpdateEnvironmentProvider(provider) || canManagedInstallUpdateProvider(provider);
  const isBehindLatest =
    !updateCheckFailed &&
    provider.versionAdvisory?.status === "behind_latest" &&
    Boolean(provider.versionAdvisory.latestVersion);
  const isUpToDate =
    provider.installed && !isBehindLatest && provider.versionAdvisory?.status === "current";
  const manualUpdateHint =
    isBehindLatest && !canUpdate
      ? provider.versionAdvisory?.updateCommand
        ? gt`Run \`${{ command: provider.versionAdvisory.updateCommand }}\` on this machine to update.`
        : gt`Update this provider on the environment's machine.`
      : null;
  const hasDiagnostics = Boolean(
    diagnosticMessage ||
    compatibilityMessage ||
    manualUpdateHint ||
    updateStatusText ||
    updateCheckFailed,
  );
  const formatVersion = (value: string | null | undefined) => {
    if (!value) return null;
    return /^\d/.test(value) ? `v${value}` : value;
  };
  const currentVersionLabel = formatVersion(provider.version);
  const latestVersionLabel = formatVersion(provider.versionAdvisory?.latestVersion);

  const versionSubtitle = !provider.installed
    ? gt`Not installed`
    : isBehindLatest && latestVersionLabel
      ? `${currentVersionLabel ?? gt`Version unknown`} → ${latestVersionLabel}`
      : isUpToDate
        ? currentVersionLabel
          ? gt`${{ version: currentVersionLabel }} · Up to date`
          : gt`Up to date`
        : (currentVersionLabel ?? gt`Version unknown`);

  const statusMeta = !provider.installed
    ? { label: gt`Not installed`, className: "text-foreground-muted" }
    : provider.unavailableReason
      ? { label: gt`Unavailable`, className: "font-t3-medium text-danger-foreground" }
      : isBehindLatest
        ? { label: gt`Update`, className: "font-t3-medium text-primary-text" }
        : { label: gt`Ready`, className: "text-foreground-muted" };

  return (
    <View>
      {!isFirst ? <ListDivider inset="tile" /> : null}
      <Pressable
        accessibilityRole={hasDiagnostics ? "button" : undefined}
        accessibilityState={hasDiagnostics ? { expanded } : undefined}
        disabled={!hasDiagnostics}
        onPress={hasDiagnostics ? onToggleExpanded : undefined}
        className={cn(
          "min-h-[56px] flex-row items-center gap-3.5 px-4 py-3",
          hasDiagnostics && "active:opacity-70",
        )}
      >
        <SettingsIconTile tone="neutral">
          <ProviderIcon provider={provider.driver} iconUrl={provider.iconUrl} size={17} />
        </SettingsIconTile>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text textRole="body" className="text-foreground" numberOfLines={1}>
            {provider.displayName ?? provider.driver}
          </Text>
          <Text
            textRole="footnote"
            className="tabular-nums text-foreground-muted"
            numberOfLines={1}
          >
            {versionSubtitle}
          </Text>
        </View>
        <View className="shrink-0 flex-row items-center gap-1.5">
          <Text className={cn("text-sm", statusMeta.className)}>{statusMeta.label}</Text>
          {hasDiagnostics ? (
            <SymbolView
              name="chevron.down"
              size={11}
              tintColorClassName="accent-chevron"
              type="monochrome"
              weight="semibold"
              style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}
            />
          ) : null}
        </View>
      </Pressable>

      {hasDiagnostics && expanded ? (
        <View className="mx-4 mb-3 gap-1.5 rounded-xl bg-subtle px-3 py-2.5">
          {updateStatusText ? (
            <Text
              selectable
              className={cn(
                "text-xs leading-relaxed",
                provider.updateState?.status === "failed"
                  ? "text-danger-foreground"
                  : "text-foreground-muted",
              )}
            >
              {updateStatusText}
            </Text>
          ) : null}
          {updateCheckFailed ? (
            <Text className="text-xs leading-relaxed text-foreground-muted">
              {gt`Could not check for updates`}
            </Text>
          ) : null}
          {compatibilityMessage ? (
            <Text selectable className="text-xs leading-relaxed text-foreground-muted">
              {compatibilityMessage}
            </Text>
          ) : null}
          {diagnosticMessage ? (
            <Text selectable className="text-xs leading-relaxed text-foreground-muted">
              {diagnosticMessage}
            </Text>
          ) : null}
          {manualUpdateHint ? (
            <Text className="text-xs leading-relaxed text-foreground-muted">
              {manualUpdateHint}
            </Text>
          ) : null}
        </View>
      ) : null}

      {canUpdate ? (
        <>
          <ListDivider inset="tile" />
          <SettingsActionRow
            icon="arrow.up.circle"
            iconTileTone="neutral"
            tone="primary"
            label={gt`Update ${{ provider: provider.displayName ?? provider.driver }}`}
            disabled={providerUpdateBlocked || updating || !canManageProviders}
            loading={updating}
            onPress={onRequestUpdate}
          />
        </>
      ) : null}
    </View>
  );
}
