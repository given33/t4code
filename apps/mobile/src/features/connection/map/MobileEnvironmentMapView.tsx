import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { part, plural, T, useGT } from "gt-react-native";
import { Fragment, useState } from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

import { EnvironmentMachineSymbol } from "../../../components/EnvironmentMachineSymbol";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { ListDivider } from "../../../components/ui/ListDivider";
import { SettingsIconTile } from "../../../components/ui/SettingsIconTile";
import { cn } from "../../../lib/cn";
import { MOBILE_SHAPE } from "../../../lib/designTokens";
import { useDeviceType } from "../../../native/native-layout-metrics";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";
import { ConnectionStatusDot } from "../ConnectionStatusDot";
import { LinkSeveralSheet } from "../LinkSeveralEnvironments";
import {
  peerEdgesForHost,
  type MobileEnvironmentMapModel,
  type MobileMapHostNode,
  type MobileMapOfferedHost,
  type MobileMapPeerEdge,
  type MobileMapRoute,
} from "./mobileEnvironmentsMap.logic";
import { useMobileEnvironmentMap } from "./useMobileEnvironmentMap";

const WIDE_BREAKPOINT = 600;
const SIDE_BY_SIDE_BREAKPOINT = 1040;

interface AppleMapPalette {
  readonly green: string;
  readonly greenSoft: string;
  readonly blue: string;
  readonly blueSoft: string;
  readonly indigo: string;
  readonly indigoSoft: string;
  readonly orange: string;
  readonly orangeSoft: string;
  readonly red: string;
  readonly redSoft: string;
  readonly spine: string;
  readonly mutedWire: string;
  readonly pillSurface: string;
  readonly pillBorder: string;
  readonly selectedBg: string;
  readonly selectedBorder: string;
  readonly cardBorder: string;
}

function useAppleMapPalette(): AppleMapPalette {
  const { themeAppearance } = useAppearancePreferences();
  const dark = themeAppearance === "dark";
  return {
    // Official Apple HIG system semantic colors (light / dark).
    green: dark ? "#30D158" : "#34C759",
    greenSoft: dark ? "rgba(48, 209, 88, 0.14)" : "rgba(52, 199, 89, 0.12)",
    blue: dark ? "#0A84FF" : "#007AFF",
    blueSoft: dark ? "rgba(10, 132, 255, 0.14)" : "rgba(0, 122, 255, 0.10)",
    indigo: dark ? "#5E5CE6" : "#5856D6",
    indigoSoft: dark ? "rgba(94, 92, 230, 0.16)" : "rgba(88, 86, 214, 0.11)",
    orange: dark ? "#FF9F0A" : "#FF9500",
    orangeSoft: dark ? "rgba(255, 159, 10, 0.16)" : "rgba(255, 149, 0, 0.12)",
    red: dark ? "#FF453A" : "#FF3B30",
    redSoft: dark ? "rgba(255, 69, 58, 0.16)" : "rgba(255, 59, 48, 0.11)",
    spine: dark ? "rgba(255, 255, 255, 0.14)" : "rgba(60, 60, 67, 0.16)",
    mutedWire: dark ? "rgba(255, 255, 255, 0.22)" : "rgba(60, 60, 67, 0.22)",
    pillSurface: dark ? "#1C1C1E" : "#FFFFFF",
    pillBorder: dark ? "rgba(255, 255, 255, 0.12)" : "rgba(60, 60, 67, 0.12)",
    selectedBg: dark ? "rgba(10, 132, 255, 0.10)" : "rgba(0, 122, 255, 0.06)",
    selectedBorder: dark ? "rgba(10, 132, 255, 0.55)" : "rgba(0, 122, 255, 0.45)",
    cardBorder: dark ? "rgba(255, 255, 255, 0.08)" : "rgba(60, 60, 67, 0.09)",
  };
}

function routeColor(
  route: MobileMapRoute | null,
  host: MobileMapHostNode,
  palette: AppleMapPalette,
): string {
  if (!host.enabled) return palette.mutedWire;
  if (host.phase === "connecting" || host.phase === "reconnecting") return palette.orange;
  if (host.phase !== "connected") return palette.red;
  if (route?.kind === "lan" || route?.kind === "tailnet" || route?.kind === "vpn") {
    return palette.blue;
  }
  return palette.green;
}

function routeBadgeTokens(
  route: MobileMapRoute | null,
  host: MobileMapHostNode,
  palette: AppleMapPalette,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly color: string; readonly bg: string } {
  if (!host.enabled) {
    return {
      label: gt({ context: "environment is switched off" })`Off`,
      color: palette.mutedWire,
      bg: "transparent",
    };
  }
  if (host.phase === "connecting" || host.phase === "reconnecting") {
    return { label: gt`Connecting`, color: palette.orange, bg: palette.orangeSoft };
  }
  if (host.phase !== "connected") {
    return { label: gt`Offline`, color: palette.red, bg: palette.redSoft };
  }
  const isDirectLocal = route?.kind === "lan" || route?.kind === "tailnet" || route?.kind === "vpn";
  return {
    label: route?.label ?? (host.isRelayManaged ? "T4 Connect" : gt`Direct`),
    color: isDirectLocal ? palette.blue : palette.green,
    bg: isDirectLocal ? palette.blueSoft : palette.greenSoft,
  };
}

function peerEdgeColor(edge: MobileMapPeerEdge, palette: AppleMapPalette): string {
  if (edge.health.kind === "expired" || edge.health.kind === "failing") return palette.red;
  if (edge.health.kind === "unreachable" || edge.health.expiresInDays !== null) {
    return palette.orange;
  }
  return palette.indigo;
}

function peerEdgeSoftBg(edge: MobileMapPeerEdge, palette: AppleMapPalette): string {
  if (edge.health.kind === "expired" || edge.health.kind === "failing") return palette.redSoft;
  if (edge.health.kind === "unreachable" || edge.health.expiresInDays !== null) {
    return palette.orangeSoft;
  }
  return palette.indigoSoft;
}

