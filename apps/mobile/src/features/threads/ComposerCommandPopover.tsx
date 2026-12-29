import type { ComposerPathSearchTarget } from "../../state/queries";
import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@t3tools/client-runtime/providerSkills";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestContextMetadata } from "@t3tools/contracts/composerContext";
import type { EnvironmentMachineKind, ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerProviderSkill, ServerProviderSlashCommand } from "@t3tools/contracts/server";
import type { T4BotAvatar, T4BotAvatarColor } from "@t3tools/contracts/t4/bot";
import type { ComposerTriggerKind } from "@t3tools/shared/composerTrigger";
import { formatProviderSkillDisplayName } from "@t3tools/shared/inlineSkills";
import { LegendList } from "@legendapp/list/react-native";
import { type M, msg, useMessages } from "gt-react-native";
import { memo } from "react";
import { Pressable, ScrollView, StyleSheet, View, type ViewStyle } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { usePreventHeaderMinimization } from "../../components/ui/useBarInset";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import { ProviderIcon } from "../../components/ProviderIcon";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import type { ModelOption } from "../../lib/modelOptions";
import { MobileBotAvatar } from "../bots/MobileBotAvatar";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";

const MAX_LIST_HEIGHT = 180;
// Mounting every row only gets slow well past this; below it, plain rows cost less than a list.
const MAX_PLAIN_ROWS = 50;
const ESTIMATED_ROW_HEIGHT = 42;

export type ComposerCommandItem =
  | {
      readonly id: string;
      readonly type: "pull-request";
      readonly pullRequest: PullRequestContextMetadata;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "path";
      readonly searchTarget: ComposerPathSearchTarget;
      readonly path: string;
      readonly kind: "file" | "directory";
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "thread";
      readonly thread: ScopedThreadRef;
      readonly label: string;
      readonly description: string;
      readonly isBot?: boolean;
      readonly botSlug?: string;
      readonly botAvatar?: T4BotAvatar | null;
      readonly botAvatarText?: string | null;
      readonly botAvatarColor?: T4BotAvatarColor;
      readonly botRole?: string;
    }
  | {
      readonly id: string;
      readonly type: "environment";
      readonly environmentId: EnvironmentId;
      readonly machine: EnvironmentMachineKind;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "slash-command";
      readonly command: string;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "provider-slash-command";
      readonly command: ServerProviderSlashCommand;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "skill";
      readonly skill: ServerProviderSkill;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "model";
      readonly option: ModelOption;
      readonly label: string;
      readonly description: string;
      readonly isFavorite?: boolean;
      readonly modelSearchText: string;
    };

interface ComposerCommandPopoverProps {
  readonly items: ReadonlyArray<ComposerCommandItem>;
  readonly triggerKind: ComposerTriggerKind | null;
  readonly mentionQuery?: string;
  readonly isLoading: boolean;
  readonly error?: string | null;
  readonly onSelect: (item: ComposerCommandItem) => void;
}

function PopoverSurface(props: { readonly children: React.ReactNode; readonly style?: ViewStyle }) {
  const baseStyle: ViewStyle = {
    flexShrink: 1,
    borderRadius: 16,
    overflow: "hidden",
    ...props.style,
  };

  return (
    <GlassSurface
      glassEffectStyle="clear"
      tintColorClassName="accent-glass-surface"
      style={baseStyle}
    >
      {props.children}
    </GlassSurface>
  );
}

const SKILL_SOURCE_SYMBOL_BY_KIND: Record<ProviderSkillSourceKind, AppSymbolName> = {
  app: "square.grid.2x2",
  repo: "folder",
  project: "folder",
  personal: "person.crop.circle",
  system: "gearshape",
  other: "cube",
};

function itemIcon(item: ComposerCommandItem, m: M): AppSymbolName | null {
  switch (item.type) {
    case "pull-request":
      return pullRequestStatus(item.pullRequest, m).icon;
    case "slash-command":
    case "provider-slash-command":
      return "terminal";
    case "skill":
      return SKILL_SOURCE_SYMBOL_BY_KIND[resolveProviderSkillSourceKind(item.skill)];
    case "path":
    case "model":
      return null;
    case "thread":
      return item.isBot ? "person.2" : "text.bubble";
    case "environment":
      return ENVIRONMENT_MACHINE_SYMBOLS[item.machine];
  }
}

