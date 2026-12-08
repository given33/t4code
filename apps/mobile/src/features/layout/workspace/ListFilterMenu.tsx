import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { Chip } from "../../../components/ui/Chip";
import { Menu } from "../../../components/ui/Menu";
import type { MenuProps } from "../../../components/ui/Menu.types";
import { useAppearancePreferences } from "../../settings/appearance/AppearancePreferencesProvider";

export function ListFilterMenu(props: {
  readonly label: string;
  readonly accessibilityLabel: string;
  readonly active?: boolean;
  readonly icon?: boolean;
  readonly actions: MenuProps["actions"];
  readonly onSelect: (id: string) => void;
  readonly onOpenMenu?: () => void;
  readonly onCloseMenu?: () => void;
}) {
  const { themeAppearance } = useAppearancePreferences();
  // Freezing label and active while an iOS UIMenu is presented prevents keepsMenuPresented
  // updates from resizing the trigger or remounting ChipGlass under UIKit's live anchor.
  const [frozenTrigger, setFrozenTrigger] = useState<{
    readonly label: string;
    readonly active: boolean;
  } | null>(null);

  const displayedLabel = frozenTrigger?.label ?? props.label;
  const displayedActive = frozenTrigger?.active ?? Boolean(props.active);

  return (
    <Menu
      title={props.accessibilityLabel}
      actions={props.actions}
      onOpenMenu={() => {
        if (Platform.OS === "ios") {
          setFrozenTrigger({ label: props.label, active: Boolean(props.active) });
        }
        props.onOpenMenu?.();
      }}
      onCloseMenu={() => {
        setFrozenTrigger(null);
        props.onCloseMenu?.();
      }}
      onPressAction={({ nativeEvent }) => props.onSelect(nativeEvent.event)}
    >
      <Pressable
        collapsable={false}
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel}
        accessibilityState={{ selected: displayedActive }}
        hitSlop={6}
      >
        <Chip
          label={displayedLabel}
          selected={displayedActive}
          icon={props.icon ? "line.3.horizontal.decrease" : undefined}
          trailingIcon={props.icon ? undefined : "chevron.down"}
          glass
          colorScheme={themeAppearance}
        />
        {Platform.OS === "ios" ? (
          // Opt filter pills out of MenuViewImplementation's iOS 26 single-child morph preview,
          // which hides the pill's UIVisualEffectView behind the open menu and leaves a gap.
          <View
            collapsable={false}
            pointerEvents="none"
            accessible={false}
            importantForAccessibility="no"
            style={{ position: "absolute", width: 0, height: 0 }}
          />
        ) : null}
      </Pressable>
    </Menu>
  );
}
