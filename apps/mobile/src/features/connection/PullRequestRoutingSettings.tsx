import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import * as Dialog from "../../components/ui/Dialog";
import { useAtomValue } from "@effect/atom-react";
import {
  connectionCatalogDisplayUrl,
  pullRequestRoutingConnectionKey,
  pullRequestRoutingPermissionFor,
  type PullRequestRoutingPermission,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentLabel, resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ListDivider } from "../../components/ui/ListDivider";
import { Menu } from "../../components/ui/Menu";
import { SettingsIconTile } from "../../components/ui/SettingsIconTile";
import { environmentCatalog } from "../../connection/catalog";
import { environmentServerConfigsAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";

export const PULL_REQUEST_ROUTING_OPTIONS: ReadonlyArray<{
  readonly value: PullRequestRoutingPermission;
  readonly label: string | Msg;
  readonly description: string;
}> = [
  {
    value: "off",
    label: msg({ context: "pull request routing permission" })`Off`,
    description: msg("Keep source control requests on this environment."),
  },
  {
    value: "read",
    label: msg("Read PRs"),
    description: msg("Share PR data with other enabled environments."),
  },
  {
    value: "read-write",
    label: msg("Read and act"),
    description: msg(
      "Actions may use broader source control permissions than the original environment.",
    ),
  },
];

export function useEnvironmentPullRequestRouting(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const permissions = useAtomValue(environmentCatalog.pullRequestRoutingPermissionsValueAtom);
  const update = useAtomCommand(environmentCatalog.setPullRequestRoutingPermission);
  const [saving, setSaving] = useState(false);

  const entry = catalog.entries.get(environmentId);
  const available = entry !== undefined && pullRequestRoutingConnectionKey(entry) !== null;
  const permission: PullRequestRoutingPermission =
    entry !== undefined ? pullRequestRoutingPermissionFor(entry, permissions) : "off";
  const disabled = !catalog.isReady || saving || !available;
  const label = m(
    PULL_REQUEST_ROUTING_OPTIONS.find((option) => option.value === permission)?.label ?? "",
  );

  const setPermission = (next: PullRequestRoutingPermission) => {
    if (disabled || next === permission) return;
    setSaving(true);
    void update({ environmentId, permission: next }).then((result) => {
      setSaving(false);
      if (result._tag === "Failure") {
        Dialog.alert(
          gt`Could not save pull request routing permission`,
          gt`Try again before leaving this screen.`,
        );
      }
    });
  };

  return {
    available,
    permission,
    label,
    disabled,
    saving,
    setPermission,
  } as const;
}

export function EnvironmentPullRequestRoutingRow(props: {
  readonly environmentId: EnvironmentId;
  readonly topDivider?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const routing = useEnvironmentPullRequestRouting(props.environmentId);
  if (!routing.available) return null;

  const actions = PULL_REQUEST_ROUTING_OPTIONS.map((option) => ({
    id: option.value,
    title: m(option.label),
    subtitle: m(option.description),
    state: (routing.permission === option.value ? "on" : "off") as "on" | "off",
    attributes: routing.disabled ? { disabled: true } : undefined,
  }));

  return (
    <>
      {props.topDivider ? <ListDivider inset="tile" /> : null}
      <Menu
        title={gt`Pull request routing`}
        actions={actions}
        onPressAction={({ nativeEvent }) => {
          const next = PULL_REQUEST_ROUTING_OPTIONS.find(
            (option) => option.value === nativeEvent.event,
          )?.value;
          if (next !== undefined) routing.setPermission(next);
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${gt`Pull request routing`}, ${routing.label}`}
          disabled={routing.disabled}
          className="min-h-[52px] flex-row items-center justify-between gap-3 px-4 py-3 active:opacity-70 disabled:opacity-45"
        >
          <View className="min-w-0 flex-1 flex-row items-center gap-3.5">
            <SettingsIconTile icon={PullRequestGlyph.pullRequest} tone="neutral" />
            <Text textRole="body" className="min-w-0 flex-1 text-foreground" numberOfLines={1}>
              {gt`Pull request routing`}
            </Text>
          </View>
          <View className="shrink-0 flex-row items-center gap-1.5">
            <Text className="text-sm text-foreground-muted" numberOfLines={1}>
              {routing.label}
            </Text>
            <SymbolView
              name="chevron.down"
              size={11}
              tintColorClassName="accent-chevron"
              type="monochrome"
              weight="semibold"
            />
          </View>
        </Pressable>
      </Menu>
    </>
  );
}

const options = PULL_REQUEST_ROUTING_OPTIONS;

export function PullRequestRoutingSettings() {
  const gt = useGT();
  const m = useMessages();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const permissions = useAtomValue(environmentCatalog.pullRequestRoutingPermissionsValueAtom);
  const update = useAtomCommand(environmentCatalog.setPullRequestRoutingPermission);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  if (catalog.entries.size === 0) return null;

  return (
    <SettingsSection
      title={gt`Pull request routing`}
      footer={gt`Choose environments you trust to share PR data and use each other's source control access. Enable both environments. This applies only to this client.`}
    >
      {[...catalog.entries.values()].map((entry, index) => {
        const environmentId = entry.target.environmentId;
        const serverConfig = serverConfigs.get(environmentId) ?? null;
        const label = resolveEnvironmentLabel(serverConfig, entry.target.label);
        const selected = pullRequestRoutingPermissionFor(entry, permissions);
        const disabled =
          !catalog.isReady || saving || pullRequestRoutingConnectionKey(entry) === null;
        return (
          <View key={environmentId}>
            {index > 0 ? <ListDivider inset="tile" /> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`${{ environment: label }} pull request routing`}
              accessibilityState={{ expanded: expanded === environmentId }}
              className="min-h-[56px] flex-row items-center gap-3.5 px-4 py-3 active:opacity-70"
              onPress={() => setExpanded(expanded === environmentId ? null : environmentId)}
            >
              <SettingsIconTile tone="neutral">
                <EnvironmentMachineSymbol
                  kind={resolveEnvironmentMachineKind(serverConfig)}
                  size={15}
                  tintColorClassName="accent-icon"
                />
              </SettingsIconTile>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={1}>
                  {label}
                </Text>
                <Text textRole="footnote" className="text-foreground-muted" numberOfLines={1}>
                  {connectionCatalogDisplayUrl(entry) ?? "T4 Connect"}
                </Text>
              </View>
              <Text className="text-sm text-foreground-muted">
                {m(options.find((option) => option.value === selected)?.label ?? "")}
              </Text>
              <SymbolView
                name={expanded === environmentId ? "chevron.up" : "chevron.down"}
                size={12}
                tintColorClassName="accent-chevron"
                type="monochrome"
                weight="semibold"
              />
            </Pressable>
            {expanded === environmentId
              ? options.map((option) => (
                  <View key={option.value}>
                    <ListDivider inset="text" />
                    <ListChoiceRow
                      label={m(option.label)}
                      description={m(option.description)}
                      selected={selected === option.value}
                      disabled={disabled}
                      onPress={() => {
                        setSaving(true);
                        void update({ environmentId, permission: option.value }).then((result) => {
                          setSaving(false);
                          if (result._tag === "Failure")
                            Dialog.alert(
                              gt`Could not save pull request routing permission`,
                              gt`Try again before leaving this screen.`,
                            );
                        });
                      }}
                    />
                  </View>
                ))
              : null}
          </View>
        );
      })}
    </SettingsSection>
  );
}