function groupLabel(
  triggerKind: ComposerTriggerKind | null,
  items: ReadonlyArray<ComposerCommandItem>,
  resolve: MessageResolver,
): string | null {
  switch (triggerKind) {
    case "pull-request":
      return resolve(msg("Pull requests"));
    case "slash-command":
      return resolve(msg("Commands"));
    case "skill":
      return resolve(msg("Skills"));
    case "path":
      return items.every((item) => item.type === "path")
        ? resolve(msg("Files"))
        : resolve(msg("Mentions"));
    default:
      return null;
  }
}

function emptyText(
  triggerKind: ComposerTriggerKind | null,
  isLoading: boolean,
  resolve: MessageResolver,
): string {
  if (isLoading) {
    return triggerKind === "path" ? resolve(msg("Searching files…")) : resolve(msg("Loading…"));
  }
  switch (triggerKind) {
    case "pull-request":
      return resolve(msg("No matching pull requests."));
    case "path":
      return resolve(msg("No matching mentions."));
    case "skill":
      return resolve(msg("No skills found."));
    case "slash-command":
      return resolve(msg("No matching commands."));
    default:
      return resolve(msg("No results."));
  }
}

const CommandRow = memo(function CommandRow(props: {
  readonly item: ComposerCommandItem;
  readonly onPress: () => void;
  readonly isLast: boolean;
  readonly isSlashSkill: boolean;
}) {
  const m = useMessages();
  const iconName = itemIcon(props.item, m);
  const isTwoLineThread = props.item.type === "thread" && props.item.description.length > 0;
  const isRightAlignedMeta = props.item.type === "environment" || props.item.type === "model";

  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="flex-row items-center gap-2.5 border-border px-3.5 py-2.5 active:opacity-60"
      style={{ borderBottomWidth: props.isLast ? 0 : StyleSheet.hairlineWidth }}
    >
      {props.item.type === "path" ? (
        <PierreEntryIcon path={props.item.path} kind={props.item.kind} size={16} />
      ) : props.item.type === "model" ? (
        <ProviderIcon
          iconUrl={props.item.option.providerIconUrl}
          provider={props.item.option.providerDriver}
          size={16}
        />
      ) : props.item.type === "thread" && props.item.isBot ? (
        <MobileBotAvatar
          name={props.item.label}
          seed={props.item.thread.threadId}
          environmentId={props.item.thread.environmentId}
          avatar={props.item.botAvatar}
          avatarText={props.item.botAvatarText}
          avatarColor={props.item.botAvatarColor}
          size={isTwoLineThread ? "row" : "xs"}
        />
      ) : iconName ? (
        <SymbolView
          name={iconName}
          size={14}
          tintColorClassName={
            props.item.type === "pull-request"
              ? pullRequestStatus(props.item.pullRequest, m).tint
              : "accent-icon-subtle"
          }
          type="monochrome"
        />
      ) : null}
      {isTwoLineThread ? (
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base font-t3-medium text-foreground" numberOfLines={1}>
            {props.item.label}
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {props.item.description}
          </Text>
        </View>
      ) : (
        <>
          <Text
            className={cn(
              "text-base font-t3-medium text-foreground",
              isRightAlignedMeta ? "min-w-0 flex-1" : "shrink-0",
            )}
            numberOfLines={1}
          >
            {props.isSlashSkill && props.item.type === "skill" ? (
              <>
                <Text className="text-foreground-muted">skill:</Text>
                {formatProviderSkillDisplayName(props.item.skill)}
              </>
            ) : (
              props.item.label
            )}
          </Text>
          {props.item.description ? (
            <Text
              className={cn(
                "text-xs text-foreground-muted",
                isRightAlignedMeta ? "shrink-0 text-right" : "min-w-0 flex-1",
              )}
              numberOfLines={1}
            >
              {props.item.description}
            </Text>
          ) : null}
          {props.item.type === "model" && props.item.isFavorite ? (
            <SymbolView
              name="star.fill"
              size={11}
              tintColorClassName="accent-warning-foreground"
              type="monochrome"
            />
          ) : null}
        </>
      )}
    </Pressable>
  );
});

