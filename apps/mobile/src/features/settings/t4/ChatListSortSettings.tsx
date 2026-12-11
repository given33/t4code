import { T, useGT, msg, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { View } from "react-native";

import { Button } from "../../../components/ui/Button";
import { AppText as Text } from "../../../components/ui/AppText";
import { IconButton } from "../../../components/ui/IconButton";
import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { ListChoiceRow as SettingsChoiceRow } from "../../../components/ui/ListChoiceRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import {
  DEFAULT_THREAD_LIST_SECTION_ORDER,
  THREAD_LIST_SECTION_META,
  THREAD_LIST_SORT_OPTIONS,
  moveThreadListSection,
  resolveThreadListGroupingMode,
  resolveThreadListSectionOrder,
  resolveThreadListSortOrder,
  sameThreadListSectionOrder,
  type ThreadListGroupingMode,
  type ThreadListSection,
} from "../../threads/threadListSort";
import { SettingsSection } from "../components/SettingsSection";

const SECTION_ICONS: Readonly<Record<ThreadListSection, AppSymbolName>> = {
  completed: "checkmark.circle",
  working: "circle.dashed",
  idle: "text.bubble",
};

const CHAT_LIST_GROUPING_OPTIONS: ReadonlyArray<{
  readonly mode: ThreadListGroupingMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "status",
    label: msg("Group by status"),
    description: msg(
      "Group completed, in-progress, and other active threads into separate sections.",
    ),
  },
  {
    mode: "project",
    label: msg("Group by project"),
    description: msg("Group active threads into collapsible folders by project."),
  },
  {
    mode: "none",
    label: msg("No grouping"),
    description: msg("Show active threads in a single flat list."),
  },
];

export function ChatListSortSettings() {
  const gt = useGT();
  const m = useMessages();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const groupingMode: ThreadListGroupingMode | null = AsyncResult.isSuccess(preferences)
    ? resolveThreadListGroupingMode(
        preferences.value.threadListGroupingMode,
        preferences.value.workingShelfEnabled,
      )
    : null;
  const sortOrder = AsyncResult.isSuccess(preferences)
    ? resolveThreadListSortOrder(preferences.value.threadListSortOrder)
    : null;
  const sectionOrder = AsyncResult.isSuccess(preferences)
    ? resolveThreadListSectionOrder(preferences.value.threadListSectionOrder)
    : DEFAULT_THREAD_LIST_SECTION_ORDER;
  const groupOrderingActive = groupingMode === "status" && sortOrder !== "manual";
  const groupOrderCustomized = !sameThreadListSectionOrder(
    sectionOrder,
    DEFAULT_THREAD_LIST_SECTION_ORDER,
  );

  return (
    <View className="gap-3">
      <SettingsSection title={gt`Chat list sort`}>
        {THREAD_LIST_SORT_OPTIONS.map((option, index) => (
          <SettingsChoiceRow
            key={option.order}
            label={m(option.label)}
            description={m(option.description)}
            selected={sortOrder === option.order}
            separated={index > 0}
            disabled={!ready}
            onPress={() => {
              void savePreferences({ threadListSortOrder: option.order });
            }}
          />
        ))}
      </SettingsSection>
      <SettingsSection title={gt`Chat list groups`}>
        {CHAT_LIST_GROUPING_OPTIONS.map((option, index) => (
          <SettingsChoiceRow
            key={option.mode}
            label={m(option.label)}
            description={m(option.description)}
            selected={groupingMode === option.mode}
            separated={index > 0}
            disabled={!ready || (sortOrder === "manual" && option.mode !== "none")}
            onPress={() => {
              void savePreferences({
                threadListGroupingMode: option.mode,
                workingShelfEnabled: option.mode === "status",
              });
            }}
          />
        ))}
      </SettingsSection>
      {groupOrderingActive ? (
        <>
          <SettingsSection
            title={gt({ context: "chat list status group order heading" })`Group order`}
          >
            {sectionOrder.map((section, index) => {
              const meta = THREAD_LIST_SECTION_META[section];
              const label = m(meta.label);
              return (
                <View key={section} className="flex-row items-center gap-3 px-4 py-3">
                  <SymbolView
                    name={SECTION_ICONS[section]}
                    size={22}
                    tintColorClassName="accent-icon"
                  />
                  <View className="flex-1">
                    <Text>{label}</Text>
                    <Text className="text-xs text-foreground-muted">{m(meta.description)}</Text>
                  </View>
                  <IconButton
                    icon="arrow.up"
                    accessibilityLabel={gt`Move ${{ section: label }} up`}
                    disabled={!ready || index === 0}
                    onPress={() => {
                      void savePreferences({
                        transform: (current) => ({
                          threadListSectionOrder: moveThreadListSection(
                            current.threadListSectionOrder,
                            section,
                            index - 1,
                          ),
                        }),
                      });
                    }}
                  />
                  <IconButton
                    icon="arrow.down"
                    accessibilityLabel={gt`Move ${{ section: label }} down`}
                    disabled={!ready || index === sectionOrder.length - 1}
                    onPress={() => {
                      void savePreferences({
                        transform: (current) => ({
                          threadListSectionOrder: moveThreadListSection(
                            current.threadListSectionOrder,
                            section,
                            index + 1,
                          ),
                        }),
                      });
                    }}
                  />
                </View>
              );
            })}
          </SettingsSection>
          {groupOrderCustomized ? (
            <Button
              label={gt`Reset group order`}
              tone="text"
              disabled={!ready}
              onPress={() => {
                void savePreferences({
                  threadListSectionOrder: [...DEFAULT_THREAD_LIST_SECTION_ORDER],
                });
              }}
            />
          ) : null}
        </>
      ) : null}
      <Text className="px-2 text-sm text-foreground-muted">
        <T>
          Pinned threads always stay at the top. Manual order disables status grouping so active
          threads can be dragged or moved freely.
        </T>
      </Text>
    </View>
  );
}
