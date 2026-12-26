import {
  type UsageSourceKind,
  usageSourceKindLabel,
  usageSourceName,
} from "@t3tools/client-runtime/usage-sources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { T, useGT, useMessages, Var } from "gt-react";
import { GaugeIcon, LinkIcon, NetworkIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { useServerConfigs } from "../../state/entities";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { UsageLimitSourceDialog, type UsageSourceTarget } from "./AddUsageLimitSourceDialog";
import {
  RemoveSettingsItemDialog,
  SettingsItemRow,
  useSaveEnvironmentSettings,
} from "./SettingsItemRow";
import { useSearchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const MAGPIE_NAME = "Magpie";
const KIND_ICONS = { cliproxy: NetworkIcon, http: LinkIcon, magpie: GaugeIcon };

/** Rows that list, add, edit, and remove the places one environment reads usage limits from. */
export function UsageProviderSettings({
  environmentId,
  environmentLabel,
  sources,
  readOnly,
  supportsMagpie = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly readOnly: boolean;
  readonly supportsMagpie?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const saveSettings = useSaveEnvironmentSettings(environmentId);
  const readings = useServerConfigs().get(environmentId)?.usageLimitSources;
  const [editing, setEditing] = useState<UsageSourceTarget | null>(null);
  const [removing, setRemoving] = useState<{
    readonly id: UsageLimitSourceId;
    readonly name: string;
  } | null>(null);
  const kinds: ReadonlyArray<{ readonly kind: UsageSourceKind; readonly description: string }> = [
    ...(supportsMagpie
      ? [
          {
            kind: "magpie" as const,
            description: gt`Live quotas, balances, and history from Magpie`,
          },
        ]
      : []),
    { kind: "cliproxy", description: gt`Limits of every account a hub pools` },
    { kind: "http", description: gt`Limits your own endpoint reports as JSON` },
  ];

  return (
    <>
      <SettingsSection
        {...searchableSetting("usage-providers")}
        description={gt`Other places to read subscription limits from. They show in Usage → Limits.`}
        headerAction={
          !readOnly ? (
            <div className="flex flex-wrap justify-end gap-2">
              {supportsMagpie ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => setEditing({ kind: "magpie", saved: null })}
                >
                  <PlusIcon className="size-3" aria-hidden />
                  <T>Connect Magpie</T>
                </Button>
              ) : null}
              <Menu>
                <MenuTrigger render={<Button size="xs" variant="outline" />}>
                  <PlusIcon className="size-3" aria-hidden />
                  <T>Add source</T>
                </MenuTrigger>
                <MenuPopup align="end">
                  {kinds.map(({ kind, description }) => {
                    const Icon = KIND_ICONS[kind];
                    const label = kind === "magpie" ? MAGPIE_NAME : usageSourceKindLabel(kind, m);
                    return (
                      <MenuItem key={kind} onClick={() => setEditing({ kind, saved: null })}>
                        <Icon aria-hidden />
                        <span className="grid py-0.5">
                          <span>{label}</span>
                          <span className="text-xs text-muted-foreground">{description}</span>
                        </span>
                      </MenuItem>
                    );
                  })}
                </MenuPopup>
              </Menu>
            </div>
          ) : null
        }
      >
        {Object.keys(sources).length === 0 ? (
          <SettingsRow title={gt`No usage sources yet`} />
        ) : null}
        {Object.entries(sources).map(([key, source]) => {
          const id = UsageLimitSourceId.make(key);
          const isAutoMagpie =
            source.kind === "magpie" && source.url.trim().toLowerCase() === "auto";
          const name =
            source.label?.trim() || (isAutoMagpie ? MAGPIE_NAME : usageSourceName(source));
          const kindLabel =
            source.kind === "magpie" ? MAGPIE_NAME : usageSourceKindLabel(source.kind, m);
          const urlDetail = isAutoMagpie ? gt`Auto-detect local gateway` : source.url;
          const Icon = KIND_ICONS[source.kind];
          return (
            <SettingsItemRow
              key={id}
              environmentId={environmentId}
              settingPath={`usageLimitSources.${id}`}
              icon={<Icon aria-hidden />}
              name={name}
              detail={
                <>
                  {kindLabel} | <bdi dir="ltr">{urlDetail}</bdi>
                </>
              }
              problem={
                source.enabled ? readings?.find((reading) => reading.id === id)?.error : undefined
              }
              enabled={source.enabled}
              readOnly={readOnly}
              onEnabledChange={(enabled) =>
                updateSettings({ usageLimitSources: { [id]: { ...source, enabled } } })
              }
              onEdit={() => setEditing({ kind: source.kind, saved: { id, source } })}
              onRemove={() => setRemoving({ id, name })}
            />
          );
        })}
      </SettingsSection>
      {editing !== null && !readOnly ? (
        <UsageLimitSourceDialog
          target={editing}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          sources={sources}
          // A save that finishes after another dialog opened leaves that one open.
          onClose={() => setEditing((current) => (current === editing ? null : current))}
        />
      ) : null}
      {removing !== null && !readOnly ? (
        <RemoveSettingsItemDialog
          name={removing.name}
          description={
            <T>
              Its limits no longer show in Usage. Any key stored on <Var>{environmentLabel}</Var> is
              deleted.
            </T>
          }
          onRemove={() => saveSettings({ usageLimitSources: { [removing.id]: null } })}
          onClose={() => setRemoving((current) => (current === removing ? null : current))}
        />
      ) : null}
    </>
  );
}
