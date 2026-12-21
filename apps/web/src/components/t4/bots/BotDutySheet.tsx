import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { formatBotAutonomyLabel } from "@t3tools/client-runtime/t4/proactive-bots";
import {
  formatBotPlaybookLabel,
  recommendBotPlaybookId,
  T4_BOT_PLAYBOOKS,
  type T4BotPlaybookId,
  type T4BotPlaybookPreset,
} from "@t3tools/client-runtime/t4/proactive-bot-playbooks";
import {
  AuthOrchestrationOperateScope,
  T4_BOT_CHARTER_MAX_BYTES,
  T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR,
  T4_BOT_PINBOARD_MAX_BYTES,
  utf8ByteLength,
  type EnvironmentId,
  type ProjectId,
  type T4Bot,
  type T4BotAutonomyLevel,
  type T4BotSentinel,
  type T4BotTrustLevel,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  ClockIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  proactiveBotsEnvironment,
  useEnvironmentSupportsProactiveBots,
  useThreadBot,
  useThreadBotOpenInbox,
  useThreadBotSentinels,
} from "~/state/proactiveBots";
import { useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

const AUTONOMY_LEVELS: ReadonlyArray<T4BotAutonomyLevel> = ["observe", "bounded", "autonomous"];

function BotDutyForm(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projectHint: string | null;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly bot: T4Bot | null;
  readonly sentinels: ReadonlyArray<T4BotSentinel>;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { bot } = props;

  const upsertBot = useAtomCommand(proactiveBotsEnvironment.upsert, { reportFailure: false });
  const demoteBot = useAtomCommand(proactiveBotsEnvironment.demote, { reportFailure: false });
  const undoPinboard = useAtomCommand(proactiveBotsEnvironment.undoPinboard, {
    reportFailure: false,
  });
  const upsertSentinel = useAtomCommand(proactiveBotsEnvironment.upsertSentinel, {
    reportFailure: false,
  });
  const removeSentinel = useAtomCommand(proactiveBotsEnvironment.removeSentinel, {
    reportFailure: false,
  });

  const [draftName, setDraftName] = useState<string | null>(null);
  const [draftAutonomy, setDraftAutonomy] = useState<T4BotAutonomyLevel | null>(null);
  const [draftCharter, setDraftCharter] = useState<string | null>(null);
  const [draftPinboard, setDraftPinboard] = useState<string | null>(null);
  const [draftMaxWakes, setDraftMaxWakes] = useState<string | null>(null);
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<T4BotPlaybookId | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);

  const recommendedPlaybookId = recommendBotPlaybookId(props.projectHint ?? props.threadTitle);
  const selectedPlaybook =
    selectedPlaybookId === null
      ? null
      : (T4_BOT_PLAYBOOKS.find((item) => item.id === selectedPlaybookId) ?? null);

  const applyPlaybook = (playbook: T4BotPlaybookPreset) => {
    setSelectedPlaybookId(playbook.id);
    setDraftName(playbook.defaultBotName);
    setDraftAutonomy(playbook.autonomyLevel);
    setDraftMaxWakes(String(playbook.maxWakesPerHour));
    setDraftCharter(playbook.charterMd);
    setDraftPinboard(playbook.pinboardMd);
  };

  const [addingProbe, setAddingProbe] = useState(false);
  const [probeKey, setProbeKey] = useState("upstream-head");
  const [probeCommand, setProbeCommand] = useState("");
  const [probeIntervalSec, setProbeIntervalSec] = useState("900");
  const [probeTrust, setProbeTrust] = useState<T4BotTrustLevel>("trusted");

  const name = draftName ?? bot?.name ?? (props.threadTitle || "Proactive Bot");
  const autonomyLevel = draftAutonomy ?? bot?.autonomyLevel ?? "bounded";
  const charterMd = draftCharter ?? bot?.charterMd ?? "";
  const pinboardMd = draftPinboard ?? bot?.pinboardMd ?? "";
  const maxWakesStr =
    draftMaxWakes ?? String(bot?.maxWakesPerHour ?? T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR);

  const charterBytes = utf8ByteLength(charterMd);
  const pinboardBytes = utf8ByteLength(pinboardMd);
  const overBudget =
    charterBytes > T4_BOT_CHARTER_MAX_BYTES || pinboardBytes > T4_BOT_PINBOARD_MAX_BYTES;

  const handleSave = async (overrideEnabled?: boolean) => {
    const parsedMaxWakes = Math.max(
      1,
      Math.min(60, Number.parseInt(maxWakesStr, 10) || T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR),
    );
    setBusy(true);
    const result = await upsertBot({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        ...(props.projectId ? { projectId: props.projectId } : {}),
        name: name.trim() || "Proactive Bot",
        enabled: overrideEnabled ?? bot?.enabled ?? true,
        autonomyLevel,
        charterMd,
        pinboardMd,
        maxWakesPerHour: parsedMaxWakes,
        ...(bot
          ? { expectedCharterRev: bot.charterRev, expectedPinboardRev: bot.pinboardRev }
          : {}),
      },
    });
    if (result._tag === "Failure") {
      setBusy(false);
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not save Bot Duty`,
        description: err instanceof Error ? err.message : gt`Try again.`,
      });
      return;
    }
    if (
      selectedPlaybook?.sentinel &&
      !props.sentinels.some(
        (existing) =>
          existing.kind === "scheduled_gate" &&
          existing.sentinelKey === selectedPlaybook.sentinel?.sentinelKey,
      )
    ) {
      await upsertSentinel({
        environmentId: props.environmentId,
        input: {
          botThreadId: props.threadId,
          kind: "scheduled_gate",
          sentinelKey: selectedPlaybook.sentinel.sentinelKey,
          gateCommand: selectedPlaybook.sentinel.gateCommand,
          intervalSeconds: selectedPlaybook.sentinel.intervalSeconds,
          trustLevel: selectedPlaybook.sentinel.trustLevel,
          state: "active",
          nextDueAt: new Date(Date.now() + 5_000).toISOString(),
        },
      });
    }
    setBusy(false);
    setDraftName(null);
    setDraftAutonomy(null);
    setDraftCharter(null);
    setDraftPinboard(null);
    setDraftMaxWakes(null);
    setSelectedPlaybookId(null);
    toastManager.add({
      type: "success",
      title: bot ? gt`Bot Duty updated` : gt`Promoted thread to Proactive Bot`,
    });
  };

  const handleUndoPinboard = async () => {
    if (!bot) return;
    setBusy(true);
    const result = await undoPinboard({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        expectedPinboardRev: bot.pinboardRev,
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not undo PinBoard`,
        description: err instanceof Error ? err.message : gt`Try again.`,
      });
      return;
    }
    setDraftPinboard(null);
    toastManager.add({ type: "success", title: gt`Reverted PinBoard to previous revision` });
  };

  const handleRemoveBot = async () => {
    setBusy(true);
    const result = await demoteBot({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, remove: true },
    });
    setBusy(false);
    setConfirmRemoveOpen(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not remove Bot Duty`,
        description: err instanceof Error ? err.message : gt`Try again.`,
      });
      return;
    }
    toastManager.add({ type: "success", title: gt`Returned thread to normal session` });
  };

  const handleAddProbe = async () => {
    const trimmedKey = probeKey.trim();
    const trimmedCmd = probeCommand.trim();
    const interval = Math.max(30, Number.parseInt(probeIntervalSec, 10) || 900);
    if (!trimmedKey || !trimmedCmd) return;
    setBusy(true);
    const result = await upsertSentinel({
      environmentId: props.environmentId,
      input: {
        botThreadId: props.threadId,
        kind: "scheduled_gate",
        sentinelKey: trimmedKey,
        gateCommand: trimmedCmd,
        intervalSeconds: interval,
        trustLevel: probeTrust,
        state: "active",
        nextDueAt: new Date(Date.now() + 5_000).toISOString(),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const err = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not save sentinel probe`,
        description: err instanceof Error ? err.message : gt`Try again.`,
      });
      return;
    }
    setProbeCommand("");
    setAddingProbe(false);
  };

  const handleDeleteSentinel = async (sentinel: T4BotSentinel) => {
    setBusy(true);
    await removeSentinel({
      environmentId: props.environmentId,
      input: { botThreadId: props.threadId, sentinelId: sentinel.id },
    });
    setBusy(false);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-card p-3">
        <div className="flex items-center gap-2">
          <Badge variant={bot?.enabled ? "success" : "secondary"} size="sm">
            {bot === null ? gt`Inactive` : bot.enabled ? gt`Active Bot` : gt`Paused`}
          </Badge>
          {bot ? (
            <span className="text-xs text-muted-foreground tabular-nums">
              {gt`Wakes: ${{ used: bot.wakesLastHour }}/${{ cap: bot.maxWakesPerHour }} per hr`}
            </span>
          ) : null}
        </div>
        {bot && props.canOperate ? (
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void handleSave(!bot.enabled)}
            >
              {bot.enabled ? (
                <>
                  <PauseIcon className="size-3" />
                  <span>
                    <T>Pause</T>
                  </span>
                </>
              ) : (
                <>
                  <PlayIcon className="size-3" />
                  <span>
                    <T>Resume</T>
                  </span>
                </>
              )}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => setConfirmRemoveOpen(true)}
            >
              <Trash2Icon className="size-3.5" />
            </Button>
          </div>
        ) : null}
      </div>

      {props.canOperate ? (
        <div className="flex flex-col gap-1.5">
          <Label>
            <T>Quick playbooks (1-click Charter, PinBoard & 0-token probe)</T>
          </Label>
          <div className="flex flex-wrap gap-1.5">
            {T4_BOT_PLAYBOOKS.map((playbook) => (
              <Button
                key={playbook.id}
                type="button"
                size="xs"
                variant={
                  selectedPlaybookId === playbook.id
                    ? "default"
                    : recommendedPlaybookId === playbook.id
                      ? "secondary"
                      : "outline"
                }
                disabled={busy}
                onClick={() => applyPlaybook(playbook)}
              >
                <ZapIcon className="size-3" />
                <span>{formatBotPlaybookLabel(playbook.id, m)}</span>
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-[1fr_7.5rem]">
        <div className="flex flex-col gap-1.5">
          <Label>
            <T>Bot name</T>
          </Label>
          <Input
            value={name}
            disabled={!props.canOperate || busy}
            onChange={(event) => setDraftName(event.currentTarget.value)}
            placeholder={gt`e.g. T4 Upstream Sync Manager`}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label>
            <T>Max wakes / hr</T>
          </Label>
          <Input
            type="number"
            min={1}
            max={60}
            value={maxWakesStr}
            disabled={!props.canOperate || busy}
            onChange={(event) => setDraftMaxWakes(event.currentTarget.value)}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label>
          <T>Autonomy level</T>
        </Label>
        <div className="flex flex-wrap gap-1.5">
          {AUTONOMY_LEVELS.map((level) => (
            <Button
              key={level}
              type="button"
              size="xs"
              variant={autonomyLevel === level ? "default" : "outline"}
              disabled={!props.canOperate || busy}
              onClick={() => setDraftAutonomy(level)}
            >
              {formatBotAutonomyLabel(level, m)}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label>
            <T>Charter (User-only rules & redlines)</T>
          </Label>
          <span className="font-mono text-2xs text-muted-foreground tabular-nums">
            {`${charterBytes} / ${T4_BOT_CHARTER_MAX_BYTES} B`}
          </span>
        </div>
        <Textarea
          rows={5}
          value={charterMd}
          disabled={!props.canOperate || busy}
          onChange={(event) => setDraftCharter(event.currentTarget.value)}
          placeholder={gt`Define mission goals, routine actions allowed without asking, and redlines (release, payment, public reply) that require a Decision Card.`}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Label>
              <T>PinBoard (Bot working memory)</T>
            </Label>
            {bot ? (
              <Badge variant="outline" size="sm">
                {`v${bot.pinboardRev}`}
              </Badge>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {bot && bot.pinboardHistory.length > 0 && props.canOperate ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void handleUndoPinboard()}
              >
                <RotateCcwIcon className="size-3" />
                <span>
                  <T>Undo</T>
                </span>
              </Button>
            ) : null}
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {`${pinboardBytes} / ${T4_BOT_PINBOARD_MAX_BYTES} B`}
            </span>
          </div>
        </div>
        <Textarea
          rows={4}
          value={pinboardMd}
          disabled={!props.canOperate || busy}
          onChange={(event) => setDraftPinboard(event.currentTarget.value)}
          placeholder={gt`Standing notes, temporary release holds, or domain thresholds maintained with the Bot via CAS.`}
        />
      </div>

      {props.canOperate ? (
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            disabled={busy || overBudget}
            onClick={() => void handleSave()}
          >
            <span>{bot ? gt`Save Bot Duty` : gt`Enable Bot Duty`}</span>
          </Button>
        </div>
      ) : null}

      {bot ? (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              <T>Zero-Token Sentinels & Dynamic Alarms</T>
            </span>
            {props.canOperate ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => setAddingProbe((current) => !current)}
              >
                <PlusIcon className="size-3" />
                <span>
                  <T>Add probe</T>
                </span>
              </Button>
            ) : null}
          </div>

          {addingProbe && props.canOperate ? (
            <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <Input
                  size="sm"
                  value={probeKey}
                  onChange={(event) => setProbeKey(event.currentTarget.value)}
                  placeholder={gt`Key (e.g. upstream-head)`}
                  aria-label={gt`Sentinel key`}
                />
                <Input
                  size="sm"
                  type="number"
                  min={30}
                  value={probeIntervalSec}
                  onChange={(event) => setProbeIntervalSec(event.currentTarget.value)}
                  placeholder={gt`Interval seconds (e.g. 900)`}
                  aria-label={gt`Probe interval in seconds`}
                />
              </div>
              <Input
                size="sm"
                value={probeCommand}
                onChange={(event) => setProbeCommand(event.currentTarget.value)}
                placeholder={gt`0-token fingerprint command (e.g. git ls-remote upstream refs/heads/main)`}
                aria-label={gt`Probe command`}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant={probeTrust === "trusted" ? "secondary" : "outline"}
                    onClick={() => setProbeTrust("trusted")}
                  >
                    <T>Trusted</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={probeTrust === "untrusted_external" ? "warning-outline" : "outline"}
                    onClick={() => setProbeTrust("untrusted_external")}
                  >
                    <T>Untrusted external</T>
                  </Button>
                </div>
                <Button
                  type="button"
                  size="xs"
                  disabled={busy || !probeKey.trim() || !probeCommand.trim()}
                  onClick={() => void handleAddProbe()}
                >
                  <T>Save probe</T>
                </Button>
              </div>
            </div>
          ) : null}

          {props.sentinels.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              <T>
                No sentinels or alarms yet. Add a 0-token probe above, or let the Bot schedule
                dynamic follow-up alarms with t4_bot_set_alarm.
              </T>
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {props.sentinels.map((sentinel) => (
                <div
                  key={sentinel.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-card p-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-foreground">{sentinel.sentinelKey}</span>
                      <Badge variant="outline" size="sm">
                        {sentinel.kind}
                      </Badge>
                      <Badge
                        variant={
                          sentinel.consecutiveFailures > 0
                            ? "destructive"
                            : sentinel.state === "active"
                              ? "success"
                              : "secondary"
                        }
                        size="sm"
                      >
                        {sentinel.state}
                      </Badge>
                      {sentinel.trustLevel === "untrusted_external" ? (
                        <Badge variant="warning" size="sm">
                          <T>Untrusted</T>
                        </Badge>
                      ) : null}
                    </div>
                    {sentinel.gateCommand ? (
                      <p className="mt-1 truncate font-mono text-2xs text-muted-foreground">
                        {sentinel.gateCommand}
                      </p>
                    ) : null}
                    {sentinel.alarmReason ? (
                      <p className="mt-1 text-muted-foreground">{sentinel.alarmReason}</p>
                    ) : null}
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-2xs text-muted-foreground">
                      {sentinel.cursorValue ? (
                        <span className="max-w-48 truncate font-mono">
                          {`cursor: ${sentinel.cursorValue}`}
                        </span>
                      ) : null}
                      {sentinel.lastCheckedAt ? (
                        <span className="inline-flex items-center gap-1">
                          <ClockIcon className="size-3" />
                          <T>
                            Checked{" "}
                            <Var>{new Date(sentinel.lastCheckedAt).toLocaleTimeString()}</Var>
                          </T>
                        </span>
                      ) : null}
                      {sentinel.nextDueAt && sentinel.state === "active" ? (
                        <span>
                          <T>
                            Next <Var>{new Date(sentinel.nextDueAt).toLocaleTimeString()}</Var>
                          </T>
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {props.canOperate ? (
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Delete sentinel`}
                      disabled={busy}
                      onClick={() => void handleDeleteSentinel(sentinel)}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      <AlertDialog open={confirmRemoveOpen} onOpenChange={setConfirmRemoveOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Remove Bot Duty from this thread?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This returns the thread to an ordinary session and deletes its sentinels, alarms,
                and inbox cards. Conversation messages stay intact.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button type="button" variant="outline" size="sm" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => void handleRemoveBot()}
            >
              <T>Remove Bot Duty</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

export function BotDutyHeaderTrigger(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projectHint?: string | null;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const supported = useEnvironmentSupportsProactiveBots(props.environmentId);
  const bot = useThreadBot(props.environmentId, props.threadId);
  const sentinels = useThreadBotSentinels(props.environmentId, props.threadId);
  const openInbox = useThreadBotOpenInbox(props.environmentId, props.threadId);
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);

  if (!supported) return null;

  const urgentCount = openInbox.filter((item) => item.level !== "digest").length;

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            bot ? (
              <Button
                type="button"
                size="xs"
                variant={
                  urgentCount > 0 ? "warning-outline" : bot.enabled ? "secondary" : "outline"
                }
                aria-label={gt`Proactive Bot Duty`}
                onClick={() => setOpen(true)}
              />
            ) : (
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Promote to Proactive Bot`}
                onClick={() => setOpen(true)}
              />
            )
          }
        >
          <BotIcon className="size-3.5" />
          {bot ? (
            <span>
              {urgentCount > 0
                ? `${bot.name} (${urgentCount})`
                : bot.enabled
                  ? gt`Bot`
                  : gt`Bot paused`}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="bottom">
          {bot ? (
            <T>Edit Proactive Bot Charter, PinBoard & sentinels</T>
          ) : (
            <T>Promote thread to Proactive Bot</T>
          )}
        </TooltipPopup>
      </Tooltip>

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetPopup side="right" layer="dialog" className="w-full max-w-lg">
          <SheetHeader>
            <SheetTitle>
              <span className="inline-flex min-w-0 items-center gap-2">
                <BotIcon className="size-4 shrink-0 text-success-foreground" />
                <span className="truncate">
                  <T>Proactive Bot Duty</T>
                </span>
              </span>
            </SheetTitle>
            <SheetDescription>
              <T>
                Zero-hook session promotion with Prefix-Cache Charter & PinBoard, 0-token sentinels,
                and snapshot-bound decision cards.
              </T>
            </SheetDescription>
          </SheetHeader>
          <BotDutyForm
            environmentId={props.environmentId}
            projectId={props.projectId}
            projectHint={props.projectHint ?? null}
            threadId={props.threadId}
            threadTitle={props.threadTitle}
            bot={bot}
            sentinels={sentinels}
            canOperate={canOperate}
          />
        </SheetPopup>
      </Sheet>
    </>
  );
}
