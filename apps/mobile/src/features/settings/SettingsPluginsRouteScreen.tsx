import { useAtomValue } from "@effect/atom-react";
import { canAutoApprovePluginSourceUpdate } from "@t3tools/client-runtime/t4/plugins";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { T4InstalledPluginSummary, T4PluginInspectLocalResult } from "@t3tools/contracts/t4/plugin";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Alert, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironments } from "../../state/environments";
import {
  mobilePluginCapableEnvironmentIdsAtom,
  runMobilePluginCommand,
  useMobileCanMaintainPlugins,
  useMobilePluginSnapshot,
} from "../../state/plugins";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

function pluginStatusSubtitle(
  plugin: T4InstalledPluginSummary,
  gt: ReturnType<typeof useGT>,
): string {
  const statusText =
    plugin.status === "enabled"
      ? gt`Active`
      : plugin.status === "disabled"
        ? gt`Disabled`
        : plugin.status === "degraded"
          ? gt`Degraded`
          : gt`Paused`;
  const base = `${statusText} · v${plugin.version} · ${plugin.cacheEntries} ${gt`cached`}`;
  return plugin.lastError ? `${base}\n${plugin.lastError}` : base;
}

function EnvironmentPluginsSection({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const snapshot = useMobilePluginSnapshot(environmentId);
  const canMaintain = useMobileCanMaintainPlugins(environmentId);
  const [busyPluginId, setBusyPluginId] = useState<string | null>(null);

  const handleToggle = async (plugin: T4InstalledPluginSummary, enabled: boolean) => {
    setBusyPluginId(plugin.id);
    try {
      const outcome = await runMobilePluginCommand(environmentId, {
        kind: "setEnabled",
        pluginId: plugin.id,
        enabled,
      });
      if (!outcome.ok) {
        Alert.alert(gt`Failed to update plugin`, outcome.message);
      }
    } finally {
      setBusyPluginId(null);
    }
  };

  const installInspectedUpdate = async (
    pluginId: T4InstalledPluginSummary["id"],
    nextInspection: T4PluginInspectLocalResult,
  ) => {
    setBusyPluginId(pluginId);
    try {
      const outcome = await runMobilePluginCommand(environmentId, {
        kind: "installLocal",
        sourcePath: nextInspection.sourcePath,
        expectedPackageHash: nextInspection.packageHash,
        approvePermissions: true,
      });
      if (outcome.ok) {
        Alert.alert(
          gt`Plugin updated`,
          `${nextInspection.manifest.name} v${nextInspection.manifest.version}`,
        );
      } else {
        Alert.alert(gt`Failed to update plugin`, outcome.message);
      }
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleUpdateFromSource = async (plugin: T4InstalledPluginSummary) => {
    if (!plugin.sourcePath) return;
    setBusyPluginId(plugin.id);
    try {
      const inspectOutcome = await runMobilePluginCommand(environmentId, {
        kind: "inspectLocal",
        sourcePath: plugin.sourcePath,
      });
      if (!inspectOutcome.ok || inspectOutcome.result.kind !== "inspectLocal") {
        Alert.alert(
          gt`Failed to inspect plugin source`,
          inspectOutcome.ok ? gt`Unexpected inspect response.` : inspectOutcome.message,
        );
        return;
      }
      const nextInspection = inspectOutcome.result.inspection;
      if (nextInspection.packageHash === plugin.packageHash && plugin.status !== "error") {
        Alert.alert(gt`Already up to date`, `${plugin.name} v${plugin.version}`);
        return;
      }
      if (!canAutoApprovePluginSourceUpdate(plugin, nextInspection)) {
        const permSummary = [
          ...(nextInspection.manifest.permissions.exec ?? []).map((cmd) => `exec: ${cmd}`),
          ...(nextInspection.manifest.permissions.network ?? []).map((host) => `network: ${host}`),
          ...(nextInspection.manifest.permissions.storage ?? []).map((cap) => `storage: ${cap}`),
        ].join("\n");
        Alert.alert(
          gt`Review updated permissions`,
          permSummary
            ? `${nextInspection.manifest.name} v${nextInspection.manifest.version}\n\n${permSummary}`
            : `${nextInspection.manifest.name} v${nextInspection.manifest.version}`,
          [
            { text: gt`Cancel`, style: "cancel" },
            {
              text: gt`Approve & Update`,
              onPress: () => {
                void installInspectedUpdate(plugin.id, nextInspection);
              },
            },
          ],
        );
        return;
      }
      const installOutcome = await runMobilePluginCommand(environmentId, {
        kind: "installLocal",
        sourcePath: nextInspection.sourcePath,
        expectedPackageHash: nextInspection.packageHash,
        approvePermissions: true,
      });
      if (installOutcome.ok) {
        Alert.alert(
          gt`Plugin updated`,
          `${nextInspection.manifest.name} v${nextInspection.manifest.version}`,
        );
      } else {
        Alert.alert(gt`Failed to update plugin`, installOutcome.message);
      }
    } finally {
      setBusyPluginId(null);
    }
  };

  const handleClearCache = async (plugin: T4InstalledPluginSummary) => {
    setBusyPluginId(plugin.id);
    try {
      const outcome = await runMobilePluginCommand(environmentId, {
        kind: "clearCache",
        pluginId: plugin.id,
      });
      if (!outcome.ok) {
        Alert.alert(gt`Failed to clear cache`, outcome.message);
      }
    } finally {
      setBusyPluginId(null);
    }
  };

  const plugins = snapshot?.plugins ?? [];

  return (
    <SettingsSection title={label}>
      {snapshot?.pluginsDisabledByEnv ? (
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {gt`Plugins are paused because T4_PLUGINS_DISABLED=1 is set on this server.`}
          </Text>
        </View>
      ) : null}
      {plugins.length === 0 ? (
        <View className="px-4 py-3">
          <Text className="text-sm text-foreground-muted">
            {gt`No plugins installed on this environment.`}
          </Text>
        </View>
      ) : (
        plugins.map((plugin) => (
          <View key={plugin.id}>
            <SettingsSwitchRow
              label={plugin.name}
              subtitle={pluginStatusSubtitle(plugin, gt)}
              value={plugin.enabled}
              disabled={!canMaintain || busyPluginId === plugin.id}
              onValueChange={(value) => {
                void handleToggle(plugin, value);
              }}
            />
            {canMaintain && plugin.source === "local" && plugin.sourcePath ? (
              <SettingsRow
                icon="arrow.clockwise"
                label={gt`Update from source`}
                disabled={busyPluginId === plugin.id}
                onPress={() => {
                  void handleUpdateFromSource(plugin);
                }}
              />
            ) : null}
            {canMaintain && plugin.cacheEntries > 0 ? (
              <SettingsRow
                icon="trash"
                label={gt`Clear cache`}
                value={`${plugin.cacheEntries}`}
                disabled={busyPluginId === plugin.id}
                onPress={() => {
                  void handleClearCache(plugin);
                }}
              />
            ) : null}
          </View>
        ))
      )}
    </SettingsSection>
  );
}

export function SettingsPluginsRouteScreen() {
  const gt = useGT();
  const capableIds = useAtomValue(mobilePluginCapableEnvironmentIdsAtom);
  const { environments } = useEnvironments();
  const labelById = new Map(environments.map((env) => [env.environmentId, env.label] as const));

  return (
    <SettingsScreen title={gt`Plugins`}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" className="flex-1">
        <View className="gap-4 px-4 py-4">
          {capableIds.length === 0 ? (
            <SettingsSection title={gt`Plugin Center`}>
              <View className="px-4 py-3">
                <Text className="text-sm text-foreground-muted">
                  {gt`Connect to a T4 Code environment to view and toggle installed plugins.`}
                </Text>
              </View>
            </SettingsSection>
          ) : (
            capableIds.map((environmentId) => (
              <EnvironmentPluginsSection
                key={environmentId}
                environmentId={environmentId}
                label={labelById.get(environmentId) ?? environmentId}
              />
            ))
          )}
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}
