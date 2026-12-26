import type { ReactNode } from "react";
import { Platform, useWindowDimensions, View } from "react-native";

import { cn } from "../../lib/cn";
import { AppText } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { SettingsIconTile, type SettingsIconTileTone } from "./SettingsIconTile";

export interface ListRowContentProps {
  readonly icon?: AppSymbolName;
  readonly iconTileTone?: SettingsIconTileTone;
  /** Drawn in the icon column for marks a single symbol can't express. */
  readonly leading?: ReactNode;
  readonly leadingSize?: "default" | "tile";
  /** Right before the label, such as a status dot. */
  readonly mark?: ReactNode;
  readonly label: string;
  readonly description?: string;
  /** Why the row's last action failed, in the failure color. */
  readonly problem?: string | undefined;
  readonly detail?: string;
  readonly detailBadge?: boolean;
  /** Rich secondary content under the description, such as scores with emphasized values. */
  readonly meta?: ReactNode;
  readonly disabled?: boolean;
  /** Keeps what is under the label to one line, for a row that shows all of it when tapped. */
  readonly oneLine?: boolean;
}

export function ListRowLayout({
  icon,
  iconTileTone,
  leading,
  leadingSize = "default",
  mark,
  label,
  description,
  problem,
  detail,
  detailBadge,
  meta,
  disabled,
  oneLine,
  accessory,
  tone = "default",
}: ListRowContentProps & {
  readonly accessory?: ReactNode;
  readonly tone?: "default" | "primary" | "danger";
}) {
  const { fontScale } = useWindowDimensions();
  const stackDetail = fontScale >= 1.5;
  const usesTileRail = iconTileTone !== undefined || leadingSize === "tile";
  const labelColorClassName =
    tone === "danger"
      ? "text-danger-foreground"
      : tone === "primary"
        ? "text-primary-text"
        : "text-foreground";
  const iconTintClassName =
    tone === "danger"
      ? "accent-danger-foreground"
      : tone === "primary"
        ? "accent-primary-text"
        : "accent-icon";
  return (
    <View
      className={cn(
        "min-h-[48px] flex-row items-center px-4 py-2.5",
        usesTileRail ? "gap-3.5" : "gap-3",
        (description || problem) && "min-h-15",
        disabled && "opacity-45",
      )}
    >
      {icon && iconTileTone !== undefined ? (
        <SettingsIconTile icon={icon} tone={iconTileTone} tintColorClassName={iconTintClassName} />
      ) : icon ? (
        <View className="size-6 items-center justify-center">
          <SymbolView
            name={icon}
            size={Platform.OS === "android" ? 24 : 20}
            tintColorClassName={iconTintClassName}
            type="monochrome"
            weight="regular"
          />
        </View>
      ) : leading ? (
        <View
          className={cn("shrink-0 items-center justify-center", usesTileRail ? "size-7" : "size-6")}
        >
          {leading}
        </View>
      ) : null}
      <View className="min-w-0 flex-1 gap-0.5">
        <View className="flex-row items-center gap-1.5">
          {mark}
          <AppText textRole="body" className={cn("shrink", labelColorClassName)}>
            {label}
          </AppText>
        </View>
        {description ? (
          <AppText
            textRole="footnote"
            className="text-foreground-muted"
            numberOfLines={oneLine ? 1 : undefined}
          >
            {description}
          </AppText>
        ) : null}
        {problem ? (
          <AppText
            textRole="footnote"
            className="text-danger-foreground"
            numberOfLines={oneLine ? 1 : undefined}
          >
            {problem}
          </AppText>
        ) : null}
        {meta}
        {detail && stackDetail ? (
          <AppText textRole="footnote" className="text-foreground-muted">
            {detail}
          </AppText>
        ) : null}
      </View>
      {detail && !stackDetail ? (
        detailBadge ? (
          <View className="h-[22px] min-w-[26px] shrink-0 items-center justify-center rounded-full bg-subtle px-2">
            <AppText
              className="text-xs font-t3-medium tabular-nums text-foreground-muted"
              numberOfLines={1}
            >
              {detail}
            </AppText>
          </View>
        ) : (
          <AppText
            className="max-w-[44%] shrink text-right text-[15px] tabular-nums text-foreground-muted"
            numberOfLines={1}
            ellipsizeMode="middle"
          >
            {detail}
          </AppText>
        )
      ) : null}
      {accessory}
    </View>
  );
}
