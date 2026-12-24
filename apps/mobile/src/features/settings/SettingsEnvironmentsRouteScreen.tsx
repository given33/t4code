import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentOrder } from "../../state/use-environment-order";
import { useRemoteConnections } from "../../state/use-remote-environment-registry";
import { UnifiedEnvironmentList } from "../connection/UnifiedEnvironmentList";
import { MobileEnvironmentMapView } from "../connection/map/MobileEnvironmentMapView";
import {
  applyShowcaseLocalEnvironmentDisplayUrls,
  SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS,
  SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS,
} from "../showcase/showcaseEnvironmentRows";
import { SettingsScreen } from "./components/SettingsScreen";

const SHOWCASE_ENABLED = process.env.EXPO_PUBLIC_SHOWCASE === "1";

export function SettingsEnvironmentsRouteScreen() {
  const gt = useGT();
  const {
    connectedEnvironments,
    onReconnectEnvironment,
    onRemoveEnvironmentPress,
    onSetEnvironmentEnabled,
    onSetEnvironmentPinned,
  } = useRemoteConnections();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const headerIconColor = useUniwindTheme()["--color-icon"];
  const relaySession = useAtomValue(managedRelaySessionAtom);
  const refreshRelayEnvironments = useAtomCommand(
    relayEnvironmentDiscovery.refresh,
    "relay environment refresh",
  );
  const [viewMode, setViewMode] = useState<"list" | "map">("list");
  const [isDraggingEnvironment, setIsDraggingEnvironment] = useState(false);
  const [isRefreshingCloud, setIsRefreshingCloud] = useState(false);
  const { reorderEnvironments } = useEnvironmentOrder();
  const cloudRefreshPendingRef = useRef(false);

  const displayedEnvironments = SHOWCASE_ENABLED
    ? [
        ...applyShowcaseLocalEnvironmentDisplayUrls(
          connectedEnvironments.filter((environment) => !environment.isRelayManaged),
        ),
        ...SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS,
      ]
    : connectedEnvironments;

  async function refreshCloudEnvironments() {
    if (!relaySession || cloudRefreshPendingRef.current) return;
    cloudRefreshPendingRef.current = true;
    setIsRefreshingCloud(true);
    await refreshRelayEnvironments();
    cloudRefreshPendingRef.current = false;
    setIsRefreshingCloud(false);
  }

  const openEnvironment = (environmentId: EnvironmentId) => {
    navigation.navigate("SettingsEnvironmentDetail", { environmentId });
  };

  return (
    <SettingsScreen
      title={gt`Environments`}
      refresh={
        relaySession
          ? {
              accessibilityLabel: gt`Refresh cloud environments`,
              disabled: isRefreshingCloud,
              onPress: () => void refreshCloudEnvironments(),
            }
          : undefined
      }
      actions={[
        {
          accessibilityLabel: gt`Add environment`,
          icon: "plus",
          tintColor: headerIconColor,
          onPress: () => navigation.navigate("SettingsEnvironmentNew"),
        },
      ]}
    >
      <ScrollView
        maxWidth={viewMode === "map" ? null : undefined}
        alwaysBounceVertical
        scrollEnabled={!isDraggingEnvironment}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName={viewMode === "map" ? "gap-4 pt-3" : "gap-5 px-4 pt-3"}
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
        refreshControl={
          relaySession ? (
            <RefreshControl
              refreshing={isRefreshingCloud}
              onRefresh={() => void refreshCloudEnvironments()}
            />
          ) : undefined
        }
      >
        <View className={viewMode === "map" ? "px-4" : undefined}>
          <SegmentedControl
            options={[
              { value: "list", label: gt`List` },
              { value: "map", label: gt`Connection map` },
            ]}
            selected={viewMode}
            onSelect={(next) => {
              setIsDraggingEnvironment(false);
              setViewMode(next);
            }}
            className="w-full max-w-sm self-center"
          />
        </View>

        {viewMode === "map" ? (
          <MobileEnvironmentMapView
            onOpenEnvironment={openEnvironment}
            onReconnectEnvironment={onReconnectEnvironment}
            onAddEnvironment={() => navigation.navigate("SettingsEnvironmentNew")}
            bottomInset={12}
          />
        ) : (
          <UnifiedEnvironmentList
            environments={displayedEnvironments}
            onOpenEnvironment={openEnvironment}
            onReconnectEnvironment={onReconnectEnvironment}
            onSetEnvironmentEnabled={onSetEnvironmentEnabled}
            onSetEnvironmentPinned={onSetEnvironmentPinned}
            onRemoveEnvironment={onRemoveEnvironmentPress}
            onReorderEnvironments={reorderEnvironments}
            onDraggingChange={setIsDraggingEnvironment}
            {...(SHOWCASE_ENABLED
              ? {
                  showcaseAvailableEnvironments: SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS,
                  showcaseSignedIn: true,
                }
              : {})}
          />
        )}
      </ScrollView>
    </SettingsScreen>
  );
}
