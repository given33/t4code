import { useQuietThreadShell } from "~/state/entities";
import { openBotDutySheetForThread } from "~/state/proactiveBots";
import { BotActiveWorkBar, LatestDecision } from "./BotOperations";
import { useNavigate } from "@tanstack/react-router";
import { buildThreadRouteParams } from "~/threadRoutes";
import { BotAvatarBadge } from "./BotAvatarBadge";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  botDeadline,
  botInboxAnswer,
  botInboxPage,
  botInboxCopyText,
  type BotInboxPager,
  type BotInboxDraft,
  formatBotAutonomyLabel,
  botSummarySpans,
  formatBotInboxLevelLabel,
  type ScopedBotHeartbeatSummary,
  type ScopedBotInboxCard,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ActivityIcon,
  BellOffIcon,
  CopyIcon,
  InfoIcon,
  EllipsisIcon,
  MessageSquareIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClockIcon,
  ArrowUpRightIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Textarea } from "~/components/ui/textarea";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { RadioGroup, Radio } from "~/components/ui/radio-group";
import { requestConfirmDialog } from "~/confirmDialog";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import {
  proactiveBotsEnvironment,
  useAggregatedProactiveBots,
  useThreadBot,
  useThreadBotOpenInbox,
} from "~/state/proactiveBots";
import { useAtomCommand } from "~/state/use-atom-command";

