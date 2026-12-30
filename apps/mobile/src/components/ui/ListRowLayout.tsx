import type { ReactNode } from "react";
import { Platform, useWindowDimensions, View } from "react-native";

import { cn } from "../../lib/cn";
import { AppText } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { SettingsIconTile, type SettingsIconTileTone } from "./SettingsIconTile";

export type RowTone = "good" | "danger" | "warning" | "muted";

export const ROW_TONE_CLASS_NAMES = {
  good: "text-adaptive-emerald-700-300",
  danger: "text-danger-foreground",
  warning: "text-warning-foreground",
  muted: "text-foreground-muted",
} as const satisfies Record<RowTone, string>;

export interface ListRowContentProps {
  readonly icon?: AppSymbolName;
  readonly iconTileTone?: SettingsIconTileTone;
  /** Drawn in the icon column for marks a single symbol can't express. */
  readonly leading?: ReactNode;
  readonly leadingSize?: "default" | "tile";
  /** Right before the label, such as a status dot. */
  readonly mark?: ReactNode;
  /** In place of the icon, for a bigger mark such as a machine's tile. */
  readonly tile?: ReactNode;
  readonly label: string;
  readonly description?: string;
  /** The description's color, where it says how something is. */
  readonly descriptionTone?: RowTone;
  /** Why the row's last action failed, in the failure color. */
  readonly problem?: string | undefined;
  readonly detail?: string;
  readonly detailBadge?: boolean;
  readonly detailTone?: RowTone;
  /** Rich secondary content under the description, such as scores with emphasized values. */
  readonly meta?: ReactNode;
  readonly disabled?: boolean;
  /** Drawn as disabled while it can still be pressed. */
  readonly dimmed?: boolean;
  /** Keeps what is under the label to one line, for a row that shows all of it when tapped. */
  readonly oneLine?: boolean;
}

export function ListRowLayout({
  icon,
  iconTileTone,
  leading,
  leadingSize = "default",
  mark,
  tile,
  label,
  description,
  descriptionTone = "muted",
  problem,
  detail,
  detailBadge,
  detailTone = "muted",
  meta,
  disabled,
  dimmed,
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
        (disabled || dimmed) && "opacity-45",
      )}
    >
      {tile ? (
        tile
      ) : icon && iconTileTone !== undefined ? (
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
          <AppText
            textRole="body"
            numberOfLines={oneLine ? 1 : undefined}
            className={cn("shrink", labelColorClassName)}
          >
            {label}
          </AppText>
        </View>
        {description ? (
          <AppText
            textRole="footnote"
            className={ROW_TONE_CLASS_NAMES[descriptionTone]}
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
          <AppText textRole="footnote" className={ROW_TONE_CLASS_NAMES[detailTone]}>
            {detail}
          </AppText>
        ) : null}
      </View>
      {detail && !stackDetail ? (
        detailBadge ? (
          <View className="h-[22px] min-w-[26px] shrink-0 items-center justify-center rounded-full bg-subtle px-2">
            <AppText
              className={cn(
                "text-xs font-t3-medium tabular-nums",
                ROW_TONE_CLASS_NAMES[detailTone],
              )}
              numberOfLines={1}
            >
              {detail}
            </AppText>
          </View>
        ) : (
          <AppText
            className={cn(
              "max-w-[44%] shrink text-right text-[15px] tabular-nums",
              ROW_TONE_CLASS_NAMES[detailTone],
            )}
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