export const ComposerCommandPopover = memo(function ComposerCommandPopover(
  props: ComposerCommandPopoverProps,
) {
  const m = useMessages();
  // UIKit can treat the results as the screen's main scroll view and resize the menu mid-swipe.
  usePreventHeaderMinimization();
  const isPathTrigger = props.triggerKind === "path";
  const label = isPathTrigger ? null : groupLabel(props.triggerKind, props.items, m);
  const mentionSections = (() => {
    if (!isPathTrigger || props.items.length === 0) return [];
    const bareQuery = (props.mentionQuery ?? "").trim().length === 0;
    const threadItems = props.items.filter((item) => item.type === "thread");
    const machineItems = props.items.filter((item) => item.type === "environment");
    const modelItems = props.items.filter((item) => item.type === "model");
    const fileItems = props.items.filter((item) => item.type === "path");
    return [
      {
        key: "thread",
        label: bareQuery ? m(msg("Recent threads")) : m(msg("Threads")),
        items: threadItems,
      },
      {
        key: "environment",
        label: m(msg("Machines")),
        items: machineItems,
      },
      {
        key: "model",
        label:
          bareQuery && modelItems.every((item) => item.isFavorite === true)
            ? m(msg("Favorite models"))
            : m(msg("Models")),
        items: modelItems,
      },
      {
        key: "path",
        label: m(msg("Files")),
        items: fileItems,
      },
    ].filter((section) => section.items.length > 0);
  })();
  const renderRow = ({ item, index }: { item: ComposerCommandItem; index: number }) => (
    <CommandRow
      key={item.id}
      item={item}
      onPress={() => props.onSelect(item)}
      isLast={index === props.items.length - 1}
      isSlashSkill={props.triggerKind === "slash-command" && item.type === "skill"}
    />
  );

  return (
    <PopoverSurface>
      {label ? (
        <View className="px-3.5 pt-2.5 pb-1">
          <Text className="text-3xs font-t3-bold tracking-[0.8px] text-foreground-muted">
            {label.toUpperCase()}
          </Text>
        </View>
      ) : null}
      {!isPathTrigger && props.items.length > MAX_PLAIN_ROWS ? (
        // oxlint-disable-next-line t3code/require-registered-list-scroll -- Floats above the composer, outside the screen's own scroll view.
        <LegendList
          data={props.items}
          keyExtractor={(item) => item.id}
          renderItem={renderRow}
          extraData={renderRow}
          estimatedItemSize={ESTIMATED_ROW_HEIGHT}
          estimatedListSize={{ height: MAX_LIST_HEIGHT, width: 0 }}
          showImmediately
          recycleItems={false}
          keyboardShouldPersistTaps="always"
          showsVerticalScrollIndicator={false}
          style={{ height: MAX_LIST_HEIGHT, flexGrow: 0, flexShrink: 1 }}
        />
      ) : props.items.length > 0 ? (
        <ScrollView
          style={{ maxHeight: isPathTrigger ? 240 : MAX_LIST_HEIGHT }}
          keyboardShouldPersistTaps="always"
          showsVerticalScrollIndicator={false}
        >
          {isPathTrigger
            ? mentionSections.map((section, sectionIndex) => (
                <View
                  key={section.key}
                  className={sectionIndex > 0 ? "border-t border-border" : undefined}
                >
                  <View className="px-3.5 pt-2 pb-1">
                    <Text className="text-3xs font-t3-bold tracking-[0.8px] uppercase text-foreground-muted">
                      {section.label}
                    </Text>
                  </View>
                  {section.items.map((item, index) => (
                    <CommandRow
                      key={item.id}
                      item={item}
                      onPress={() => props.onSelect(item)}
                      isLast={index === section.items.length - 1}
                      isSlashSkill={false}
                    />
                  ))}
                </View>
              ))
            : props.items.map((item, index) => renderRow({ item, index }))}
        </ScrollView>
      ) : (
        <View className="px-3.5 py-2.5">
          <Text className="text-xs text-foreground-tertiary">
            {props.error ?? emptyText(props.triggerKind, props.isLoading, m)}
          </Text>
        </View>
      )}
    </PopoverSurface>
  );
});
