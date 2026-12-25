import {
  BOT_WINKFOLD_ENTRIES_BY_PACK,
  T4_BOT_WINKFOLD_PACKS,
  formatBotWinkfoldPackLabel,
  getBotWinkfoldBgSwatches,
  pickRandomBotWinkfoldAvatar,
  renderBotWinkfoldSvg,
  resolveBotAvatarDisplay,
  type T4BotAvatar,
  type T4BotWinkfoldPack,
} from "@t3tools/client-runtime/t4/bot-avatar";
import {
  T4_BOT_AVATAR_COLORS,
  type T4BotAvatarColor,
} from "@t3tools/client-runtime/t4/proactive-bots";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { MobileBotAvatar } from "./MobileBotAvatar";

type PickerTab = T4BotWinkfoldPack | "monogram";

const MONOGRAM_COLOR_HEX: Record<T4BotAvatarColor, string> = {
  blue: "#3B82F6",
  amber: "#F59E0B",
  rose: "#F43F5E",
  emerald: "#10B981",
  violet: "#8B5CF6",
  cyan: "#06B6D4",
  slate: "#64748B",
};

export function MobileBotAvatarPicker(props: {
  readonly name: string;
  readonly seed?: string | null | undefined;
  readonly avatar: T4BotAvatar | null | undefined;
  readonly avatarText: string;
  readonly avatarColor: T4BotAvatarColor;
  readonly disabled?: boolean | undefined;
  readonly onChangeAvatar: (next: T4BotAvatar) => void;
  readonly onChangeAvatarText: (next: string) => void;
  readonly onChangeAvatarColor: (next: T4BotAvatarColor) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const resolved = resolveBotAvatarDisplay({
    name: props.name,
    seed: props.seed,
    avatar: props.avatar,
    avatarText: props.avatarText || null,
  });

  const selectedTab: PickerTab = resolved.kind === "winkfold" ? resolved.pack : "monogram";
  const activePack: T4BotWinkfoldPack | null = selectedTab === "monogram" ? null : selectedTab;
  const activeBgColor =
    resolved.kind === "winkfold" && activePack === resolved.pack ? resolved.bgColor : null;
  const activeAvatarId = resolved.kind === "winkfold" ? resolved.avatarId : null;

  const handleSelectTab = (tab: PickerTab) => {
    if (tab === "monogram") {
      props.onChangeAvatar({ kind: "monogram" });
      return;
    }
    if (resolved.kind !== "winkfold" || resolved.pack !== tab) {
      const firstEntry = BOT_WINKFOLD_ENTRIES_BY_PACK[tab][0];
      if (firstEntry) {
        props.onChangeAvatar({
          kind: "winkfold",
          avatarId: firstEntry.id,
          bgColor: null,
        });
      }
    }
  };

  const handleShuffle = () => {
    const next = pickRandomBotWinkfoldAvatar({
      pack: activePack ?? undefined,
      excludeAvatarId: activeAvatarId,
    });
    props.onChangeAvatar(next);
  };

  const handleSelectAvatar = (avatarId: string) => {
    props.onChangeAvatar({
      kind: "winkfold",
      avatarId,
      bgColor: activeBgColor,
    });
  };

  const handleSelectBgSwatch = (bgColor: string | null) => {
    if (!activePack) return;
    const targetId =
      resolved.kind === "winkfold" && resolved.pack === activePack
        ? resolved.avatarId
        : (BOT_WINKFOLD_ENTRIES_BY_PACK[activePack][0]?.id ?? "bloom/wink");
    props.onChangeAvatar({
      kind: "winkfold",
      avatarId: targetId,
      bgColor,
    });
  };

  const entries = activePack ? BOT_WINKFOLD_ENTRIES_BY_PACK[activePack] : [];
  const bgSwatches = activePack ? getBotWinkfoldBgSwatches(activePack) : [];

  return (
    <View className="gap-3 rounded-2xl border border-border-subtle bg-screen p-3">
      <View className="flex-row items-center justify-between gap-3">
        <View className="flex-row items-center gap-3">
          <MobileBotAvatar
            name={props.name || gt`New Bot`}
            seed={props.seed}
            avatar={props.avatar}
            avatarText={props.avatarText || null}
            avatarColor={props.avatarColor}
            size="lg"
          />
          <View className="gap-0.5">
            <Text className="font-t3-semibold text-sm text-foreground">
              {selectedTab === "monogram"
                ? gt`Monogram`
                : formatBotWinkfoldPackLabel(selectedTab, m)}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {activePack ? gt`${{ count: entries.length }} avatars` : gt`Text or emoji`}
            </Text>
          </View>
        </View>
        <Button
          label={gt`Random`}
          icon="arrow.triangle.2.circlepath"
          size="compact"
          tone="secondary"
          disabled={props.disabled}
          onPress={handleShuffle}
        />
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ gap: 6, paddingVertical: 2 }}
      >
        {T4_BOT_WINKFOLD_PACKS.map((pack) => {
          const active = selectedTab === pack;
          return (
            <Pressable
              key={pack}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              disabled={props.disabled}
              onPress={() => handleSelectTab(pack)}
              className={cn(
                "rounded-full px-3 py-1.5 active:opacity-75",
                active ? "bg-primary" : "bg-card border border-border-subtle",
              )}
            >
              <Text
                className={cn(
                  "text-xs font-t3-medium",
                  active ? "text-primary-foreground" : "text-foreground-secondary",
                )}
              >
                {formatBotWinkfoldPackLabel(pack, m)}
              </Text>
            </Pressable>
          );
        })}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: selectedTab === "monogram" }}
          disabled={props.disabled}
          onPress={() => handleSelectTab("monogram")}
          className={cn(
            "rounded-full px-3 py-1.5 active:opacity-75",
            selectedTab === "monogram" ? "bg-primary" : "bg-card border border-border-subtle",
          )}
        >
          <Text
            className={cn(
              "text-xs font-t3-medium",
              selectedTab === "monogram" ? "text-primary-foreground" : "text-foreground-secondary",
            )}
          >
            {gt`Monogram`}
          </Text>
        </Pressable>
      </ScrollView>

      {activePack ? (
        <>
          <ScrollView
            nestedScrollEnabled
            showsVerticalScrollIndicator={false}
            style={{ maxHeight: 196 }}
          >
            <View className="flex-row flex-wrap gap-2 py-0.5">
              {entries.map((entry) => {
                const selected = activeAvatarId === entry.id;
                const xml = renderBotWinkfoldSvg({
                  avatarId: entry.id,
                  bgColor: activeBgColor,
                  size: 44,
                });
                return (
                  <Pressable
                    key={entry.id}
                    accessibilityRole="button"
                    accessibilityLabel={entry.name}
                    accessibilityState={{ selected }}
                    disabled={props.disabled}
                    onPress={() => handleSelectAvatar(entry.id)}
                    className={cn(
                      "items-center justify-center rounded-xl p-1 active:opacity-75",
                      selected
                        ? "border-2 border-primary bg-primary/10"
                        : "border border-transparent",
                    )}
                  >
                    <View
                      className={cn(
                        "overflow-hidden",
                        activePack === "stamps" ? "rounded-none" : "rounded-lg",
                      )}
                      style={{ width: 44, height: 44 }}
                    >
                      <SvgXml xml={xml} width={44} height={44} />
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: 8, alignItems: "center", paddingVertical: 2 }}
          >
            {bgSwatches.map((swatch) => {
              const isSelected = (activeBgColor ?? null) === swatch.value;
              return (
                <Pressable
                  key={swatch.value ?? "auto"}
                  accessibilityRole="button"
                  accessibilityLabel={swatch.value ?? gt`Default color`}
                  accessibilityState={{ selected: isSelected }}
                  disabled={props.disabled}
                  onPress={() => handleSelectBgSwatch(swatch.value)}
                  className={cn(
                    "h-7 w-7 items-center justify-center rounded-full border",
                    isSelected ? "border-2 border-foreground" : "border-border-subtle",
                  )}
                >
                  {swatch.value === null ? (
                    <SymbolView
                      name="arrow.uturn.backward"
                      size={12}
                      tintColorClassName="accent-icon-muted"
                      type="monochrome"
                    />
                  ) : (
                    <View
                      className="h-5 w-5 rounded-full border border-border/40"
                      style={{ backgroundColor: swatch.previewHex }}
                    />
                  )}
                </Pressable>
              );
            })}
          </ScrollView>
        </>
      ) : (
        <View className="gap-2.5 pt-0.5">
          <TextInput
            value={props.avatarText}
            editable={!props.disabled}
            maxLength={4}
            onChangeText={(text) => {
              props.onChangeAvatar({ kind: "monogram" });
              props.onChangeAvatarText(text);
            }}
            placeholder="AI"
            className="w-24 rounded-xl border border-border-subtle bg-card px-3 py-2 text-center text-sm text-foreground"
          />
          <View className="flex-row flex-wrap items-center gap-2">
            {T4_BOT_AVATAR_COLORS.map((color) => {
              const isSelected = props.avatarColor === color;
              return (
                <Pressable
                  key={color}
                  accessibilityRole="button"
                  accessibilityLabel={color}
                  accessibilityState={{ selected: isSelected }}
                  disabled={props.disabled}
                  onPress={() => {
                    props.onChangeAvatar({ kind: "monogram" });
                    props.onChangeAvatarColor(color);
                  }}
                  className={cn(
                    "h-7 w-7 items-center justify-center rounded-full border",
                    isSelected ? "border-2 border-foreground" : "border-border-subtle",
                  )}
                >
                  <View
                    className="h-5 w-5 rounded-full"
                    style={{ backgroundColor: MONOGRAM_COLOR_HEX[color] }}
                  />
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}
