import { useAuth } from "@clerk/expo";
import { useAtomValue } from "@effect/atom-react";
import {
  connectionRouteAddress,
  connectionRouteId,
  connectionRouteKind,
  connectionRouteLabelText,
  connectionRoutes,
  hasSavedBearerRoute,
  hostFreezeNotice,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { Fragment, useState, type ReactNode } from "react";
import { Platform, Pressable, useWindowDimensions, View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListDivider } from "../../components/ui/ListDivider";
import { Menu } from "../../components/ui/Menu";
import { SettingsIconTile } from "../../components/ui/SettingsIconTile";
import { environmentCatalog } from "../../connection/catalog";
import { cn } from "../../lib/cn";
import type { RemoteClientConnectionState } from "../../lib/connection";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { useLowPowerModeEnabled } from "../../lib/lowPowerMode";
import { environmentPresentations } from "../../state/presentation";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { availableCloudEnvironmentPresentation } from "@t3tools/client-runtime/cloud-environment-presentation";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useConnectionDiagnosis } from "./ConnectionDiagnosisDetails";
import {
  PULL_REQUEST_ROUTING_OPTIONS,
  useEnvironmentPullRequestRouting,
} from "./PullRequestRoutingSettings";
import { ReorderableEnvironmentRows } from "./ReorderableEnvironmentRows";
import { environmentStatusText } from "./environmentStatusText";
import { type RelayEnvironmentView, useConnectionController } from "./useConnectionController";
import { type MobileHostLoadTone, useMobileHostResources } from "./useMobileHostResources";

export interface UnifiedEnvironmentListProps {
  readonly environments: ReadonlyArray<ConnectedEnvironmentSummary>;
  readonly onOpenEnvironment: (environmentId: EnvironmentId) => void;
  readonly onReconnectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onSetEnvironmentEnabled: (environmentId: EnvironmentId, enabled: boolean) => void;
  readonly onSetEnvironmentPinned: (environmentId: EnvironmentId, pinned: boolean) => void;
  readonly onRemoveEnvironment: (environmentId: EnvironmentId) => void;
  readonly onReorderEnvironments: (
    visibleIds: ReadonlyArray<EnvironmentId>,
    fromIndex: number,
    toIndex: number,
  ) => void;
  readonly onDraggingChange?: (dragging: boolean) => void;
  readonly showcaseAvailableEnvironments?: ReadonlyArray<RelayEnvironmentView>;
  readonly showcaseSignedIn?: boolean;
}

function chunkIntoRows<T>(
  items: ReadonlyArray<T>,
  columns: number,
): ReadonlyArray<ReadonlyArray<T>> {
  const rows: Array<ReadonlyArray<T>> = [];
  for (let index = 0; index < items.length; index += columns) {
    rows.push(items.slice(index, index + columns));
  }
  return rows;
}

function statusDotClassName(state: RemoteClientConnectionState, tone: MobileHostLoadTone): string {
  if (state === "connected") {
    if (tone === "error") return "bg-danger-foreground";
    if (tone === "warning") return "bg-warning-foreground";
    return "bg-adaptive-emerald-600-400";
  }
  if (state === "connecting" || state === "reconnecting") {
    return "bg-warning-foreground";
  }
  if (state === "error" || state === "offline") {
    return "bg-danger-foreground";
  }
  return "bg-icon-muted";
}

