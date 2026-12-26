import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  formatBotAutonomyLabel,
  formatBotInboxLevelLabel,
  type ScopedBotHeartbeatSummary,
  type ScopedBotInboxCard,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { T4BotInboxLevel } from "@t3tools/contracts/t4/bot";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  ExternalLinkIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import {
  proactiveBotsEnvironment,
  useAggregatedProactiveBots,
  useThreadBot,
  useThreadBotOpenInbox,
} from "~/state/proactiveBots";
import { useAtomCommand } from "~/state/use-atom-command";

function levelBadgeVariant(
  level: T4BotInboxLevel,
): "destructive" | "warning" | "info" | "secondary" {
  switch (level) {
    case "critical":
      return "destructive";
    case "decision":
      return "warning";
    case "question":
      return "info";
    case "digest":
      return "secondary";
  }
}

export function BotInboxDecisionCard(props: {
  readonly card: ScopedBotInboxCard;
  readonly showEnvironmentLabel?: boolean;
  readonly onOpenThread?: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card } = props;
  const { item } = card;
  const canRespond = useAtomValue(
    proactiveBotsEnvironment.respondInbox.permissionAtom(card.environmentId),
  );
  const respond = useAtomCommand(proactiveBotsEnvironment.respondInbox, { reportFailure: false });
  const ackDelivery = useAtomCommand(proactiveBotsEnvironment.ackInboxDelivery, {
    reportFailure: false,
  });
  const [note, setNote] = useState("");
  const [showNote, setShowNote] = useState(false);
  const [busyOptionId, setBusyOptionId] = useState<string | null>(null);
  const [pendingDriftConfirmation, setPendingDriftConfirmation] = useState<{
    readonly selectedOptionId: string | null;
    readonly currentFingerprint: string | null;
  } | null>(null);

  const submitAnswer = async (selectedOptionId: string | null, acknowledgeDrift = false) => {
    setBusyOptionId(selectedOptionId ?? "__ack__");
    const trimmedNote = note.trim();
    const result = await respond({
      environmentId: card.environmentId,
      input: {
        inboxId: item.id,
        selectedOptionId,
        ...(trimmedNote.length > 0 ? { answerNote: trimmedNote } : {}),
        ...(acknowledgeDrift ? { acknowledgeDrift: true } : {}),
      },
    });
    setBusyOptionId(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not submit Bot decision`,
        description: err instanceof Error ? err.message : gt`Try again.`,
      });
      return;
    }
    if (result.value.requiresDriftConfirmation) {
      setPendingDriftConfirmation({
        selectedOptionId,
        currentFingerprint: result.value.currentSnapshotFingerprint,
      });
      return;
    }
    setPendingDriftConfirmation(null);
  };

  const confirmPushReceipt = async () => {
    setBusyOptionId("__receipt__");
    await ackDelivery({
      environmentId: card.environmentId,
      input: { inboxIds: [item.id] },
    });
    setBusyOptionId(null);
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-xl border p-3",
        item.level === "critical"
          ? "border-destructive/40 bg-destructive/5"
          : item.level === "decision"
            ? "border-warning/40 bg-warning/5"
            : "border-border bg-card",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge variant={levelBadgeVariant(item.level)} size="sm">
            {formatBotInboxLevelLabel(item.level, m)}
          </Badge>
          {props.onOpenThread ? (
            <button
              type="button"
              className="inline-flex min-w-0 cursor-pointer items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              onClick={() =>
                props.onOpenThread?.(scopeThreadRef(card.environmentId, item.botThreadId))
              }
            >
              <BotIcon className="size-3.5 shrink-0" />
              <span className="truncate">
                {props.showEnvironmentLabel
                  ? `${card.environmentLabel} / ${card.botName}`
                  : card.botName}
              </span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <BotIcon className="size-3.5 shrink-0" />
              <span className="truncate">
                {props.showEnvironmentLabel
                  ? `${card.environmentLabel} / ${card.botName}`
                  : card.botName}
              </span>
            </span>
          )}
          {item.untrustedOrigin ? (
            <Badge variant="outline" size="sm">
              <ShieldAlertIcon className="size-3" />
              <T>External trigger</T>
            </Badge>
          ) : null}
          {item.deliveryStatus === "failed_retrying" ? (
            <Badge variant="destructive" size="sm">
              <AlertTriangleIcon className="size-3" />
              <T>Push retrying</T>
            </Badge>
          ) : null}
          {item.snapshotFingerprint ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">
              {item.snapshotFingerprint}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {item.deliveryStatus === "failed_retrying" && canRespond ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busyOptionId !== null}
              onClick={() => void confirmPushReceipt()}
            >
              <CheckIcon className="size-3" />
              <span>
                <T>Ack alert</T>
              </span>
            </Button>
          ) : null}
          {props.onOpenThread ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() =>
                props.onOpenThread?.(
                  scopeThreadRef(card.environmentId, item.resumeThreadId ?? item.botThreadId),
                )
              }
            >
              <span>
                {item.resumeThreadId && item.resumeThreadId !== item.botThreadId ? (
                  <T>Open task</T>
                ) : (
                  <T>Open Bot</T>
                )}
              </span>
              <ExternalLinkIcon className="size-3" />
            </Button>
          ) : null}
        </div>
      </div>

      <div className="min-w-0">
        <p className="text-sm font-medium text-foreground">{item.title}</p>
        <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-xs text-muted-foreground">
          {item.summaryMd}
        </p>
      </div>

      {canRespond ? (
        <div className="flex flex-col gap-2">
          {pendingDriftConfirmation ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/45 bg-warning/10 px-2.5 py-2 text-xs">
              <span className="min-w-0 flex-1 text-foreground">
                <T>
                  Snapshot changed since this card was created (now{" "}
                  <Var>{pendingDriftConfirmation.currentFingerprint ?? "updated"}</Var>). Approve
                  anyway?
                </T>
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={busyOptionId !== null}
                  onClick={() => setPendingDriftConfirmation(null)}
                >
                  <T>Cancel</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={busyOptionId !== null}
                  onClick={() => void submitAnswer(pendingDriftConfirmation.selectedOptionId, true)}
                >
                  <T>Confirm despite drift</T>
                </Button>
              </div>
            </div>
          ) : null}
          {showNote ? (
            <div className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <Input
                  size="sm"
                  value={note}
                  onChange={(event) => setNote(event.currentTarget.value)}
                  placeholder={gt`Optional note for the Bot...`}
                  aria-label={gt`Optional note for the Bot`}
                />
              </div>
              {item.options.length === 0 ? (
                <Button
                  type="button"
                  size="xs"
                  disabled={busyOptionId !== null}
                  onClick={() => void submitAnswer(null)}
                >
                  <T>Send</T>
                </Button>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1.5">
            {item.options.map((opt, idx) => (
              <Button
                key={opt.id}
                type="button"
                size="xs"
                variant={opt.destructive ? "destructive" : idx === 0 ? "default" : "outline"}
                disabled={busyOptionId !== null}
                title={opt.description}
                onClick={() => void submitAnswer(opt.id)}
              >
                <span>{opt.label}</span>
              </Button>
            ))}
            {item.options.length === 0 ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busyOptionId !== null}
                onClick={() => void submitAnswer(null)}
              >
                <CheckIcon className="size-3" />
                <span>
                  <T>Dismiss</T>
                </span>
              </Button>
            ) : null}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busyOptionId !== null}
              onClick={() => setShowNote((current) => !current)}
            >
              <span>{showNote ? gt`Hide note` : gt`Add note`}</span>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function HeartbeatPill(props: {
  readonly summary: ScopedBotHeartbeatSummary;
  readonly showEnvironmentLabel: boolean;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const m = useMessages();
  const { summary } = props;
  const checkedTime = summary.latestCheckedAt
    ? new Date(summary.latestCheckedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <button
      type="button"
      onClick={() =>
        props.onOpenThread(scopeThreadRef(summary.environmentId, summary.bot.threadId))
      }
      className={cn(
        "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors hover:bg-accent/50",
        summary.failingSentinelCount > 0
          ? "border-destructive/40 bg-destructive/5 text-foreground"
          : "border-border/70 bg-card text-muted-foreground hover:text-foreground",
      )}
    >
      <BotIcon
        className={cn(
          "size-3.5 shrink-0",
          summary.failingSentinelCount > 0 ? "text-destructive" : "text-success-foreground",
        )}
      />
      <span className="max-w-44 truncate font-medium text-foreground">
        {props.showEnvironmentLabel
          ? `${summary.environmentLabel} / ${summary.bot.name}`
          : summary.bot.name}
      </span>
      <span>/</span>
      <span>{formatBotAutonomyLabel(summary.bot.autonomyLevel, m)}</span>
      {checkedTime ? (
        <>
          <span>/</span>
          <span className="inline-flex items-center gap-1 tabular-nums">
            <ClockIcon className="size-3" />
            {checkedTime}
          </span>
        </>
      ) : null}
      <span className="tabular-nums opacity-75">
        {`${summary.bot.wakesLastHour}/${summary.bot.maxWakesPerHour}/h`}
      </span>
    </button>
  );
}

export function TaskBoardProactiveBotsStrip(props: {
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly showEnvironmentLabel: boolean;
  readonly onOpenThread: (ref: ScopedThreadRef) => void;
}) {
  const summary = useAggregatedProactiveBots(props.selectedEnvironmentId);
  const [collapsed, setCollapsed] = useState(false);
  const [showAllInbox, setShowAllInbox] = useState(false);
  const [showAllDigests, setShowAllDigests] = useState(false);

  if (
    summary.actionableInbox.length === 0 &&
    summary.botHeartbeats.length === 0 &&
    summary.openDigests.length === 0
  ) {
    return null;
  }

  return (
    <div className="mx-4 mt-1 mb-2 flex shrink-0 flex-col gap-2 rounded-xl border border-border/70 bg-card/50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <ActivityIcon className="size-3.5 text-success-foreground" />
            <T>Proactive Bots</T>
          </span>
          {summary.actionableInbox.length > 0 ? (
            <Badge variant="warning" size="sm">
              <T>
                <Var>{summary.actionableInbox.length}</Var> waiting for decision
              </T>
            </Badge>
          ) : null}
          {summary.undeliveredAlertCount > 0 ? (
            <Badge variant="destructive" size="sm">
              <T>
                <Var>{summary.undeliveredAlertCount}</Var> undelivered push alert
              </T>
            </Badge>
          ) : null}
          {summary.openDigests.length > 0 ? (
            <Badge variant="secondary" size="sm">
              <T>
                <Var>{summary.openDigests.length}</Var> digest
              </T>
            </Badge>
          ) : null}
        </div>

        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => setCollapsed((current) => !current)}
        >
          {collapsed ? (
            <>
              <span>
                <T>Show</T>
              </span>
              <ChevronDownIcon className="size-3.5" />
            </>
          ) : (
            <>
              <span>
                <T>Collapse</T>
              </span>
              <ChevronUpIcon className="size-3.5" />
            </>
          )}
        </Button>
      </div>

      {!collapsed && summary.botHeartbeats.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {summary.botHeartbeats.map((hb) => (
            <HeartbeatPill
              key={`${hb.environmentId}:${hb.bot.threadId}`}
              summary={hb}
              showEnvironmentLabel={props.showEnvironmentLabel}
              onOpenThread={props.onOpenThread}
            />
          ))}
        </div>
      ) : null}

      {!collapsed && summary.actionableInbox.length > 0 ? (
        <div className="flex flex-col gap-2">
          <div className="grid gap-2 md:grid-cols-2">
            {(showAllInbox ? summary.actionableInbox : summary.actionableInbox.slice(0, 4)).map(
              (card) => (
                <BotInboxDecisionCard
                  key={`${card.environmentId}:${card.item.id}`}
                  card={card}
                  showEnvironmentLabel={props.showEnvironmentLabel}
                  onOpenThread={props.onOpenThread}
                />
              ),
            )}
          </div>
          {summary.actionableInbox.length > 4 ? (
            <div className="flex justify-start">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setShowAllInbox((current) => !current)}
              >
                {showAllInbox ? (
                  <T>Show fewer</T>
                ) : (
                  <T>
                    Show all (<Var>{summary.actionableInbox.length}</Var>)
                  </T>
                )}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {!collapsed && summary.openDigests.length > 0 ? (
        <div className="flex flex-col gap-2">
          <span className="text-2xs font-medium text-muted-foreground">
            <T>Recent digests</T>
          </span>
          <div className="grid gap-2 md:grid-cols-2">
            {(showAllDigests ? summary.openDigests : summary.openDigests.slice(0, 2)).map(
              (card) => (
                <BotInboxDecisionCard
                  key={`${card.environmentId}:${card.item.id}`}
                  card={card}
                  showEnvironmentLabel={props.showEnvironmentLabel}
                  onOpenThread={props.onOpenThread}
                />
              ),
            )}
          </div>
          {summary.openDigests.length > 2 ? (
            <div className="flex justify-start">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => setShowAllDigests((current) => !current)}
              >
                {showAllDigests ? (
                  <T>Show fewer</T>
                ) : (
                  <T>
                    Show all (<Var>{summary.openDigests.length}</Var>)
                  </T>
                )}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ThreadBotInboxStack(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const bot = useThreadBot(props.environmentId, props.threadId);
  const items = useThreadBotOpenInbox(props.environmentId, props.threadId);
  const [showAll, setShowAll] = useState(false);
  const actionable = items.filter((item) => item.level !== "digest");
  if (actionable.length === 0) return null;

  return (
    <div className="mb-2 flex w-full flex-col gap-2">
      {(showAll ? actionable : actionable.slice(0, 2)).map((item) => (
        <BotInboxDecisionCard
          key={item.id}
          card={{
            environmentId: props.environmentId,
            environmentLabel: "",
            botName: bot?.name ?? "Bot",
            item,
          }}
        />
      ))}
      {actionable.length > 2 ? (
        <div className="flex justify-start">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => setShowAll((current) => !current)}
          >
            {showAll ? (
              <T>Show fewer</T>
            ) : (
              <T>
                Show all (<Var>{actionable.length}</Var>)
              </T>
            )}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
