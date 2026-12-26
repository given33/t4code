import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { localAcpBrandIconUrlForCommandPath } from "@t3tools/shared/providerBrandIcons";
import { useGT, useMessages } from "gt-react";

import { ProviderInstanceIcon } from "../../chat/ProviderInstanceIcon";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { isConfiguredLocalAcpPreset, type LocalAcpPreset } from "./localAcpPresets";

export function LocalAcpPresetSection({
  presets,
  providerInstances,
  disabled,
  onSelect,
}: {
  readonly presets: ReadonlyArray<LocalAcpPreset>;
  readonly providerInstances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly disabled: boolean;
  readonly onSelect: (preset: LocalAcpPreset) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  if (presets.length === 0) return null;

  return (
    <div className="divide-y divide-border/60 rounded-xl border border-border/70 bg-muted/20 px-3">
      {presets.map((preset) => {
        const alreadyAdded = isConfiguredLocalAcpPreset(providerInstances, preset);
        return (
          <article key={preset.id} className="min-w-0 py-2.5">
            <div className="flex min-w-0 items-center justify-between gap-3">
              <div className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3">
                <ProviderInstanceIcon
                  driverKind={ProviderDriverKind.make("acpRegistry")}
                  displayName={preset.name}
                  acpRegistryIconUrl={
                    localAcpBrandIconUrlForCommandPath(preset.commandPath) ?? undefined
                  }
                  iconClassName="size-6 rounded-md text-muted-foreground"
                />
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <h4 className="truncate text-sm font-medium text-foreground">{preset.name}</h4>
                  <Badge variant="outline" size="sm">
                    {preset.commandPreview}
                  </Badge>
                  {alreadyAdded ? (
                    <Badge variant="secondary" size="sm">
                      {gt`Added`}
                    </Badge>
                  ) : null}
                </div>
                <p className="col-start-2 mt-0.5 truncate text-xs text-muted-foreground">
                  {m(preset.description)}
                </p>
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                aria-label={gt`Pre-fill ${{ name: preset.name }}`}
                onClick={() => onSelect(preset)}
              >
                {gt`Pre-fill`}
              </Button>
            </div>
          </article>
        );
      })}
    </div>
  );
}