function useEnvironmentRowSummary(environment: ConnectedEnvironmentSummary) {
  const gt = useGT();
  const m = useMessages();
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environment.environmentId));
  const presentation = useAtomValue(
    environmentPresentations.presentationAtom(environment.environmentId),
  );
  const catalogEntry = useAtomValue(environmentCatalog.catalogValueAtom).entries.get(
    environment.environmentId,
  );
  const prepared = useAtomValue(
    environmentSession.preparedConnectionValueAtom(environment.environmentId),
  );
  const prRouting = useEnvironmentPullRequestRouting(environment.environmentId);
  const { diagnosis } = useConnectionDiagnosis(environment.environmentId, presentation);

  const unsupported = environment.connectionState === "unsupported";
  const enabled = environment.isEnabled && !unsupported;
  const connected = enabled && environment.connectionState === "connected";
  const canRetry = presentation !== null && hasSavedBearerRoute(presentation.entry);
  const effectiveStatusState: RemoteClientConnectionState =
    enabled || unsupported ? environment.connectionState : "available";
  const hasConnectionFailure = enabled && environment.connectionError !== null;
  const freeze = enabled
    ? hostFreezeNotice(environment.environmentLabel, serverConfig?.lastEventLoopStall, m)
    : null;

  const activeRoute =
    connected && catalogEntry && Option.isSome(prepared)
      ? connectionRoutes(catalogEntry).find(
          (route) => connectionRouteId(route.target) === connectionRouteId(prepared.value.target),
        )
      : undefined;
  const routeSummary = activeRoute
    ? (() => {
        const label = connectionRouteLabelText(activeRoute, m);
        const address = connectionRouteAddress(activeRoute);
        return connectionRouteKind(activeRoute) === "lan" && address
          ? `${label} · ${address}`
          : label;
      })()
    : !environment.isRelayManaged && environment.displayUrl.trim()
      ? environment.displayUrl.trim()
      : environment.isRelayManaged
        ? "T4 Connect"
        : null;

  const statusText =
    !enabled && !unsupported
      ? m(msg({ context: "environment is switched off" })`Off`)
      : diagnosis
        ? diagnosis.headline
        : connected
          ? (routeSummary ?? gt`Connected`)
          : environmentStatusText(
              {
                phase: environment.connectionState,
                error: environment.connectionError,
                ...(environment.i18nConnectionError === undefined
                  ? {}
                  : { i18nError: environment.i18nConnectionError }),
                traceId: environment.connectionErrorTraceId,
              },
              m,
            );

  const prSuffix =
    prRouting.available && prRouting.permission !== "off" ? ` · PR: ${prRouting.label}` : "";

  const subtitle = statusText ? `${statusText}${prSuffix}` : prSuffix.replace(/^ · /, "");

  return {
    serverConfig,
    prRouting,
    diagnosis,
    unsupported,
    enabled,
    connected,
    canRetry,
    effectiveStatusState,
    hasConnectionFailure,
    freeze,
    routeSummary,
    prSuffix,
    statusText,
    subtitle,
  };
}