function accessDisplayLabel(
  access: AuthMcpClientAccess | null,
  gt: ReturnType<typeof useGT>,
): string {
  switch (access) {
    case "full-access":
      return gt`Full access`;
    case "auto":
      return gt`Auto`;
    case "auto-accept-edits":
      return gt`Auto-accept edits`;
    case "approval-required":
      return gt`Ask before acting`;
    case "read-only":
    default:
      return gt`Read only`;
  }
}

function peerHealthSummary(edge: MobileMapPeerEdge, gt: ReturnType<typeof useGT>): string | null {
  if (edge.health.kind === "expired") return gt`Expired`;
  if (edge.health.kind === "failing") return gt`Failing`;
  if (edge.health.kind === "unreachable") return gt`Unreachable`;
  if (edge.health.expiresInDays !== null) {
    return gt`${plural(
      { count: edge.health.expiresInDays },
      {
        one: part`Expires in ${{ count: edge.health.expiresInDays }}d`,
        other: part`Expires in ${{ count: edge.health.expiresInDays }}d`,
      },
    )}`;
  }
  return null;
}

export function MobileEnvironmentMapView(props: {
  readonly onOpenEnvironment: (environmentId: EnvironmentId) => void;
  readonly onReconnectEnvironment: (environmentId: EnvironmentId) => void;
  readonly onAddEnvironment: () => void;
  readonly bottomInset: number;
}) {
  const gt = useGT();
  const { width: windowWidth } = useWindowDimensions();
  const deviceType = useDeviceType();
  const palette = useAppleMapPalette();
  const { model, connectOffered } = useMobileEnvironmentMap();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const [selectedId, setSelectedId] = useState<EnvironmentId | null>(null);
  const [filterMode, setFilterMode] = useState<"all" | "linked">("all");
  const [linkingHostId, setLinkingHostId] = useState<EnvironmentId | null>(null);

  const containerWidth = measuredWidth > 0 ? measuredWidth : windowWidth;
  const isWide = containerWidth >= WIDE_BREAKPOINT;
  const isTablet = deviceType !== "phone" || isWide;
  const clientTitle =
    Platform.OS === "ios"
      ? isTablet
        ? gt`This iPad`
        : gt`This iPhone`
      : isTablet
        ? gt`This tablet`
        : gt`This phone`;

  const visibleHosts =
    filterMode === "linked" ? model.hosts.filter((host) => host.peerCount > 0) : model.hosts;

  const effectiveSelectedId =
    selectedId !== null && model.hosts.some((host) => host.environmentId === selectedId)
      ? selectedId
      : (visibleHosts[0]?.environmentId ?? model.hosts[0]?.environmentId ?? null);

  const selectedHost =
    model.hosts.find((host) => host.environmentId === effectiveSelectedId) ?? null;

  if (model.hosts.length === 0 && model.offered.length === 0) {
    return (
      <View
        className="mx-4 items-center gap-3 border-continuous bg-grouped-card px-6 py-10"
        style={{ borderRadius: MOBILE_SHAPE.group.ios }}
      >
        <View className="size-12 items-center justify-center rounded-[14px] border-continuous bg-subtle">
          <SymbolView
            name="point.3.connected.trianglepath.dotted"
            size={22}
            tintColorClassName="accent-icon-muted"
            type="monochrome"
          />
        </View>
        <View className="items-center gap-1">
          <Text className="text-center text-base font-t3-semibold text-foreground">
            <T>No machines on the map yet</T>
          </Text>
          <Text className="text-center text-sm leading-relaxed text-foreground-muted">
            <T>Add an environment to see its routes and machine-to-machine links here.</T>
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={props.onAddEnvironment}
          className="mt-1 rounded-full bg-primary px-4 py-2 active:opacity-75"
        >
          <Text className="text-xs font-t3-semibold text-primary-foreground">
            <T>Add environment</T>
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View
      onLayout={(event) => {
        const nextWidth = Math.round(event.nativeEvent.layout.width);
        if (nextWidth > 0 && nextWidth !== measuredWidth) {
          setMeasuredWidth(nextWidth);
        }
      }}
    >
      {isWide ? (
        <WideSplitMapLayout
          model={model}
          containerWidth={containerWidth}
          isTablet={isTablet}
          clientTitle={clientTitle}
          palette={palette}
          selectedHost={selectedHost}
          onSelectHost={setSelectedId}
          onConnectOffered={connectOffered}
          onOpenEnvironment={props.onOpenEnvironment}
          onReconnectEnvironment={props.onReconnectEnvironment}
          onStartLink={(id) => setLinkingHostId(id)}
          bottomInset={props.bottomInset}
        />
      ) : (
        <NarrowVerticalMapLayout
          model={model}
          visibleHosts={visibleHosts}
          filterMode={filterMode}
          onChangeFilter={setFilterMode}
          clientTitle={clientTitle}
          palette={palette}
          selectedHost={selectedHost}
          onSelectHost={setSelectedId}
          onConnectOffered={connectOffered}
          onOpenEnvironment={props.onOpenEnvironment}
          onReconnectEnvironment={props.onReconnectEnvironment}
          onStartLink={(id) => setLinkingHostId(id)}
          bottomInset={props.bottomInset}
        />
      )}

      {linkingHostId !== null ? (
        <LinkSeveralSheet environmentId={linkingHostId} onClose={() => setLinkingHostId(null)} />
      ) : null}
    </View>
  );
}

function NarrowVerticalMapLayout({
  model,
  visibleHosts,
  filterMode,
  onChangeFilter,
  clientTitle,
  palette,
  selectedHost,
  onSelectHost,
  onConnectOffered,
  onOpenEnvironment,
  onReconnectEnvironment,
  onStartLink,
  bottomInset,
}: {
  readonly model: MobileEnvironmentMapModel;
  readonly visibleHosts: ReadonlyArray<MobileMapHostNode>;
  readonly filterMode: "all" | "linked";
  readonly onChangeFilter: (mode: "all" | "linked") => void;
  readonly clientTitle: string;
  readonly palette: AppleMapPalette;
  readonly selectedHost: MobileMapHostNode | null;
  readonly onSelectHost: (id: EnvironmentId) => void;
  readonly onConnectOffered: (id: EnvironmentId) => void;
  readonly onOpenEnvironment: (id: EnvironmentId) => void;
  readonly onReconnectEnvironment: (id: EnvironmentId) => void;
  readonly onStartLink: (id: EnvironmentId) => void;
  readonly bottomInset: number;
}) {
  const gt = useGT();
  const [stageWidth, setStageWidth] = useState(0);
  const [bodyHeight, setBodyHeight] = useState(0);
  const [cardMidY, setCardMidY] = useState<Readonly<Record<string, number>>>({});

  const spineLeftWidth = 22;
  const topGap = 16;

  const onCardLayout = (id: string, event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    const mid = Math.round(y + height / 2);
    setCardMidY((current) => (current[id] === mid ? current : { ...current, [id]: mid }));
  };

  const trunkCenterX = stageWidth > 0 ? Math.round(stageWidth / 2) : 160;
  const svgHeight = Math.max(1, bodyHeight + topGap);
  const lastHostId = visibleHosts[visibleHosts.length - 1]?.environmentId;
  const lastHostY = lastHostId ? (cardMidY[lastHostId] ?? 0) + topGap : 0;

  return (
    <View className="gap-4 px-4" style={{ paddingBottom: bottomInset }}>
      {/* Calm Summary + Optional Linked Filter */}
      <View className="flex-row items-center justify-between gap-2 px-1">
        <Text
          className="min-w-0 flex-1 text-xs font-t3-medium text-foreground-muted"
          numberOfLines={1}
        >
          {gt`${{ online: model.onlineCount }} online · ${{ links: model.peerLinkCount }} peer links`}
        </Text>
        {model.peerLinkCount > 0 ? (
          <View className="flex-row items-center gap-1 rounded-full bg-subtle p-0.5">
            {(
              [
                ["all", gt`All`],
                ["linked", gt`Linked`],
              ] as const
            ).map(([mode, label]) => {
              const active = filterMode === mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => onChangeFilter(mode)}
                  className={cn(
                    "rounded-full px-2.5 py-1 active:opacity-75",
                    active && "bg-grouped-card",
                  )}
                >
                  <Text
                    className={cn(
                      "text-2xs font-t3-medium",
                      active ? "text-foreground" : "text-foreground-muted",
                    )}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>

      {/* Apple-style Calm Hub-and-Spoke Stage */}
      <View
        className="overflow-hidden border-continuous bg-grouped-card px-4 py-4"
        style={{ borderRadius: MOBILE_SHAPE.group.ios }}
        onLayout={(event) => {
          const innerWidth = Math.max(0, Math.round(event.nativeEvent.layout.width - 32));
          if (innerWidth !== stageWidth) setStageWidth(innerWidth);
        }}
      >
        {/* Client Hub Pill */}
        <View className="items-center">
          <View className="flex-row items-center gap-2 rounded-full border border-border/60 bg-subtle px-3.5 py-2">
            <SymbolView
              name="iphone"
              size={14}
              tintColorClassName="accent-foreground"
              type="monochrome"
              weight="medium"
            />
            <Text className="text-sm font-t3-semibold text-foreground">{clientTitle}</Text>
          </View>
        </View>

        {/* Clean Curved Spine + Full-Width Device Cards */}
        {visibleHosts.length === 0 ? (
          <View className="mt-5 items-center py-4">
            <Text className="text-xs text-foreground-muted">
              <T>No peer-linked machines yet.</T>
            </Text>
          </View>
        ) : (
          <View
            className="relative"
            style={{ marginTop: topGap, paddingLeft: spineLeftWidth }}
            onLayout={(event) => {
              const nextHeight = Math.round(event.nativeEvent.layout.height);
              if (nextHeight !== bodyHeight) setBodyHeight(nextHeight);
            }}
          >
            {stageWidth > 0 && bodyHeight > 0 ? (
              <Svg
                pointerEvents="none"
                width={stageWidth}
                height={svgHeight}
                style={{ position: "absolute", top: -topGap, left: 0 }}
              >
                {lastHostY > topGap ? (
                  <Path
                    d={`M ${trunkCenterX} 0 L ${trunkCenterX} 5 Q ${trunkCenterX} 11 ${Math.max(17, trunkCenterX - 6)} 11 L 15 11 Q 8 11 8 18 L 8 ${lastHostY - 7}`}
                    fill="none"
                    stroke={palette.spine}
                    strokeWidth={1.5}
                    strokeLinecap="round"
                  />
                ) : null}

                {visibleHosts.map((host) => {
                  const mid = cardMidY[host.environmentId];
                  if (mid === undefined) return null;
                  const y = mid + topGap;
                  const wireColor = routeColor(host.primaryRoute, host, palette);
                  const isSelected = selectedHost?.environmentId === host.environmentId;
                  const dashed = !host.enabled || host.phase !== "connected";
                  return (
                    <Path
                      key={`branch:${host.environmentId}`}
                      d={`M 8 ${y - 7} Q 8 ${y} 15 ${y} L ${spineLeftWidth} ${y}`}
                      fill="none"
                      stroke={wireColor}
                      strokeWidth={isSelected ? 2 : 1.5}
                      strokeLinecap="round"
                      strokeDasharray={dashed ? "3 3" : undefined}
                    />
                  );
                })}

                {visibleHosts.map((host) => {
                  const mid = cardMidY[host.environmentId];
                  if (mid === undefined) return null;
                  const y = mid + topGap;
                  const wireColor = routeColor(host.primaryRoute, host, palette);
                  return (
                    <Circle
                      key={`dot:${host.environmentId}`}
                      cx={8}
                      cy={y - 7}
                      r={selectedHost?.environmentId === host.environmentId ? 2.8 : 2.2}
                      fill={wireColor}
                    />
                  );
                })}
              </Svg>
            ) : null}

            <View className="gap-2.5">
              {visibleHosts.map((host) => {
                const isSelected = selectedHost?.environmentId === host.environmentId;
                const peerEdges = peerEdgesForHost(model.peerEdges, host.environmentId);
                return (
                  <View
                    key={host.environmentId}
                    onLayout={(event) => onCardLayout(host.environmentId, event)}
                  >
                    <HostTopologyCard
                      host={host}
                      peerEdges={peerEdges}
                      selected={isSelected}
                      palette={palette}
                      onPress={() => onSelectHost(host.environmentId)}
                    />
                  </View>
                );
              })}
            </View>
          </View>
        )}

        {/* Offered (Unadded) Cloud Devices */}
        {model.offered.length > 0 && filterMode === "all" ? (
          <View className="mt-4 gap-2 border-t border-border/50 pt-3.5">
            <Text className="px-1 text-2xs font-t3-medium text-foreground-muted">
              <T>Available on T4 Connect</T>
            </Text>
            {model.offered.map((offered) => (
              <OfferedHostRow
                key={offered.environmentId}
                offered={offered}
                onConnect={() => onConnectOffered(offered.environmentId)}
              />
            ))}
          </View>
        ) : null}

        <MapLegend palette={palette} compact />
      </View>

      {/* Focused Apple-Grouped Inspector Card */}
      {selectedHost !== null ? (
        <HostInspectorCard
          host={selectedHost}
          peerEdges={peerEdgesForHost(model.peerEdges, selectedHost.environmentId)}
          palette={palette}
          onOpenEnvironment={() => onOpenEnvironment(selectedHost.environmentId)}
          onReconnect={() => onReconnectEnvironment(selectedHost.environmentId)}
          onStartLink={() => onStartLink(selectedHost.environmentId)}
        />
      ) : null}
    </View>
  );
}

function WideSplitMapLayout({
  model,
  containerWidth,
  isTablet,
  clientTitle,
  palette,
  selectedHost,
  onSelectHost,
  onConnectOffered,
  onOpenEnvironment,
  onReconnectEnvironment,
  onStartLink,
  bottomInset,
}: {
  readonly model: MobileEnvironmentMapModel;
  readonly containerWidth: number;
  readonly isTablet: boolean;
  readonly clientTitle: string;
  readonly palette: AppleMapPalette;
  readonly selectedHost: MobileMapHostNode | null;
  readonly onSelectHost: (id: EnvironmentId) => void;
  readonly onConnectOffered: (id: EnvironmentId) => void;
  readonly onOpenEnvironment: (id: EnvironmentId) => void;
  readonly onReconnectEnvironment: (id: EnvironmentId) => void;
  readonly onStartLink: (id: EnvironmentId) => void;
  readonly bottomInset: number;
}) {
  const gt = useGT();
  const [viewportWidth, setViewportWidth] = useState(0);

  const sideBySide = containerWidth >= SIDE_BY_SIDE_BREAKPOINT;

  const clientW = 136;
  const clientH = 56;
  const clientX = 20;
  const hostX = 248;
  const hostW = 208;
  const hostH = 66;
  const rowStep = 82;
  const topPad = 36;

  const totalRows = model.hosts.length + model.offered.length;
  const canvasHeight = Math.max(220, topPad + Math.max(1, totalRows) * rowStep + 16);
  const clientY = Math.max(
    topPad,
    Math.round(topPad + ((Math.max(1, totalRows) - 1) * rowStep + hostH) / 2 - clientH / 2),
  );
  const clientCenterY = clientY + clientH / 2;

  const internalPeers = model.peerEdges.filter((edge) => edge.internal);
  const maxLane = internalPeers.reduce((acc, edge) => Math.max(acc, edge.laneIndex), -1);
  const peerBaseReach = 68;
  const peerLaneStep = 50;
  const peerAreaWidth = internalPeers.length > 0 ? 150 + Math.max(0, maxLane) * peerLaneStep : 24;
  const canvasWidth = hostX + hostW + peerAreaWidth;

  const estimatedViewportW = Math.max(320, sideBySide ? containerWidth - 360 : containerWidth - 32);
  const effectiveViewportW = viewportWidth > 0 ? viewportWidth : estimatedViewportW;
  const zoom = Math.min(1, Math.max(0.62, (effectiveViewportW - 12) / canvasWidth));
  const scaledW = Math.round(canvasWidth * zoom);
  const scaledH = Math.round(canvasHeight * zoom);
  const needsHorizontalScroll = scaledW > effectiveViewportW + 2;
  const maxStageHeight = sideBySide ? 540 : 420;
  const needsVerticalScroll = scaledH > maxStageHeight;

  const hostIndexById = new Map(model.hosts.map((host, index) => [host.environmentId, index]));

  const canvasStage = (
    <View style={{ width: scaledW, height: scaledH, overflow: "hidden" }}>
      <View
        style={{
          position: "absolute",
          width: canvasWidth,
          height: canvasHeight,
          left: (scaledW - canvasWidth) / 2,
          top: (scaledH - canvasHeight) / 2,
          transform: [{ scale: zoom }],
        }}
      >
        {/* Subtle Column Headers */}
        <Text
          className="text-2xs font-t3-medium text-foreground-muted"
          style={{ position: "absolute", top: 12, left: clientX }}
        >
          <T>This client</T>
        </Text>
        <Text
          className="text-2xs font-t3-medium text-foreground-muted"
          style={{ position: "absolute", top: 12, left: hostX }}
        >
          <T>Devices</T>
        </Text>
        {internalPeers.length > 0 ? (
          <Text
            className="text-2xs font-t3-medium text-foreground-muted"
            style={{ position: "absolute", top: 12, left: hostX + hostW + 16 }}
          >
            <T>Peer links</T>
          </Text>
        ) : null}

        {/* Smooth Apple Hairline Curves */}
        <Svg
          pointerEvents="none"
          width={canvasWidth}
          height={canvasHeight}
          style={{ position: "absolute", top: 0, left: 0 }}
        >
          {model.hosts.map((host, index) => {
            const targetY = topPad + index * rowStep + hostH / 2;
            const startX = clientX + clientW;
            const midX = (startX + hostX) / 2;
            const wireColor = routeColor(host.primaryRoute, host, palette);
            const isSelected = selectedHost?.environmentId === host.environmentId;
            const dashed = !host.enabled || host.phase !== "connected";
            return (
              <Path
                key={`route:${host.environmentId}`}
                d={`M ${startX} ${clientCenterY} C ${midX} ${clientCenterY}, ${midX} ${targetY}, ${hostX} ${targetY}`}
                fill="none"
                stroke={wireColor}
                strokeWidth={isSelected ? 2.2 : 1.5}
                strokeOpacity={isSelected ? 0.95 : 0.65}
                strokeLinecap="round"
                strokeDasharray={dashed ? "4 4" : undefined}
              />
            );
          })}

          {model.offered.map((offered, index) => {
            const rowIndex = model.hosts.length + index;
            const targetY = topPad + rowIndex * rowStep + hostH / 2;
            const startX = clientX + clientW;
            const midX = (startX + hostX) / 2;
            return (
              <Path
                key={`offered:${offered.environmentId}`}
                d={`M ${startX} ${clientCenterY} C ${midX} ${clientCenterY}, ${midX} ${targetY}, ${hostX} ${targetY}`}
                fill="none"
                stroke={palette.mutedWire}
                strokeWidth={1.25}
                strokeDasharray="4 4"
              />
            );
          })}

          {internalPeers.map((edge) => {
            const fromIdx = hostIndexById.get(edge.fromId);
            const toIdx = hostIndexById.get(edge.toId);
            if (fromIdx === undefined || toIdx === undefined) return null;
            const y1 = topPad + fromIdx * rowStep + hostH / 2 + (edge.laneIndex % 2 === 0 ? -4 : 4);
            const y2 = topPad + toIdx * rowStep + hostH / 2 + (edge.laneIndex % 2 === 0 ? -4 : 4);
            const startX = hostX + hostW;
            const ctrlX = startX + peerBaseReach + edge.laneIndex * peerLaneStep;
            const stroke = peerEdgeColor(edge, palette);
            const focused =
              selectedHost === null ||
              selectedHost.environmentId === edge.fromId ||
              selectedHost.environmentId === edge.toId;
            return (
              <Path
                key={`arc:${edge.id}`}
                d={`M ${startX} ${y1} C ${ctrlX} ${y1}, ${ctrlX} ${y2}, ${startX} ${y2}`}
                fill="none"
                stroke={stroke}
                strokeWidth={focused ? 2 : 1.3}
                strokeOpacity={focused ? 0.85 : 0.3}
                strokeLinecap="round"
                strokeDasharray={edge.needsAttention ? "4 4" : undefined}
              />
            );
          })}

          {internalPeers.map((edge) => {
            const fromIdx = hostIndexById.get(edge.fromId);
            const toIdx = hostIndexById.get(edge.toId);
            if (fromIdx === undefined || toIdx === undefined) return null;
            const y1 = topPad + fromIdx * rowStep + hostH / 2 + (edge.laneIndex % 2 === 0 ? -4 : 4);
            const y2 = topPad + toIdx * rowStep + hostH / 2 + (edge.laneIndex % 2 === 0 ? -4 : 4);
            const startX = hostX + hostW;
            const stroke = peerEdgeColor(edge, palette);
            return (
              <Fragment key={`arcdots:${edge.id}`}>
                <Circle cx={startX + 1} cy={y1} r={2.8} fill={stroke} />
                <Circle cx={startX + 1} cy={y2} r={2.8} fill={stroke} />
              </Fragment>
            );
          })}
        </Svg>

        {/* Client Root Node */}
        <View
          className="flex-row items-center gap-2.5 rounded-2xl border border-border/60 bg-subtle px-3"
          style={{
            position: "absolute",
            left: clientX,
            top: clientY,
            width: clientW,
            height: clientH,
          }}
        >
          <SymbolView
            name={isTablet ? "ipad" : "iphone"}
            size={18}
            tintColorClassName="accent-foreground"
            type="monochrome"
            weight="medium"
          />
          <View className="min-w-0 flex-1">
            <Text className="text-sm font-t3-semibold text-foreground" numberOfLines={1}>
              {clientTitle}
            </Text>
            <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
              {gt`${{ online: model.onlineCount }} online`}
            </Text>
          </View>
        </View>

        {/* Subtle Transport Pills along Bézier Curves */}
        {model.hosts.map((host, index) => {
          const startX = clientX + clientW;
          const midX = (startX + hostX) / 2;
          const targetY = topPad + index * rowStep + hostH / 2;
          const t = 0.62;
          const u = 1 - t;
          const pillX =
            u * u * u * startX + 3 * u * u * t * midX + 3 * u * t * t * midX + t * t * t * hostX;
          const pillY =
            (u * u * u + 3 * u * u * t) * clientCenterY + (3 * u * t * t + t * t * t) * targetY;
          const badge = routeBadgeTokens(host.primaryRoute, host, palette, gt);
          return (
            <View
              key={`rpill:${host.environmentId}`}
              pointerEvents="none"
              className="flex-row items-center gap-1 rounded-full border px-2 py-0.5"
              style={{
                position: "absolute",
                left: Math.max(startX + 6, Math.min(hostX - 80, pillX - 38)),
                top: pillY - 10,
                backgroundColor: palette.pillSurface,
                borderColor: palette.pillBorder,
              }}
            >
              <View className="size-1.5 rounded-full" style={{ backgroundColor: badge.color }} />
              <Text className="text-2xs font-t3-medium text-foreground-muted" numberOfLines={1}>
                {badge.label}
              </Text>
            </View>
          );
        })}

        {/* Peer Link Pills on Arcs */}
        {internalPeers.map((edge) => {
          const fromIdx = hostIndexById.get(edge.fromId);
          const toIdx = hostIndexById.get(edge.toId);
          if (fromIdx === undefined || toIdx === undefined) return null;
          const y1 = topPad + fromIdx * rowStep + hostH / 2;
          const y2 = topPad + toIdx * rowStep + hostH / 2;
          const midY = (y1 + y2) / 2;
          const arcApexX = hostX + hostW + (peerBaseReach + edge.laneIndex * peerLaneStep) * 0.75;
          const stroke = peerEdgeColor(edge, palette);
          const healthText = peerHealthSummary(edge, gt);
          const pillText = `${edge.bidirectional ? "⇄" : "→"} ${healthText ?? accessDisplayLabel(edge.access, gt)}`;
          return (
            <View
              key={`ppill:${edge.id}`}
              pointerEvents="none"
              className="rounded-full border px-2 py-0.5"
              style={{
                position: "absolute",
                left: Math.max(hostX + hostW + 8, Math.min(canvasWidth - 96, arcApexX - 34)),
                top: midY - 10,
                backgroundColor: palette.pillSurface,
                borderColor: palette.pillBorder,
              }}
            >
              <Text className="text-2xs font-t3-medium" style={{ color: stroke }} numberOfLines={1}>
                {pillText}
              </Text>
            </View>
          );
        })}

        {/* Device Nodes */}
        {model.hosts.map((host, index) => {
          const y = topPad + index * rowStep;
          const isSelected = selectedHost?.environmentId === host.environmentId;
          return (
            <Pressable
              key={host.environmentId}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              onPress={() => onSelectHost(host.environmentId)}
              className="flex-row items-center gap-2.5 rounded-2xl border px-3 py-2 active:opacity-80"
              style={{
                position: "absolute",
                left: hostX,
                top: y,
                width: hostW,
                height: hostH,
                backgroundColor: isSelected ? palette.selectedBg : palette.pillSurface,
                borderColor: isSelected ? palette.selectedBorder : palette.cardBorder,
              }}
            >
              <SettingsIconTile
                tone="neutral"
                statusState={host.enabled ? host.phase : "available"}
              >
                <EnvironmentMachineSymbol
                  kind={host.machine}
                  size={15}
                  tintColorClassName="accent-foreground"
                />
              </SettingsIconTile>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-semibold text-foreground" numberOfLines={1}>
                  {host.label}
                </Text>
                <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
                  {host.peerCount > 0
                    ? gt`${{ routes: host.routes.length }} routes · ${{ peers: host.peerCount }} links`
                    : (host.primaryRoute?.label ??
                      (host.isRelayManaged ? "T4 Connect" : gt`Direct`))}
                </Text>
              </View>
            </Pressable>
          );
        })}

        {/* Offered Cloud Nodes */}
        {model.offered.map((offered, index) => {
          const rowIndex = model.hosts.length + index;
          const y = topPad + rowIndex * rowStep;
          return (
            <Pressable
              key={offered.environmentId}
              accessibilityRole="button"
              onPress={() => onConnectOffered(offered.environmentId)}
              className="flex-row items-center gap-2.5 rounded-2xl border border-dashed border-border bg-subtle/60 px-3 py-2 active:opacity-75"
              style={{
                position: "absolute",
                left: hostX,
                top: y,
                width: hostW,
                height: hostH,
              }}
            >
              <SettingsIconTile tone="neutral">
                <EnvironmentMachineSymbol
                  kind={offered.machine}
                  size={15}
                  tintColorClassName="accent-foreground-muted"
                />
              </SettingsIconTile>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-sm font-t3-medium text-foreground-muted" numberOfLines={1}>
                  {offered.label}
                </Text>
                <Text className="text-2xs font-t3-medium text-primary-text" numberOfLines={1}>
                  <T>T4 Connect · Tap to add</T>
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  return (
    <View
      className={cn(sideBySide ? "flex-row items-start gap-4 px-5" : "gap-3 px-4")}
      style={{ paddingBottom: bottomInset }}
    >
      <View
        className={cn(
          "overflow-hidden border-continuous bg-grouped-card",
          sideBySide && "min-w-0 flex-1",
        )}
        style={{ borderRadius: MOBILE_SHAPE.group.ios }}
        onLayout={(event) => {
          const nextW = Math.round(event.nativeEvent.layout.width);
          if (nextW > 0 && nextW !== viewportWidth) {
            setViewportWidth(nextW);
          }
        }}
      >
        {needsHorizontalScroll ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}
          >
            {needsVerticalScroll ? (
              <ScrollView
                showsVerticalScrollIndicator={false}
                style={{ maxHeight: maxStageHeight }}
              >
                {canvasStage}
              </ScrollView>
            ) : (
              canvasStage
            )}
          </ScrollView>
        ) : needsVerticalScroll ? (
          <ScrollView
            showsVerticalScrollIndicator={false}
            style={{ maxHeight: maxStageHeight }}
            contentContainerStyle={{ alignItems: "center" }}
          >
            {canvasStage}
          </ScrollView>
        ) : (
          <View className="items-center">{canvasStage}</View>
        )}

        <View className="border-t border-border/50 px-4 py-2.5">
          <MapLegend palette={palette} />
        </View>
      </View>

      {selectedHost !== null ? (
        <View className={sideBySide ? "w-[320px] shrink-0" : undefined}>
          <HostInspectorCard
            host={selectedHost}
            peerEdges={peerEdgesForHost(model.peerEdges, selectedHost.environmentId)}
            palette={palette}
            layout={sideBySide ? "vertical" : "horizontal"}
            onOpenEnvironment={() => onOpenEnvironment(selectedHost.environmentId)}
            onReconnect={() => onReconnectEnvironment(selectedHost.environmentId)}
            onStartLink={() => onStartLink(selectedHost.environmentId)}
          />
        </View>
      ) : null}
    </View>
  );
}

function HostTopologyCard({
  host,
  peerEdges,
  selected,
  palette,
  onPress,
}: {
  readonly host: MobileMapHostNode;
  readonly peerEdges: ReadonlyArray<MobileMapPeerEdge>;
  readonly selected: boolean;
  readonly palette: AppleMapPalette;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const badge = routeBadgeTokens(host.primaryRoute, host, palette, gt);
  const addressHint =
    host.enabled && host.phase === "connected" && host.primaryRoute?.kind === "lan"
      ? host.primaryRoute.address
      : null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      className="gap-2 rounded-2xl border px-3 py-2.5 active:opacity-80"
      style={{
        backgroundColor: selected ? palette.selectedBg : palette.pillSurface,
        borderColor: selected ? palette.selectedBorder : palette.cardBorder,
      }}
    >
      <View className="flex-row items-center gap-2.5">
        <SettingsIconTile tone="neutral" statusState={host.enabled ? host.phase : "available"}>
          <EnvironmentMachineSymbol
            kind={host.machine}
            size={15}
            tintColorClassName="accent-foreground"
          />
        </SettingsIconTile>

        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-sm font-t3-semibold text-foreground" numberOfLines={1}>
            {host.label}
          </Text>
          {addressHint ? (
            <Text className="text-2xs tabular-nums text-foreground-muted" numberOfLines={1}>
              {addressHint}
            </Text>
          ) : host.serverVersion ? (
            <Text className="text-2xs tabular-nums text-foreground-muted" numberOfLines={1}>
              {`v${host.serverVersion}`}
            </Text>
          ) : null}
        </View>

        <View
          className="shrink-0 flex-row items-center gap-1 rounded-full px-2.5 py-1"
          style={{ backgroundColor: badge.bg }}
        >
          <View className="size-1.5 rounded-full" style={{ backgroundColor: badge.color }} />
          <Text
            className="text-2xs font-t3-medium"
            style={{ color: badge.color }}
            numberOfLines={1}
          >
            {badge.label}
          </Text>
        </View>
      </View>

      {peerEdges.length > 0 ? (
        <View className="flex-row flex-wrap items-center gap-1.5 pl-[42px]">
          {peerEdges.map((edge) => {
            const peerLabel = edge.fromId === host.environmentId ? edge.toLabel : edge.fromLabel;
            const arrow = edge.bidirectional ? "⇄" : edge.fromId === host.environmentId ? "→" : "←";
            const color = peerEdgeColor(edge, palette);
            const bg = peerEdgeSoftBg(edge, palette);
            return (
              <View
                key={edge.id}
                className="flex-row items-center gap-1 rounded-full px-2 py-0.5"
                style={{ backgroundColor: bg }}
              >
                <Text className="text-2xs font-t3-semibold" style={{ color }}>
                  {arrow}
                </Text>
                <Text className="text-2xs font-t3-medium" style={{ color }} numberOfLines={1}>
                  {peerLabel}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </Pressable>
  );
}

function OfferedHostRow({
  offered,
  onConnect,
}: {
  readonly offered: MobileMapOfferedHost;
  readonly onConnect: () => void;
}) {
  const gt = useGT();
  return (
    <View className="flex-row items-center gap-2.5 rounded-2xl border border-dashed border-border px-3 py-2.5">
      <SettingsIconTile tone="neutral">
        <EnvironmentMachineSymbol
          kind={offered.machine}
          size={15}
          tintColorClassName="accent-foreground-muted"
        />
      </SettingsIconTile>
      <View className="min-w-0 flex-1">
        <Text className="text-sm font-t3-medium text-foreground" numberOfLines={1}>
          {offered.label}
        </Text>
        <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
          {offered.availability === "online"
            ? gt`Online on T4 Connect`
            : offered.availability === "checking"
              ? gt`Checking status…`
              : gt`Offline on T4 Connect`}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        onPress={onConnect}
        className="rounded-full bg-primary/15 px-3 py-1.5 active:opacity-75"
      >
        <Text className="text-xs font-t3-semibold text-primary-text">
          <T>Add</T>
        </Text>
      </Pressable>
    </View>
  );
}

function HostInspectorCard({
  host,
  peerEdges,
  palette,
  layout = "vertical",
  onOpenEnvironment,
  onReconnect,
  onStartLink,
}: {
  readonly host: MobileMapHostNode;
  readonly peerEdges: ReadonlyArray<MobileMapPeerEdge>;
  readonly palette: AppleMapPalette;
  readonly layout?: "vertical" | "horizontal";
  readonly onOpenEnvironment: () => void;
  readonly onReconnect: () => void;
  readonly onStartLink: () => void;
}) {
  const gt = useGT();
  const horizontal = layout === "horizontal";

  const statusText = !host.enabled
    ? gt({ context: "environment is switched off" })`Off`
    : host.phase === "connected"
      ? gt`Connected`
      : host.phase === "connecting" || host.phase === "reconnecting"
        ? gt`Connecting`
        : gt`Offline`;

  return (
    <View
      className="overflow-hidden border-continuous bg-grouped-card"
      style={{ borderRadius: MOBILE_SHAPE.group.ios }}
    >
      {/* Inspector Header */}
      <View className="flex-row items-center justify-between gap-3 px-4 py-3.5">
        <View className="min-w-0 flex-1 flex-row items-center gap-3">
          <SettingsIconTile tone="neutral" statusState={host.enabled ? host.phase : "available"}>
            <EnvironmentMachineSymbol
              kind={host.machine}
              size={16}
              tintColorClassName="accent-foreground"
            />
          </SettingsIconTile>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-base font-t3-semibold text-foreground" numberOfLines={1}>
              {host.label}
            </Text>
            <View className="flex-row items-center gap-1.5">
              <ConnectionStatusDot
                state={host.enabled ? host.phase : "available"}
                pulse={
                  host.enabled && (host.phase === "connecting" || host.phase === "reconnecting")
                }
                size={6}
              />
              <Text className="text-xs tabular-nums text-foreground-muted" numberOfLines={1}>
                {host.serverVersion ? `${statusText} · v${host.serverVersion}` : statusText}
              </Text>
            </View>
          </View>
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={onOpenEnvironment}
          className="flex-row items-center gap-0.5 rounded-full bg-subtle px-3 py-1.5 active:opacity-70"
        >
          <Text className="text-xs font-t3-semibold text-primary-text">
            <T>Details</T>
          </Text>
          <SymbolView
            name="chevron.right"
            size={10}
            tintColorClassName="accent-primary-text"
            type="monochrome"
            weight="semibold"
          />
        </Pressable>
      </View>

      {/* Routes Breakdown */}
      {host.routes.length > 0 ? (
        <>
          <ListDivider inset="text" />
          <View className="gap-1.5 px-4 py-3">
            <Text className="text-2xs font-t3-medium text-foreground-muted">
              <T>Routes</T>
            </Text>
            <View className={horizontal ? "flex-row flex-wrap gap-2" : "gap-1.5"}>
              {host.routes.map((route) => {
                const isInUse = route.state === "in-use";
                const dotColor = isInUse
                  ? routeColor(route, host, palette)
                  : route.state === "refused"
                    ? palette.red
                    : palette.mutedWire;
                const stateLabel = isInUse
                  ? gt`In use`
                  : route.state === "standby"
                    ? gt({
                        context: "a network route that is saved but not carrying traffic",
                      })`Standby`
                    : route.state === "refused"
                      ? gt`Refused`
                      : gt`Idle`;
                return (
                  <View
                    key={route.id}
                    className={cn(
                      "flex-row items-center justify-between gap-2 rounded-xl bg-subtle/70 px-3 py-2",
                      horizontal && "min-w-[200px] grow",
                    )}
                  >
                    <View className="min-w-0 flex-1 flex-row items-center gap-2">
                      <View
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: dotColor }}
                      />
                      <Text
                        className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                        numberOfLines={1}
                      >
                        {route.address && route.kind === "lan"
                          ? `${route.label} · ${route.address}`
                          : route.label}
                      </Text>
                    </View>
                    <Text
                      className={cn(
                        "shrink-0 text-2xs font-t3-medium",
                        isInUse ? "text-foreground" : "text-foreground-muted",
                      )}
                    >
                      {stateLabel}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        </>
      ) : null}

      {/* Peer Links Breakdown */}
      {peerEdges.length > 0 ? (
        <>
          <ListDivider inset="text" />
          <View className="gap-1.5 px-4 py-3">
            <Text className="text-2xs font-t3-medium text-foreground-muted">
              <T>Peer links</T>
            </Text>
            <View className={horizontal ? "flex-row flex-wrap gap-2" : "gap-1.5"}>
              {peerEdges.map((edge) => {
                const peerLabel =
                  edge.fromId === host.environmentId ? edge.toLabel : edge.fromLabel;
                const direction = edge.bidirectional
                  ? "⇄"
                  : edge.fromId === host.environmentId
                    ? "→"
                    : "←";
                const color = peerEdgeColor(edge, palette);
                const healthText = peerHealthSummary(edge, gt);
                return (
                  <View
                    key={edge.id}
                    className={cn(
                      "flex-row items-center justify-between gap-2.5 rounded-xl bg-subtle/70 px-3 py-2",
                      horizontal && "min-w-[200px] grow",
                    )}
                  >
                    <View className="min-w-0 flex-1 flex-row items-center gap-2">
                      <Text className="text-xs font-t3-semibold" style={{ color }}>
                        {direction}
                      </Text>
                      <Text
                        className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                        numberOfLines={1}
                      >
                        {peerLabel}
                      </Text>
                    </View>
                    <Text
                      className="shrink-0 text-2xs font-t3-medium text-foreground-muted"
                      style={healthText ? { color } : undefined}
                    >
                      {healthText ?? accessDisplayLabel(edge.access, gt)}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>
        </>
      ) : null}

      {/* Clean Quick Actions Footer */}
      <ListDivider inset="text" />
      <View className="flex-row items-center gap-2 px-4 py-3">
        {host.canLink ? (
          <Pressable
            accessibilityRole="button"
            onPress={onStartLink}
            className="min-h-[38px] flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-primary/12 px-3 py-2 active:opacity-75"
          >
            <SymbolView
              name="link"
              size={12}
              tintColorClassName="accent-primary-text"
              type="monochrome"
              weight="semibold"
            />
            <Text className="text-xs font-t3-semibold text-primary-text" numberOfLines={1}>
              <T>Link machines</T>
            </Text>
          </Pressable>
        ) : null}

        <Pressable
          accessibilityRole="button"
          disabled={!host.enabled}
          onPress={onReconnect}
          className={cn(
            "min-h-[38px] flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-subtle px-3 py-2 active:opacity-75",
            !host.enabled && "opacity-40",
          )}
        >
          <SymbolView
            name="arrow.clockwise"
            size={12}
            tintColorClassName="accent-foreground"
            type="monochrome"
            weight="semibold"
          />
          <Text className="text-xs font-t3-semibold text-foreground" numberOfLines={1}>
            <T>Reconnect</T>
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

function MapLegend({
  palette,
  compact,
}: {
  readonly palette: AppleMapPalette;
  readonly compact?: boolean;
}) {
  return (
    <View
      className={cn(
        "flex-row flex-wrap items-center justify-center gap-x-4 gap-y-1",
        compact && "mt-3.5 border-t border-border/50 pt-3",
      )}
    >
      <LegendItem color={palette.blue} label={<T>LAN / Tailscale</T>} />
      <LegendItem color={palette.green} label={<T>Relay</T>} />
      <LegendItem color={palette.indigo} label={<T>Peer link</T>} />
      <LegendItem color={palette.orange} label={<T>Attention</T>} />
    </View>
  );
}

function LegendItem({ color, label }: { readonly color: string; readonly label: React.ReactNode }) {
  return (
    <View className="flex-row items-center gap-1.5">
      <View className="size-2 rounded-full" style={{ backgroundColor: color }} />
      <Text className="text-2xs text-foreground-muted">{label}</Text>
    </View>
  );
}
