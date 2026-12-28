import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  botDailyStats,
  botReportRecords,
  botStatusLabel,
  botWorkSummary,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { BotAvatarBadge } from "~/components/t4/bots/BotAvatarBadge";
import { Button, InlineButton } from "~/components/ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import {
  useScopedBotsIndex,
  useThreadBotDispatchedTasks,
  type ScopedBotRecord,
} from "~/state/proactiveBots";
import { buildThreadRouteParams } from "~/threadRoutes";

export function BotDailyReport(props: {
  readonly environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { allBots } = useScopedBotsIndex();
  const records = botReportRecords(allBots, props.environments);
  const [reportOpen, setReportOpen] = useState(false);
  const [day, setDay] = useState(0);
  if (!records.length) return null;
  return (
    <div className="mt-5 flex justify-end text-sm">
      <InlineButton
        tone="muted"
        onClick={() => {
          setDay(0);
          setReportOpen(true);
        }}
      >
        {gt`Bot daily report`}
        <ChevronRightIcon aria-hidden className="size-3.5" />
      </InlineButton>
      <Dialog open={reportOpen} onOpenChange={setReportOpen}>
        <DialogPopup className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{gt`Daily report`}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="mb-3 flex items-center gap-1">
              {[gt`Today`, gt`Yesterday`].map((title, i) => (
                <Button
                  key={title}
                  type="button"
                  aria-pressed={day === i}
                  variant={day === i ? "secondary" : "ghost"}
                  size="sm"
                  onClick={() => setDay(i)}
                >
                  {title}
                </Button>
              ))}
            </div>
            <div className="divide-y divide-border/60">
              {reportOpen
                ? records.map((record) => (
                    <BotReportRow
                      key={record.threadKey}
                      record={record}
                      day={day}
                      onOpen={(target) => {
                        setReportOpen(false);
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(target),
                        });
                      }}
                    />
                  ))
                : null}
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

function BotReportRow({
  record,
  day,
  onOpen,
}: {
  record: ScopedBotRecord;
  day: number;
  onOpen: (target: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { bot, environmentId, dutyStatus: status } = record;
  const activity = botDailyStats(bot, day, m);
  const tasks = useThreadBotDispatchedTasks(environmentId, bot.threadId);
  const summary = botWorkSummary(record, tasks, m);
  return (
    <button
      type="button"
      className="flex w-full min-w-0 cursor-pointer flex-col gap-2 rounded-lg px-2.5 py-3 text-left hover:bg-muted/60"
      onClick={() => onOpen(scopeThreadRef(environmentId, bot.threadId))}
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        <BotAvatarBadge
          {...bot}
          seed={bot.threadId}
          environmentId={environmentId}
          size="md"
          status={status}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{bot.name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {record.environmentLabel} / {activity?.day ?? gt`Update required`}
          </span>
        </span>
        {day === 0 ? (
          <span className="flex max-w-[48%] flex-col items-end text-xs text-muted-foreground">
            <span className={summary.alert ? "text-warning" : undefined}>
              {status !== "armed" ? botStatusLabel(status, m) : summary.state}
            </span>
            <span className="max-w-full truncate tabular-nums">{summary.budget}</span>
          </span>
        ) : null}
        <ChevronRightIcon className="size-4 text-muted-foreground" />
      </span>
      {activity ? (
        <span className="grid w-full grid-cols-5 rounded-lg bg-muted/50 py-2">
          {activity.cells.map(([label, value]) => (
            <span key={label} className="flex min-w-0 flex-col items-center gap-0.5 px-1">
              <span className="text-sm font-medium tabular-nums">{value}</span>
              <span
                className="max-w-full truncate text-2xs text-muted-foreground"
                aria-label={label}
              >
                {label}
              </span>
            </span>
          ))}
        </span>
      ) : null}
      {day === 0 && summary.workload ? (
        <span className="max-w-full truncate text-xs text-muted-foreground">
          {summary.workload}
        </span>
      ) : null}
      {day === 0 && summary.alert ? (
        <span className="max-w-full truncate text-xs text-warning">{summary.alert}</span>
      ) : null}
      {activity?.highlight && (day !== 0 || activity.highlight !== summary.alert) ? (
        <span className="line-clamp-2 text-xs text-muted-foreground">{activity.highlight}</span>
      ) : null}
    </button>
  );
}