export function UnifiedEnvironmentList(props: UnifiedEnvironmentListProps) {
  const gt = useGT();
  const { width } = useWindowDimensions();
  const [editing, setEditing] = useState(false);

  const orderedEnvironments = props.environments;
  const canReorder = orderedEnvironments.length > 1;
  const isEditing = editing && canReorder;
  // Phones always show single-column full-width horizontal cards; wide tablets/iPads use 2 horizontal columns.
  const columnCount = width >= 760 ? 2 : 1;
  const cardRows = chunkIntoRows(orderedEnvironments, columnCount);

  const availableCloudSection = (
    <AvailableCloudDevicesSection
      showcaseAvailableEnvironments={props.showcaseAvailableEnvironments}
      showcaseSignedIn={props.showcaseSignedIn}
      hasSavedDevices={orderedEnvironments.length > 0}
    />
  );

  return (
    <View collapsable={false} className="gap-6">
      {orderedEnvironments.length === 0 ? (
        <View
          collapsable={false}
          className="items-center gap-3 border-continuous bg-grouped-card px-6 py-9"
          style={{ borderRadius: MOBILE_SHAPE.group.ios }}
        >
          <View className="size-12 items-center justify-center rounded-[14px] border-continuous bg-subtle">
            <SymbolView
              name="desktopcomputer"
              size={22}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </View>
          <View className="items-center gap-1">
            <Text className="text-center text-base font-t3-semibold text-foreground">
              <T>No environments connected yet.</T>
            </Text>
            <Text className="text-center text-sm leading-normal text-foreground-muted">
              <T>
                Tap <Text className="font-t3-semibold text-foreground">+</Text> to add one.
              </T>
            </Text>
          </View>
        </View>
      ) : isEditing ? (
        <SettingsSection
          title={gt`Devices`}
          trailing={<Button label={gt`Done`} tone="text" onPress={() => setEditing(false)} />}
          footer={gt`Drag handles to reorder environments across lists and filters.`}
        >
          <ReorderableEnvironmentRows
            items={orderedEnvironments}
            getKey={(environment) => environment.environmentId}
            getLabel={(environment) => environment.environmentLabel}
            editing
            onDraggingChange={props.onDraggingChange}
            onReorder={(fromIndex, toIndex) =>
              props.onReorderEnvironments(
                orderedEnvironments.map((environment) => environment.environmentId),
                fromIndex,
                toIndex,
              )
            }
            renderRow={(environment, controls) => (
              <ReorderEnvironmentRow environment={environment} dragHandle={controls.dragHandle} />
            )}
          />
        </SettingsSection>
      ) : (
        <View collapsable={false} className="gap-2.5">
          <View className="flex-row items-center justify-between gap-3">
            <View className="min-w-0 flex-1 flex-row items-center gap-2 px-4">
              <Text textRole="footnote" className="shrink font-t3-medium text-foreground-muted">
                {gt`Devices`}
              </Text>
            </View>
            {canReorder ? (
              <View className="pr-2">
                <Button label={gt`Edit`} tone="text" onPress={() => setEditing(true)} />
              </View>
            ) : null}
          </View>

          <View collapsable={false} className="gap-2.5">
            {columnCount === 1
              ? orderedEnvironments.map((environment) => (
                  <EnvironmentHorizontalCard
                    key={environment.environmentId}
                    environment={environment}
                    onOpen={() => props.onOpenEnvironment(environment.environmentId)}
                    onReconnect={() => props.onReconnectEnvironment(environment.environmentId)}
                    onSetEnabled={(enabled) =>
                      props.onSetEnvironmentEnabled(environment.environmentId, enabled)
                    }
                    onSetPinned={(pinned) =>
                      props.onSetEnvironmentPinned(environment.environmentId, pinned)
                    }
                    onRemove={() => props.onRemoveEnvironment(environment.environmentId)}
                  />
                ))
              : cardRows.map((row) => {
                  const rowKey = row.map((environment) => environment.environmentId).join("|");
                  const spacerKeys = ["a"].slice(0, Math.max(0, columnCount - row.length));
                  return (
                    <View key={rowKey} className="flex-row gap-3">
                      {row.map((environment) => (
                        <View key={environment.environmentId} className="min-w-0 flex-1">
                          <EnvironmentHorizontalCard
                            environment={environment}
                            onOpen={() => props.onOpenEnvironment(environment.environmentId)}
                            onReconnect={() =>
                              props.onReconnectEnvironment(environment.environmentId)
                            }
                            onSetEnabled={(enabled) =>
                              props.onSetEnvironmentEnabled(environment.environmentId, enabled)
                            }
                            onSetPinned={(pinned) =>
                              props.onSetEnvironmentPinned(environment.environmentId, pinned)
                            }
                            onRemove={() => props.onRemoveEnvironment(environment.environmentId)}
                          />
                        </View>
                      ))}
                      {spacerKeys.map((slot) => (
                        <View
                          key={`spacer-${rowKey}-${slot}`}
                          className="flex-1"
                          pointerEvents="none"
                        />
                      ))}
                    </View>
                  );
                })}
          </View>

          <Text textRole="footnote" className="px-4 leading-relaxed text-foreground-muted">
            {gt`Tap a device for routes, hardware load, and settings. Long-press for quick actions.`}
          </Text>
        </View>
      )}

      {!isEditing ? availableCloudSection : null}
    </View>
  );
}

function HorizontalMetricGauge(props: {
  readonly label: string;
  readonly percent: number | null;
  readonly tone: MobileHostLoadTone;
}) {
  return (
    <View className="min-w-0 flex-1 gap-1.5">
      <View className="flex-row items-baseline justify-between gap-1">
        <Text
          className="text-[11px] leading-[13px] font-t3-medium text-foreground-muted"
          numberOfLines={1}
        >
          {props.label}
        </Text>
        <Text
          className={cn(
            "text-[12px] leading-[14px] font-t3-semibold tabular-nums",
            props.tone === "error"
              ? "text-danger-foreground/80"
              : props.tone === "warning"
                ? "text-warning-foreground/80"
                : props.percent === null
                  ? "text-foreground-muted"
                  : "text-foreground",
          )}
          numberOfLines={1}
        >
          {props.percent === null ? "--" : `${props.percent}%`}
        </Text>
      </View>
      <View className="h-[3.5px] w-full overflow-hidden rounded-full bg-subtle-strong">
        {props.percent !== null ? (
          <View
            className={cn(
              "h-full rounded-full",
              props.tone === "error"
                ? "bg-danger-foreground/65"
                : props.tone === "warning"
                  ? "bg-warning-foreground/65"
                  : "bg-foreground/75",
            )}
            style={{ width: `${Math.max(4, Math.min(100, props.percent))}%` }}
          />
        ) : null}
      </View>
    </View>
  );
}

