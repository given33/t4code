import { Image } from "expo-image";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../../components/ui/AppText";
import * as Dialog from "../../../../components/ui/Dialog";
import { cn } from "../../../../lib/cn";
import {
  getAlternateAppIconState,
  isAlternateAppIconApiAvailable,
  setAlternateAppIcon,
  type AppIconName,
} from "../../../../native/native-app-icon";
import { SettingsSection } from "../../components/SettingsSection";

const CARD_BLUE_ICON = require("../../../../../assets/app-icons/card-blue.png");
const CARD_BLACK_ICON = require("../../../../../assets/app-icons/card-black.png");
const CARD_NIGHTLY_ICON = require("../../../../../assets/app-icons/card-nightly.png");
const CARD_LIGHT_ICON = require("../../../../../assets/app-icons/card-light.png");
const BLUEPRINT_BLUE_ICON = require("../../../../../assets/app-icons/blueprint-blue.png");
const BLUEPRINT_BLACK_ICON = require("../../../../../assets/app-icons/blueprint-black.png");
const BLUEPRINT_NIGHTLY_ICON = require("../../../../../assets/app-icons/blueprint-nightly.png");
const BLUEPRINT_LIGHT_ICON = require("../../../../../assets/app-icons/blueprint-light.png");

interface AppIconOption {
  readonly name: AppIconName;
  readonly label: string | Msg;
  readonly preview: number;
}

interface AppIconGroup {
  readonly id: string;
  readonly title: string | Msg;
  readonly options: ReadonlyArray<AppIconOption>;
}

const APP_ICON_GROUPS: ReadonlyArray<AppIconGroup> = [
  {
    id: "frosted",
    title: msg("Frosted Glass"),
    options: [
      { name: null, label: msg("Blue"), preview: CARD_BLUE_ICON },
      { name: "AppIconBlack", label: msg("Obsidian"), preview: CARD_BLACK_ICON },
      { name: "AppIconNightly", label: msg("Nightly"), preview: CARD_NIGHTLY_ICON },
      { name: "AppIconLight", label: msg("Light"), preview: CARD_LIGHT_ICON },
    ],
  },
  {
    id: "blueprint",
    title: msg("Blueprint"),
    options: [
      { name: "AppIconBlueprintBlue", label: msg("Blue"), preview: BLUEPRINT_BLUE_ICON },
      { name: "AppIconBlueprintBlack", label: msg("Obsidian"), preview: BLUEPRINT_BLACK_ICON },
      { name: "AppIconBlueprintNightly", label: msg("Nightly"), preview: BLUEPRINT_NIGHTLY_ICON },
      { name: "AppIconBlueprintLight", label: msg("Light"), preview: BLUEPRINT_LIGHT_ICON },
    ],
  },
];

export function AppIconAppearanceSection() {
  const gt = useGT();
  const m = useMessages();
  const [supported, setSupported] = useState(false);
  const [currentIcon, setCurrentIcon] = useState<AppIconName>(null);
  const [pendingIcon, setPendingIcon] = useState<AppIconName | undefined>(undefined);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the current native iOS alternate app icon state once on mount
  useEffect(() => {
    if (Platform.OS !== "ios" || !isAlternateAppIconApiAvailable()) return;
    let active = true;
    void getAlternateAppIconState().then((state) => {
      if (!active) return;
      setSupported(state.supported);
      setCurrentIcon(state.iconName);
    });
    return () => {
      active = false;
    };
  }, []);

  if (Platform.OS !== "ios" || !supported) {
    return null;
  }

  const handleSelectIcon = (nextName: AppIconName) => {
    if (pendingIcon !== undefined || nextName === currentIcon) return;
    setPendingIcon(nextName);
    void setAlternateAppIcon(nextName)
      .then(() => {
        setCurrentIcon(nextName);
        setPendingIcon(undefined);
      })
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : gt`Try again.`;
        setPendingIcon(undefined);
        Dialog.alert(gt`Could not change app icon`, detail);
      });
  };

  return (
    <SettingsSection title={gt`App icon`}>
      <View className="px-3 py-3">
        {APP_ICON_GROUPS.map((group, groupIndex) => (
          <View
            key={group.id}
            className={cn(groupIndex > 0 ? "mt-3.5 border-t border-border/60 pt-3.5" : undefined)}
          >
            <Text className="mb-2.5 px-1 text-xs font-t3-medium text-foreground-muted">
              {m(group.title)}
            </Text>
            <View className="flex-row items-start justify-between gap-2">
              {group.options.map((option) => {
                const selected = currentIcon === option.name;
                const busy = pendingIcon !== undefined;
                const label = m(option.label);
                return (
                  <Pressable
                    key={option.name ?? "default"}
                    accessibilityRole="radio"
                    accessibilityLabel={`${m(group.title)} ${label}`}
                    accessibilityState={{ selected, disabled: busy }}
                    disabled={busy}
                    onPress={() => void handleSelectIcon(option.name)}
                    className="flex-1 items-center gap-2 active:opacity-75 disabled:opacity-60"
                  >
                    <View className="relative">
                      <View
                        className={cn(
                          "rounded-[18px] p-[2.5px] border-2",
                          selected ? "border-foreground" : "border-transparent",
                        )}
                      >
                        <Image
                          source={option.preview}
                          style={{ width: 58, height: 58, borderRadius: 14 }}
                          contentFit="cover"
                        />
                      </View>
                      {selected ? (
                        <View className="absolute -bottom-1 -right-1 h-5 w-5 items-center justify-center rounded-full border-2 border-card bg-foreground">
                          <SymbolView
                            name="checkmark"
                            size={9}
                            weight="bold"
                            tintColorClassName="accent-screen"
                            type="monochrome"
                          />
                        </View>
                      ) : null}
                    </View>
                    <Text
                      numberOfLines={1}
                      className={cn(
                        "text-center text-xs",
                        selected
                          ? "font-t3-medium text-foreground"
                          : "font-sans text-foreground-muted",
                      )}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ))}
      </View>
    </SettingsSection>
  );
}
