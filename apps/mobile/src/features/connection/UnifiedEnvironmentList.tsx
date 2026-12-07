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
import { type EnvironmentId, resolveEnvironmentMachineKind } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { Fragment, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListDivider } from "../../components/ui/ListDivider";
import { Menu } from "../../components/ui/Menu";
import { SettingsIconTile } from "../../components/ui/SettingsIconTile";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { environmentCatalog } from "../../connection/catalog";
import { cn } from "../../lib/cn";
import { MOBILE_SHAPE } from "../../lib/designTokens";
import { environmentPresentations } from "../../state/presentation";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { availableCloudEnvironmentPresentation } from "../cloud/cloudEnvironmentPresentation";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { SettingsSection } from "../settings/components/SettingsSection";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { useConnectionDiagnosis } from "./ConnectionDiagnosisDetails";
import {
  PULL_REQUEST_ROUTING_OPTIONS,
  useEnvironmentPullRequestRouting,
} from "./PullRequestRoutingSettings";
import { ReorderableEnvironmentRows } from "./ReorderableEnvironmentRows";
import { environmentStatusText } from "./environmentStatusText";
import { type RelayEnvironmentView, useConnectionController } from "./useConnectionController";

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

export function UnifiedEnvironmentList(props: UnifiedEnvironmentListProps) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);

  const orderedEnvironments = props.environments;
  const canReorder = orderedEnvironments.length > 1;
  const isEditing = editing && canReorder;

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
      ) : (
        <SettingsSection
          title={gt`Devices`}
          trailing={
            canReorder ? (
              <Button
                label={isEditing ? gt`Done` : gt`Edit`}
                tone="text"
                onPress={() => setEditing((value) => !value)}
              />
            ) : undefined
          }
          footer={
            isEditing
              ? gt`Drag handles to reorder environments across lists and filters.`
              : gt`Tap a device to manage routes, PR routing, and services. Long-press for quick actions.`
          }
        >
          <ReorderableEnvironmentRows
            items={orderedEnvironments}
            getKey={(environment) => environment.environmentId}
            getLabel={(environment) => environment.environmentLabel}
            editing={isEditing}
            onDraggingChange={props.onDraggingChange}
            onReorder={(fromIndex, toIndex) =>
              props.onReorderEnvironments(
                orderedEnvironments.map((environment) => environment.environmentId),
                fromIndex,
                toIndex,
              )
            }
            renderRow={(environment, controls) => (
              <UnifiedDeviceRow
                environment={environment}
                editing={controls.editing}
                dragHandle={controls.dragHandle}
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
            )}
          />
        </SettingsSection>
      )}

      {!isEditing ? availableCloudSection : null}
    </View>
  );
}

function UnifiedDeviceRow(props: {
  readonly environment: ConnectedEnvironmentSummary;
  readonly editing: boolean;
  readonly dragHandle: ReactNode;
  readonly onOpen: () => void;
  readonly onReconnect: () => void;
  readonly onSetEnabled: (enabled: boolean) => void;
  readonly onSetPinned: (pinned: boolean) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environment } = props;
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
  const effectiveStatusState = enabled || unsupported ? environment.connectionState : "available";
  const hasConnectionFailure = enabled && environment.connectionError !== null;
  const freeze = enabled
    ? hostFreezeNotice(environment.environmentLabel, serverConfig?.lastEventLoopStall, m)
    : null;

  // Derive the live active transport label (LAN / Tailscale / T4 Connect / Direct) cleanly.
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
          ? routeSummary
            ? routeSummary
            : gt`Connected`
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

  const contextMenuActions = [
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

  const rowBody = (
    <View
      className={cn(
        "min-h-[60px] flex-row items-center gap-3 bg-grouped-card py-2.5",
        props.editing ? "pl-4 pr-1" : "px-4",
      )}
    >
      <Pressable
        disabled={props.editing}
        accessibilityRole={props.editing ? undefined : "button"}
        accessibilityLabel={
          props.editing ? undefined : gt`Manage ${{ environment: environment.environmentLabel }}`
        }
        onPress={props.editing ? undefined : props.onOpen}
        className="min-w-0 flex-1 flex-row items-center gap-3.5 active:opacity-70"
      >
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

          {freeze ? (
            <Text className="text-xs text-warning-foreground" numberOfLines={1}>
              {`${freeze.title}. ${freeze.description}`}
            </Text>
          ) : null}
        </View>
      </Pressable>

      {props.editing ? (
        props.dragHandle
      ) : (
        <View className="shrink-0 flex-row items-center gap-2.5">
          <ThemedSwitch
            accessibilityLabel={gt`Enable ${{ environment: environment.environmentLabel }}`}
            disabled={unsupported && !canRetry}
            onValueChange={props.onSetEnabled}
            value={enabled}
          />
          <Pressable
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            hitSlop={10}
            onPress={props.onOpen}
            className="items-center justify-center"
          >
            <SymbolView
              name="chevron.right"
              size={12}
              tintColorClassName="accent-chevron"
              type="monochrome"
              weight="semibold"
            />
          </Pressable>
        </View>
      )}
    </View>
  );

  if (props.editing) return rowBody;

  return (
    <Menu
      title={environment.environmentLabel}
      shouldOpenOnLongPress
      actions={contextMenuActions}
      onPressAction={({ nativeEvent }) => {
        const event = nativeEvent.event;
        if (event === "reconnect") {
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
      {rowBody}
    </Menu>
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
