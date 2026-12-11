import { LayoutGridIcon, LayoutListIcon } from "lucide-react";
import { T, useGT } from "gt-react";

import { Button } from "../../ui/button";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import type { UsagePagePreferences } from "../usagePagePreferences";

type UpdatePreferences = (patch: Partial<UsagePagePreferences>) => void;

export function usageLimitsSectionPreferenceProps(
  preferences: UsagePagePreferences,
  updatePreferences: UpdatePreferences,
) {
  return {
    providerOrder: preferences.limitsProviderOrder,
    onProviderOrderChange: (next: readonly string[]) =>
      updatePreferences({ limitsProviderOrder: next }),
    viewMode: preferences.limitsViewMode ?? "standard",
    hiddenWindowKeys: preferences.hiddenLimitWindows,
    onHiddenWindowKeysChange: (next: readonly string[]) =>
      updatePreferences({ hiddenLimitWindows: next.length > 0 ? next : undefined }),
  } as const;
}

export function UsageLimitsViewModeToggle({
  preferences,
  updatePreferences,
  compact = false,
}: {
  readonly preferences: UsagePagePreferences;
  readonly updatePreferences: UpdatePreferences;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const viewMode = preferences.limitsViewMode ?? "standard";
  if (compact) {
    return (
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={
          viewMode === "compact" ? gt`Switch to standard view` : gt`Switch to compact view`
        }
        onClick={() =>
          updatePreferences({ limitsViewMode: viewMode === "compact" ? "standard" : "compact" })
        }
      >
        {viewMode === "compact" ? (
          <LayoutListIcon className="size-4" aria-hidden />
        ) : (
          <LayoutGridIcon className="size-4" aria-hidden />
        )}
      </Button>
    );
  }
  return (
    <ToggleGroup
      aria-label={gt`Limits layout`}
      variant="segmented"
      value={[viewMode]}
      onValueChange={(next) => {
        const value = next[0];
        if (value === "standard" || value === "compact") {
          updatePreferences({ limitsViewMode: value });
        }
      }}
    >
      <Toggle value="standard" title={gt`Standard view`}>
        <LayoutListIcon className="size-3.5" aria-hidden />
        <T context="usage limits view mode">Standard</T>
      </Toggle>
      <Toggle value="compact" title={gt`Compact view`}>
        <LayoutGridIcon className="size-3.5" aria-hidden />
        <T context="usage limits view mode">Compact</T>
      </Toggle>
    </ToggleGroup>
  );
}