function BotInboxDecisionCard(props: {
  readonly card: ScopedBotInboxCard;
  readonly pager?: BotInboxPager;
  readonly showEnvironmentLabel?: boolean;
  readonly onOpenThread?: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card, pager, onOpenThread } = props;
  const { item } = card;
  const bot = useThreadBot(card.environmentId, item.botThreadId);
  const canRespond = useAtomValue(
    proactiveBotsEnvironment.respondInbox.permissionAtom(card.environmentId),
  );
  const canAck = useAtomValue(
    proactiveBotsEnvironment.ackInboxDelivery.permissionAtom(card.environmentId),
  );
  const canSchedule = useAtomValue(
    proactiveBotsEnvironment.schedule.permissionAtom(card.environmentId),
  );
  const respond = useAtomCommand(proactiveBotsEnvironment.respondInbox, { reportFailure: false });
  const ackDelivery = useAtomCommand(proactiveBotsEnvironment.ackInboxDelivery);
  const schedule = useAtomCommand(proactiveBotsEnvironment.schedule);
  const [drafts, setDrafts] = useState<Record<string, BotInboxDraft>>({});
  const [collapsed, setCollapsed] = useState(false);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const draft = drafts[item.id] ?? {};
  const answer = botInboxAnswer(item, draft);
  const destructive = item.options.some((opt) => opt.id === draft.choice && opt.destructive);
  const retrying = item.deliveryStatus === "failed_retrying";
  const showDetails = detailsId === item.id;
  const name = props.showEnvironmentLabel
    ? `${card.environmentLabel} / ${card.botName}`
    : card.botName;
  const openLabel =
    item.resumeThreadId && item.resumeThreadId !== item.botThreadId ? gt`Open task` : gt`Open Bot`;
  const toggleLabel = collapsed ? gt`Expand` : gt`Collapse`;
  const edit = (patch: BotInboxDraft) => {
    pager?.select(item.id);
    setDrafts((all) => ({ ...all, [item.id]: { ...all[item.id], ...patch } }));
  };

  const submitAnswer = async () => {
    if (busy || !canRespond || !answer) return;
    setBusy(true);
    const send = (acknowledgeDrift: boolean) =>
      respond({
        environmentId: card.environmentId,
        input: { ...answer, ...(acknowledgeDrift ? { acknowledgeDrift: true } : {}) },
      });
    let result = await send(false);
    if (result._tag === "Success" && result.value.requiresDriftConfirmation) {
      const confirm = await requestConfirmDialog(
        gt`The task has changed. Confirm this choice anyway?`,
        {
          initialFocus: "cancel",
          variant: destructive ? "destructive" : "default",
          details: (
            <div className="space-y-1 text-sm wrap-anywhere">
              <p>{item.title}</p>
              <p className="font-medium">
                {item.options.find((opt) => opt.id === answer.selectedOptionId)?.label}
              </p>
              {answer.answerNote ? <p>{answer.answerNote}</p> : null}
              {result.value.currentSnapshotFingerprint ? (
                <p className="font-mono text-xs text-muted-foreground">
                  {result.value.currentSnapshotFingerprint}
                </p>
              ) : null}
            </div>
          ),
        },
      );
      if (confirm) result = await send(true);
    }
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const err = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not submit Bot decision`,
        description: err instanceof Error ? err.message : gt`Try again.`,
      });
    }
  };
  const snooze = async (delay: "hour" | "morning") => {
    setBusy(true);
    await schedule({
      environmentId: card.environmentId,
      input: { kind: "snooze", inboxId: item.id, until: botDeadline(delay) },
    });
    setBusy(false);
  };
  const confirmPushReceipt = async () => {
    setBusy(true);
    await ackDelivery({ environmentId: card.environmentId, input: { inboxIds: [item.id] } });
    setBusy(false);
  };
  const { copyToClipboard } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Copied` }),
    onError: () => toastManager.add({ type: "error", title: gt`Copy failed` }),
  });
  const identityClass = cn(
    "inline-flex min-w-0 items-center gap-1.5 rounded-full py-1",
    !collapsed && "bg-foreground/6 ps-1 pe-2.5 text-foreground/85 dark:bg-foreground/10",
  );
  const identity = (
    <>
      <BotAvatarBadge
        name={card.botName}
        seed={item.botThreadId}
        environmentId={card.environmentId}
        avatar={bot?.avatar}
        avatarText={bot?.avatarText}
        avatarColor={bot?.avatarColor}
        size="inline"
      />
      <span className="truncate">{collapsed ? item.title : name}</span>
    </>
  );

  return (
    <section
      data-bot-inbox={item.id}
      aria-label={item.title}
      aria-busy={busy}
      className={cn(
        "@container flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-card text-card-foreground shadow-xs",
        item.level === "critical" ? "border-destructive/45" : "border-border",
        pager && "max-h-[min(46dvh,27rem)]",
      )}
    >
      <header
        className={cn(
          "flex shrink-0 items-center gap-2 ps-4 pe-3 text-xs leading-4 font-medium text-muted-foreground",
          collapsed ? "py-2" : "pt-3 pb-2",
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {collapsed || onOpenThread ? (
            <button
              type="button"
              className={cn(
                identityClass,
                "cursor-pointer transition-colors hover:text-foreground",
                !collapsed && "hover:bg-foreground/10 dark:hover:bg-foreground/15",
              )}
              onClick={() =>
                collapsed
                  ? setCollapsed(false)
                  : onOpenThread?.(scopeThreadRef(card.environmentId, item.botThreadId))
              }
            >
              {identity}
            </button>
          ) : (
            <span className={identityClass}>{identity}</span>
          )}
          {!collapsed ? (
            <span
              className={cn(
                "max-w-1/2 shrink-0 truncate",
                item.level === "critical" && "text-destructive-foreground",
                item.level === "decision" && "text-warning-foreground",
                item.level === "question" && "text-info-foreground",
              )}
            >
              {formatBotInboxLevelLabel(item.level, m)}
            </span>
          ) : null}
          {item.untrustedOrigin ? (
            <SharedTooltipTrigger
              label={gt`External trigger`}
              render={<span className="flex shrink-0 items-center gap-1 text-warning-foreground" />}
            >
              <ShieldAlertIcon className="size-4" aria-label={gt`External trigger`} />
              <span className="hidden @md:inline">
                <T>External trigger</T>
              </span>
            </SharedTooltipTrigger>
          ) : null}
        </div>
        {pager && pager.count > 1 ? (
          <div className="flex shrink-0 items-center gap-0.5 tabular-nums">
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Previous`}
              disabled={busy || !pager.previous}
              onClick={() => pager.previous && pager.select(pager.previous)}
            >
              <ChevronLeftIcon className="size-4" />
            </Button>
            <span aria-live="polite">
              {pager.position} / {pager.count}
            </span>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Next`}
              disabled={busy || !pager.next}
              onClick={() => pager.next && pager.select(pager.next)}
            >
              <ChevronRightIcon className="size-4" />
            </Button>
          </div>
        ) : null}
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`More actions`}
                aria-description={retrying ? gt`Push retrying` : undefined}
              />
            }
          >
            <EllipsisIcon className="size-4" />
          </MenuTrigger>
          <MenuPopup align="end">
            {onOpenThread ? (
              <MenuItem
                onClick={() =>
                  onOpenThread(
                    scopeThreadRef(card.environmentId, item.resumeThreadId ?? item.botThreadId),
                  )
                }
              >
                <ArrowUpRightIcon />
                {openLabel}
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => copyToClipboard(botInboxCopyText(item))}>
              <CopyIcon />
              {gt`Copy`}
            </MenuItem>
            {item.snapshotFingerprint ? (
              <MenuItem
                onClick={() => {
                  setDetailsId(showDetails ? null : item.id);
                  setCollapsed(false);
                }}
              >
                <InfoIcon />
                {showDetails ? gt`Hide details` : gt`Show details`}
              </MenuItem>
            ) : null}
            {retrying ? (
              <MenuGroup>
                <MenuSeparator />
                <MenuGroupLabel>
                  <T>Push retrying</T>
                </MenuGroupLabel>
                {canAck ? (
                  <MenuItem disabled={busy} onClick={() => void confirmPushReceipt()}>
                    <BellOffIcon />
                    {gt`Stop retrying this notification`}
                  </MenuItem>
                ) : null}
              </MenuGroup>
            ) : null}
          </MenuPopup>
        </Menu>
        {pager ? (
          <SharedTooltipTrigger
            label={toggleLabel}
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={toggleLabel}
                aria-expanded={!collapsed}
                onClick={() => setCollapsed(!collapsed)}
              />
            }
          >
            {collapsed ? (
              <ChevronUpIcon className="size-4" />
            ) : (
              <ChevronDownIcon className="size-4" />
            )}
          </SharedTooltipTrigger>
        ) : null}
      </header>

      {!collapsed ? (
        <>
          <div
            key={item.id}
            className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 pb-3.5"
          >
            <div className="space-y-1 wrap-anywhere select-text">
              <h3 dir="auto" className="text-base leading-6 font-semibold text-foreground">
                {item.title}
              </h3>
              <p
                dir="auto"
                className="text-sm leading-relaxed whitespace-pre-line text-muted-foreground"
              >
                {botSummarySpans(item.summaryMd).map(({ text, marks, start }) =>
                  marks.length === 0 ? (
                    text
                  ) : (
                    <span
                      key={start}
                      className={cn(
                        marks.includes("bold") && "font-semibold text-foreground",
                        marks.includes("code") && "font-mono",
                        marks.includes("strike") && "line-through",
                        marks.includes("italic") && "italic",
                      )}
                    >
                      {text}
                    </span>
                  ),
                )}
              </p>
              {showDetails && item.snapshotFingerprint ? (
                <p
                  dir="ltr"
                  className="rounded-md bg-muted px-2 py-1 font-mono text-xs text-muted-foreground"
                >
                  {item.snapshotFingerprint}
                </p>
              ) : null}
            </div>
            {item.options.length ? (
              <RadioGroup
                aria-label={item.title}
                disabled={busy || !canRespond}
                value={draft.choice ?? null}
                onValueChange={(value) => {
                  if (typeof value === "string") edit({ choice: value });
                }}
              >
                {item.options.map((opt) => (
                  <label
                    key={opt.id}
                    className={cn(
                      "flex min-w-0 items-start gap-2.5 rounded-lg border px-3 py-2 text-sm leading-5 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring",
                      !busy && canRespond && "cursor-pointer hover:bg-muted/60",
                      draft.choice !== opt.id
                        ? "border-border"
                        : opt.destructive
                          ? "border-destructive/50 bg-destructive/5"
                          : "border-primary/50 bg-primary/5",
                    )}
                  >
                    <Radio value={opt.id} className="mt-0.5" />
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      <span
                        dir="auto"
                        className={cn(
                          "block font-medium",
                          opt.destructive && "text-destructive-foreground",
                        )}
                      >
                        {opt.label}
                      </span>
                      {opt.description ? (
                        <span dir="auto" className="block text-xs text-muted-foreground">
                          {opt.description}
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </RadioGroup>
            ) : null}
            {canRespond && draft.showNote ? (
              <Textarea
                autoFocus
                size="sm"
                rows={2}
                maxLength={1000}
                disabled={busy}
                value={draft.note ?? ""}
                onChange={(event) => edit({ note: event.currentTarget.value })}
                placeholder={gt`Optional note for the Bot...`}
                aria-label={gt`Optional note for the Bot`}
              />
            ) : null}
          </div>
          {canRespond ? (
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border/65 ps-2.5 pe-4 py-2.5">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={busy}
                aria-expanded={!!draft.showNote}
                onClick={() => edit({ showNote: !draft.showNote })}
              >
                <MessageSquareIcon />
                {draft.showNote ? gt`Hide note` : gt`Add note`}
              </Button>
              {canSchedule && bot?.pausedUntil !== undefined && item.level !== "digest" ? (
                <Menu>
                  <MenuTrigger render={<Button size="xs" variant="ghost-muted" disabled={busy} />}>
                    <ClockIcon />
                    {gt`Later`}
                    <ChevronDownIcon className="size-3" />
                  </MenuTrigger>
                  <MenuPopup align="start">
                    <MenuItem onClick={() => void snooze("hour")}>{gt`1 hour`}</MenuItem>
                    <MenuItem
                      onClick={() => void snooze("morning")}
                    >{gt`Tomorrow at 9 AM`}</MenuItem>
                  </MenuPopup>
                </Menu>
              ) : null}
              <div className="ms-auto">
                <Button
                  size="sm"
                  variant={destructive ? "destructive" : "default"}
                  disabled={busy || !answer}
                  onClick={() => void submitAnswer()}
                >
                  {item.options.length
                    ? gt`Confirm choice`
                    : answer?.answerNote
                      ? gt`Send`
                      : gt`Got it`}
                </Button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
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
      <BotAvatarBadge
        {...summary.bot}
        seed={summary.bot.threadId}
        environmentId={summary.environmentId}
        size="xs"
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
  const navigate = useNavigate();
  const bot = useThreadBot(props.environmentId, props.threadId);
  const items = useThreadBotOpenInbox(props.environmentId, props.threadId);
  const [focus, select] = useState<string | null>(null);
  const page = botInboxPage(items, focus);
  const currentThread = useQuietThreadShell({
    environmentId: props.environmentId,
    threadId: props.threadId,
  });
  if (!page.item)
    return bot && currentThread ? (
      <>
        <BotActiveWorkBar
          environmentId={props.environmentId}
          threadId={props.threadId}
          onOpenTasks={() => openBotDutySheetForThread(currentThread, "tasks")}
        />
        <LatestDecision
          environmentId={props.environmentId}
          threadId={props.threadId}
          onOpen={() => openBotDutySheetForThread(currentThread, "tasks")}
        />
      </>
    ) : null;

  const item = page.item;
  return (
    <div className="w-full bg-background pb-2">
      <BotInboxDecisionCard
        key={`${props.environmentId}:${props.threadId}`}
        pager={{ ...page, select }}
        {...(item.resumeThreadId && item.resumeThreadId !== props.threadId
          ? {
              onOpenThread: (ref: ScopedThreadRef) =>
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(ref),
                }),
            }
          : {})}
        card={{
          environmentId: props.environmentId,
          environmentLabel: "",
          botName: bot?.name ?? "Bot",
          item,
        }}
      />
    </div>
  );
}
