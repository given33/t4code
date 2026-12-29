import {
  botDailyStats,
  botReportRecords,
  botStatusLabel,
  botWorkSummary,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import {
  useMobileScopedBotsIndex,
  useThreadBotDispatchedTasks,
  type MobileScopedBotRecord,
} from "../../../state/proactiveBots";
import { MobileBotAvatar } from "../../bots/MobileBotAvatar";
import { useSelectWorkspaceDetail } from "../../layout/workspace/useSelectWorkspaceDetail";

export function BotDailyReport(props: {
  readonly environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
}) {
  const gt = useGT();
  const selectDetail = useSelectWorkspaceDetail();
  const { allBots } = useMobileScopedBotsIndex();
  const records = botReportRecords(allBots, props.environments);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportDay, setReportDay] = useState<"today" | "yesterday">("today");
  if (!records.length) return null;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        className="min-h-11 flex-row items-center justify-end gap-1.5 self-end active:opacity-70"
        onPress={() => {
          setReportDay("today");
          setReportOpen(true);
        }}
      >
        <Text className="text-sm text-foreground-secondary">{gt`Bot daily report`}</Text>
        <SymbolView
          name="chevron.right"
          size={12}
          tintColorClassName="accent-foreground-tertiary"
        />
      </Pressable>
      {reportOpen ? (
        <Sheet title={gt`Daily report`} onClose={() => setReportOpen(false)}>
          <SheetScrollView
            contentContainerStyle={{
              paddingHorizontal: 20,
              paddingTop: 12,
              paddingBottom: 32,
              gap: 12,
            }}
          >
            <SegmentedControl
              variant="card"
              size="compact"
              selected={reportDay}
              onSelect={setReportDay}
              options={[
                { value: "today", label: gt`Today` },
                { value: "yesterday", label: gt`Yesterday` },
              ]}
            />
            {records.map((record) => (
              <BotReportRow
                key={record.threadKey}
                record={record}
                day={reportDay === "today" ? 0 : 1}
                onOpen={() => {
                  setReportOpen(false);
                  selectDetail({
                    name: "Thread",
                    params: { environmentId: record.environmentId, threadId: record.bot.threadId },
                  });
                }}
              />
            ))}
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

function BotReportRow({
  record,
  day,
  onOpen,
}: {
  record: MobileScopedBotRecord;
  day: number;
  onOpen: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { bot, environmentId } = record;
  const activity = botDailyStats(bot, day, m);
  const tasks = useThreadBotDispatchedTasks(environmentId, bot.threadId);
  const summary = botWorkSummary(record, tasks, m);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onOpen}
      className="gap-3 rounded-2xl border border-border-subtle bg-card p-3.5 active:opacity-70"
    >
      <View className="flex-row items-center gap-2.5">
        <MobileBotAvatar
          name={bot.name}
          seed={bot.threadId}
          environmentId={environmentId}
          avatar={bot.avatar}
          avatarText={bot.avatarText}
          avatarColor={bot.avatarColor}
          size="row"
          statusTone={record.dutyStatus}
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-semibold text-sm text-foreground" numberOfLines={1}>
            {bot.name}
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {record.environmentLabel} / {activity?.day ?? gt`Update required`}
          </Text>
        </View>
        {day === 0 ? (
          <View className="max-w-[48%] items-end">
            <Text
              className={
                summary.alert
                  ? "text-xs text-warning-foreground"
                  : "text-xs text-foreground-secondary"
              }
            >
              {record.dutyStatus !== "armed" ? botStatusLabel(record.dutyStatus, m) : summary.state}
            </Text>
            <Text className="text-xs text-foreground-muted" numberOfLines={1} adjustsFontSizeToFit>
              {summary.budget}
            </Text>
          </View>
        ) : null}
        <SymbolView name="chevron.right" size={12} tintColorClassName="accent-icon-muted" />
      </View>
      {activity ? (
        <View className="flex-row gap-0.5 rounded-xl bg-subtle py-2">
          {activity.cells.map(([label, value]) => (
            <View key={label} className="min-w-0 flex-1 items-center gap-0.5">
              <Text className="font-t3-semibold text-sm text-foreground">{value}</Text>
              <Text
                className="text-2xs text-foreground-muted"
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {label}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {day === 0 && summary.workload ? (
        <Text className="text-xs text-foreground-secondary" numberOfLines={1}>
          {summary.workload}
        </Text>
      ) : null}
      {day === 0 && summary.alert ? (
        <Text numberOfLines={2} className="text-xs text-warning-foreground">
          {summary.alert}
        </Text>
      ) : null}
      {activity?.highlight && (day !== 0 || activity.highlight !== summary.alert) ? (
        <Text className="text-xs text-foreground-secondary" numberOfLines={3}>
          {activity.highlight}
        </Text>
      ) : null}
    </Pressable>
  );
}