function EnvironmentHorizontalCard(props: {
  readonly environment: ConnectedEnvironmentSummary;
  readonly onOpen: () => void;
  readonly onReconnect: () => void;
  readonly onSetEnabled: (enabled: boolean) => void;
  readonly onSetPinned: (pinned: boolean) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const lowPowerMode = useLowPowerModeEnabled();
  const { environment } = props;
  const {
    serverConfig,
    prRouting,
    diagnosis,
    unsupported,
    enabled,
    connected,
    canRetry,
    effectiveStatusState,
    hasConnectionFailure,
    freeze,
    routeSummary,
    prSuffix,
    statusText,
  } = useEnvironmentRowSummary(environment);

  const hostLoad = useMobileHostResources(environment.environmentId, connected);
  const overallTone = hostLoad?.overallTone ?? null;
  const isConnecting =
    enabled &&
    (environment.connectionState === "connecting" ||
      environment.connectionState === "reconnecting");
  const isErrorState = Boolean(diagnosis || hasConnectionFailure);

  const pillLabel =
    !enabled && !unsupported
      ? m(msg({ context: "environment is switched off" })`Off`)
      : connected
        ? gt`Online`
        : isConnecting
          ? gt`Connecting`
          : unsupported
            ? gt`Update`
            : isErrorState
              ? gt`Error`
              : gt`Offline`;

  const routeWithPr = routeSummary ? `${routeSummary}${prSuffix}` : prSuffix.replace(/^ · /, "");
  const cardSubtitle = freeze
    ? `${freeze.title} · ${freeze.description}`
    : diagnosis
      ? diagnosis.headline
      : hasConnectionFailure
        ? statusText
        : !enabled && !unsupported
          ? routeSummary
            ? `${routeSummary} · ${gt`Tap to enable`}`
            : gt`Tap to enable`
          : connected
            ? routeWithPr || gt`Connected`
            : routeSummary && statusText && statusText !== routeSummary
              ? `${routeSummary} · ${statusText}`
              : routeSummary || statusText;

  const contextMenuActions = [
    ...(!(unsupported && !canRetry)
      ? [
          {
            id: "toggle-enabled",
            title: enabled ? gt`Disable` : gt`Enable`,
            image: enabled ? "pause.circle" : "play.circle",
          },
        ]
      : []),
    ...(enabled
      ? [
          {
            id: "reconnect",
            title: gt`Reconnect`,
            image: "arrow.clockwise",
          },
        ]
      : []),
    {
      id: "pin",
      title: environment.isPinned ? gt`Unpin` : gt`Pin`,
      image: environment.isPinned ? "pin.slash" : "pin",
    },
    ...(prRouting.available
      ? [
          {
            id: "pr-routing",
            title: gt`Pull request routing`,
            image: PullRequestGlyph.pullRequest,
            subactions: PULL_REQUEST_ROUTING_OPTIONS.map((option) => ({
              id: `pr:${option.value}`,
              title: m(option.label),
              state: (prRouting.permission === option.value ? "on" : "off") as "on" | "off",
              attributes: prRouting.disabled ? { disabled: true } : undefined,
            })),
          },
        ]
      : []),
    {
      id: "remove",
      title: gt`Remove environment`,
      image: "trash",
      attributes: { destructive: true },
    },
  ];

  const cardRadius = Platform.OS === "ios" ? 20 : MOBILE_SHAPE.group.android;

  return (
    <Menu
      title={environment.environmentLabel}
      shouldOpenOnLongPress
      actions={contextMenuActions}
      onPressAction={({ nativeEvent }) => {
        const event = nativeEvent.event;
        if (event === "toggle-enabled") {
          props.onSetEnabled(!enabled);
        } else if (event === "reconnect") {
          props.onReconnect();
        } else if (event === "pin") {
          props.onSetPinned(!environment.isPinned);
        } else if (event === "remove") {
          props.onRemove();
        } else if (event.startsWith("pr:")) {
          const next = PULL_REQUEST_ROUTING_OPTIONS.find(
            (option) => `pr:${option.value}` === event,
          )?.value;
          if (next !== undefined) prRouting.setPermission(next);
        }
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Manage ${{ environment: environment.environmentLabel }}`}
        onPress={props.onOpen}
        className={cn(
          "border border-continuous bg-grouped-card px-3.5 py-3 active:opacity-80",
          isErrorState
            ? "border-danger-border/60"
            : freeze || overallTone === "error"
              ? "border-warning-foreground/30"
              : "border-border/45",
          !enabled && !unsupported && "opacity-70",
        )}
        style={
          Platform.OS === "ios"
            ? lowPowerMode
              ? { borderRadius: cardRadius }
              : {
                  borderRadius: cardRadius,
                  shadowColor: "#000000",
                  shadowOpacity: 0.04,
                  shadowRadius: 9,
                  shadowOffset: { width: 0, height: 2 },
                }
            : { borderRadius: cardRadius }
        }
      >
        <View className="flex-row items-center gap-3">
          <View className="size-10 shrink-0 items-center justify-center rounded-[12px] border-continuous bg-subtle">
            <EnvironmentMachineSymbol
              kind={resolveEnvironmentMachineKind(serverConfig)}
              size={19}
              tintColorClassName="accent-icon"
            />
          </View>

          <View className="min-w-0 flex-1 gap-0.5">
            <View className="flex-row items-center gap-1.5">
              <Text
                className="min-w-0 shrink text-[16px] leading-[20px] font-t3-semibold tracking-[-0.2px] text-foreground"
                numberOfLines={1}
              >
                {environment.environmentLabel}
              </Text>
              {environment.isPinned ? (
                <SymbolView
                  name="pin"
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
              ) : null}
            </View>
            {cardSubtitle ? (
              <Text
                className={cn(
                  "text-[12px] leading-[16px]",
                  freeze
                    ? "text-warning-foreground"
                    : isErrorState
                      ? "text-danger-foreground"
                      : "text-foreground-muted",
                )}
                numberOfLines={1}
              >
                {cardSubtitle}
              </Text>
            ) : null}
          </View>

          <View className="shrink-0 flex-row items-center gap-2">
            <View className="flex-row items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1">
              {isConnecting ? (
                <AppActivityIndicator size="small" colorClassName="accent-icon" />
              ) : (
                <View
                  className={cn(
                    "size-[6px] rounded-full",
                    statusDotClassName(effectiveStatusState, overallTone),
                  )}
                />
              )}
              <Text
                className={cn(
                  "text-[11px] leading-[13px] font-t3-medium",
                  isErrorState || overallTone === "error"
                    ? "text-danger-foreground"
                    : isConnecting || overallTone === "warning"
                      ? "text-warning-foreground"
                      : "text-foreground-muted",
                )}
                numberOfLines={1}
              >
                {pillLabel}
              </Text>
            </View>
            <SymbolView
              name="chevron.right"
              size={11}
              tintColorClassName="accent-chevron"
              type="monochrome"
              weight="semibold"
            />
          </View>
        </View>

        {connected ? (
          <View className="mt-2.5 flex-row items-center gap-3 border-t border-separator pt-2.5">
            <HorizontalMetricGauge
              label="CPU"
              percent={hostLoad?.cpuPercent ?? null}
              tone={hostLoad?.cpuTone ?? null}
            />
            <HorizontalMetricGauge
              label={gt`Mem`}
              percent={hostLoad?.memoryPercent ?? null}
              tone={hostLoad?.memoryTone ?? null}
            />
            <HorizontalMetricGauge
              label={gt`Disk`}
              percent={hostLoad?.diskPercent ?? null}
              tone={hostLoad?.diskTone ?? null}
            />
          </View>
        ) : null}
      </Pressable>
    </Menu>
  );
}

function ReorderEnvironmentRow(props: {
  readonly environment: ConnectedEnvironmentSummary;
  readonly dragHandle: ReactNode;
}) {
  const { environment } = props;
  const { serverConfig, diagnosis, effectiveStatusState, hasConnectionFailure, subtitle } =
    useEnvironmentRowSummary(environment);

  return (
    <View className="min-h-[58px] flex-row items-center gap-3 bg-grouped-card py-2.5 pl-4 pr-1">
      <View className="min-w-0 flex-1 flex-row items-center gap-3.5">
        <SettingsIconTile tone="neutral" statusState={effectiveStatusState}>
          <EnvironmentMachineSymbol
            kind={resolveEnvironmentMachineKind(serverConfig)}
            size={16}
            tintColorClassName="accent-icon"
          />
        </SettingsIconTile>

        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row items-center gap-1.5">
            <Text
              textRole="body"
              className="min-w-0 shrink font-t3-medium text-foreground"
              numberOfLines={1}
            >
              {environment.environmentLabel}
            </Text>
            {environment.isPinned ? (
              <SymbolView
                name="pin"
                size={11}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
              />
            ) : null}
          </View>
          {subtitle ? (
            <Text
              className={cn(
                "min-w-0 text-[13px]",
                diagnosis || hasConnectionFailure
                  ? "text-danger-foreground"
                  : "text-foreground-muted",
              )}
              numberOfLines={1}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
      </View>

      {props.dragHandle}
    </View>
  );
}

function AvailableCloudDevicesSection(props: {
  readonly showcaseAvailableEnvironments?: ReadonlyArray<RelayEnvironmentView>;
  readonly showcaseSignedIn?: boolean;
  readonly hasSavedDevices: boolean;
}) {
  if (props.showcaseSignedIn !== undefined) {
    return props.showcaseSignedIn ? <AvailableCloudDevicesContent {...props} /> : null;
  }
  if (!hasCloudPublicConfig()) return null;
  return <SignedInAvailableCloudDevices {...props} />;
}

function SignedInAvailableCloudDevices(props: {
  readonly showcaseAvailableEnvironments?: ReadonlyArray<RelayEnvironmentView>;
  readonly hasSavedDevices: boolean;
}) {
  const { isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  if (!isSignedIn) return null;
  return <AvailableCloudDevicesContent {...props} />;
}

function AvailableCloudDevicesContent(props: {
  readonly showcaseAvailableEnvironments?: ReadonlyArray<RelayEnvironmentView>;
  readonly hasSavedDevices: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const controller = useConnectionController();
  const available = props.showcaseAvailableEnvironments ?? controller.availableRelayEnvironments;
  const showError =
    Boolean(controller.relayDiscovery.error) && !controller.relayDiscovery.isRefreshing;

  if (available.length === 0 && !showError) {
    if (!props.hasSavedDevices && controller.relayDiscovery.isRefreshing) {
      return (
        <SettingsSection title="T4 Connect">
          <View className="items-center gap-3 p-6">
            <AppActivityIndicator colorClassName="accent-icon" />
            <Text className="text-center text-sm text-foreground-muted">
              <T>Loading linked cloud environments.</T>
            </Text>
          </View>
        </SettingsSection>
      );
    }
    return null;
  }

  return (
    <View collapsable={false} className="gap-4">
      {available.length > 0 ? (
        <SettingsSection title={gt`Available on T4 Connect`}>
          {available.map((entry, index) => {
            const presentation = availableCloudEnvironmentPresentation(
              {
                isStatusPending: entry.availability === "checking",
                status: entry.status,
                statusError: entry.error,
                statusErrorTraceId: entry.traceId,
              },
              m,
            );
            const displayLabel = entry.status?.descriptor?.label ?? entry.environment.label;
            const machine = resolveEnvironmentMachineKind(
              entry.status?.descriptor === undefined
                ? null
                : { environment: entry.status.descriptor },
            );
            const dotState =
              entry.status?.status === "online" ? "connected" : presentation.connectionState;
            return (
              <Fragment key={entry.environment.environmentId}>
                {index > 0 ? <ListDivider inset="tile" /> : null}
                <View className="min-h-[58px] flex-row items-center gap-3.5 bg-grouped-card px-4 py-2.5">
                  <SettingsIconTile tone="neutral" statusState={dotState}>
                    <EnvironmentMachineSymbol
                      kind={machine}
                      size={16}
                      tintColorClassName="accent-icon"
                    />
                  </SettingsIconTile>
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text
                      textRole="body"
                      className="font-t3-medium text-foreground"
                      numberOfLines={1}
                    >
                      {displayLabel}
                    </Text>
                    <Text
                      className={cn(
                        "text-[13px]",
                        presentation.connectionError
                          ? "text-danger-foreground"
                          : "text-foreground-muted",
                      )}
                      numberOfLines={1}
                    >
                      {presentation.statusText}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Add ${{ environment: displayLabel }}`}
                    disabled={presentation.connectionState === "unsupported"}
                    onPress={() => void controller.connectRelayEnvironment(entry.environment)}
                    className="rounded-full bg-primary/15 px-3.5 py-1.5 active:opacity-70 disabled:opacity-40"
                  >
                    <Text className="text-xs font-t3-semibold text-primary-text">
                      <T>Add</T>
                    </Text>
                  </Pressable>
                </View>
              </Fragment>
            );
          })}
        </SettingsSection>
      ) : null}

      {showError ? (
        <SettingsSection title="T4 Connect">
          <View className="gap-3 p-4">
            <Text className="text-sm font-t3-semibold text-foreground">
              {gt`Could not load ${{ product: "T4 Connect" }} environments`}
            </Text>
            <Text className="text-xs text-foreground-muted">{controller.relayDiscovery.error}</Text>
            <Button
              label={gt`Try again`}
              tone="secondary"
              onPress={() => void controller.refreshRelayEnvironments()}
            />
          </View>
        </SettingsSection>
      ) : null}
    </View>
  );
}
