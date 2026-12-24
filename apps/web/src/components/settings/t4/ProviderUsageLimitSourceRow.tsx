import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceConfig, ProviderUsageLimitSourcePreference } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";

import { useEnvironmentSettings } from "../../../hooks/useSettings";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SettingsRow } from "../settingsLayout";

const MAGPIE_QUOTA_DRIVERS = new Set<string>([
  "claudeAgent",
  "codex",
  "grok",
  "cursor",
  "opencode",
  "pi",
  "muse",
  "antigravity",
]);

type RowProps = {
  readonly instance: ProviderInstanceConfig;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => void;
};

/** Per-provider Magpie vs native usage-limit source, shown once a Magpie source is enabled. */
export function ProviderUsageLimitSourceRow({
  environmentId,
  ...props
}: RowProps & { readonly environmentId: EnvironmentId | undefined }) {
  return environmentId === undefined ? null : (
    <EnvironmentUsageLimitSourceRow environmentId={environmentId} {...props} />
  );
}

function EnvironmentUsageLimitSourceRow({
  environmentId,
  instance,
  readOnly,
  onUpdate,
}: RowProps & { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const hasMagpieUsageSource = Object.values(
    useEnvironmentSettings(environmentId).usageLimitSources,
  ).some((source) => source.enabled && source.kind === "magpie");
  const source = instance.usageLimitSource ?? "auto";
  if (
    (!hasMagpieUsageSource && source === "auto") ||
    !MAGPIE_QUOTA_DRIVERS.has(String(instance.driver))
  ) {
    return null;
  }
  const update = (value: ProviderUsageLimitSourcePreference) => {
    const { usageLimitSource: _omit, ...rest } = instance;
    onUpdate(value === "auto" ? rest : { ...rest, usageLimitSource: value });
  };
  return (
    <SettingsRow
      title={gt`Usage limits source`}
      description={gt`Auto prefers Magpie when available. Magpie only skips native quota checks for this provider.`}
      control={
        <Select
          value={source}
          disabled={readOnly}
          onValueChange={(value) => {
            if (value === "auto" || value === "magpie" || value === "native") update(value);
          }}
        >
          <SelectTrigger size="sm" className="w-44">
            <SelectValue>
              {source === "magpie"
                ? gt`Magpie only`
                : source === "native"
                  ? gt`Native only`
                  : gt`Auto (Magpie)`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="end">
            <SelectItem value="auto">{gt`Auto (Magpie)`}</SelectItem>
            <SelectItem value="magpie">{gt`Magpie only`}</SelectItem>
            <SelectItem value="native">{gt`Native only`}</SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}
