import { useAtomValue } from "@effect/atom-react";
import {
  type PullRequestRoutingPermission,
  pullRequestRoutingConnectionKey,
  pullRequestRoutingPermissionFor,
} from "@t3tools/client-runtime/connection";
import { routingEnvironmentLabel } from "@t3tools/client-runtime/pull-request-routing-options";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListDivider } from "../../components/ui/ListDivider";
import { Menu } from "../../components/ui/Menu";
import { SettingsIconTile } from "../../components/ui/SettingsIconTile";
import { environmentCatalog } from "../../connection/catalog";
import { useAtomCommand } from "../../state/use-atom-command";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSelectRow } from "../settings/components/SettingsSelectRow";

export const PULL_REQUEST_ROUTING_OPTIONS: ReadonlyArray<{
  readonly value: PullRequestRoutingPermission;
  readonly label: string | Msg;
  readonly description: string | Msg;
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

export function PullRequestRoutingSettings(props: { readonly title?: string }) {
  const gt = useGT();
  const m = useMessages();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const permissions = useAtomValue(environmentCatalog.pullRequestRoutingPermissionsValueAtom);
  const update = useAtomCommand(environmentCatalog.setPullRequestRoutingPermission);
  const [saving, setSaving] = useState(false);

  return (
    <SettingsSection
      title={props.title}
      footer={gt`Only turn on environments you trust: they share PRs and source control access.`}
    >
      {[...catalog.entries.values()].map((entry) => {
        const { environmentId } = entry.target;
        const label = routingEnvironmentLabel(entry, catalog.entries.values());
        const selected = pullRequestRoutingPermissionFor(entry, permissions);
        const disabled =
          !catalog.isReady || saving || pullRequestRoutingConnectionKey(entry) === null;
        return (
          <SettingsSelectRow
            key={environmentId}
            label={label}
            value={m(
              PULL_REQUEST_ROUTING_OPTIONS.find(({ value }) => value === selected)?.label ?? "",
            )}
            actions={
              disabled
                ? []
                : PULL_REQUEST_ROUTING_OPTIONS.map((option) => ({
                    id: option.value,
                    title: m(option.label),
                    subtitle: m(option.description),
                    state: option.value === selected ? ("on" as const) : undefined,
                  }))
            }
            onSelect={(id) => {
              const option = PULL_REQUEST_ROUTING_OPTIONS.find(({ value }) => value === id);
              if (option === undefined) return;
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
        );
      })}
    </SettingsSection>
  );
}
