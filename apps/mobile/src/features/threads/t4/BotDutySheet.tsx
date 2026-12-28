import { useAtomValue } from "@effect/atom-react";
import { environmentServerConfigsAtom } from "../../../state/server";
import { DutyTimes, CheckTrial, DecisionHistory } from "./BotOperations";
import { botTime } from "@t3tools/client-runtime/t4/proactive-bots";
import { useLocale } from "gt-react-native";
import { useOpenLinkedThread } from "../useOpenLinkedThread";
import type { BotDutyTab } from "@t3tools/client-runtime/t4/proactive-bots";
import { SelectableMarkdownText } from "../../../native/SelectableMarkdownText";
import { resolveMarkdownLinkPresentation } from "../../../lib/markdownLinks";
import { tryOpenWebLink } from "../../../lib/openExternalUrl";
import { useMarkdownPreviewStyles } from "../../files/FileMarkdownPreview";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  pickDefaultBotWinkfoldAvatar,
  type T4BotAvatar,
} from "@t3tools/client-runtime/t4/bot-avatar";
import {
  formatBotAutonomyLabel,
  type T4BotAvatarColor,
} from "@t3tools/client-runtime/t4/proactive-bots";
import {
  formatBotPlaybookDefaultName,
  formatBotPlaybookDefaultSubtitle,
  formatBotPlaybookLabel,
  pickDefaultBotAvatarColor,
  recommendBotPlaybookId,
  T4_BOT_PLAYBOOKS,
  type T4BotPlaybookId,
  type T4BotPlaybookPreset,
} from "@t3tools/client-runtime/t4/proactive-bot-playbooks";
import { classifyIdentitiesRealm } from "@t3tools/contracts/t4/realm";
import {
  T4_BOT_CHARTER_MAX_BYTES,
  T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR,
  T4_BOT_SHORT_NAME_MAX_LENGTH,
  T4_BOT_PINBOARD_MAX_BYTES,
  type T4BotAutonomyLevel,
  type T4BotSentinel,
  type T4BotTrustLevel,
} from "@t3tools/contracts/t4/bot";
import { utf8ByteLength } from "@t3tools/contracts/t4/projectTodo";
import {
  deriveDefaultBotSlug,
  isValidBotSlug,
  sanitizeBotSlugInput,
} from "@t3tools/shared/t4/botMentions";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { FormSection } from "../../../components/ui/FormSection";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListSection } from "../../../components/ui/ListSection";
import { SegmentedControl } from "../../../components/ui/SegmentedControl";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { useProjects } from "../../../state/entities";
import {
  proactiveBotsEnvironment,
  useMobileScopedBotsIndex,
  useThreadBot,
  useThreadBotSentinels,
} from "../../../state/proactiveBots";
import { useAtomCommand } from "../../../state/use-atom-command";
import { MobileBotHistory } from "./BotInboxCard";
import { MobileBotAvatar } from "../../bots/MobileBotAvatar";
import { MobileBotAvatarPicker } from "../../bots/MobileBotAvatarPicker";

export function BotDutySheet(props: {
  readonly initialTab?: BotDutyTab | undefined;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly projectHint?: string | null;
  readonly threadId: ThreadId;
  readonly threadTitle: string;
  readonly canOperate: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const bot = useThreadBot(props.environmentId, props.threadId);
  const styles = useMarkdownPreviewStyles();
  const openLink = (href: string) => {
    const link = resolveMarkdownLinkPresentation(href);
    if (link.href) void tryOpenWebLink(link.href, "markdown-link");
  };
  const sentinels = useThreadBotSentinels(props.environmentId, props.threadId);
  const allProjects = useProjects();
  const { environments } = useMobileScopedBotsIndex();
  const envProjects = allProjects.filter(
    (p) => p.environmentId === props.environmentId && !p.isScratch && p.archivedAt === null,
  );
  const currentAnchorProject =
    allProjects.find((p) => p.environmentId === props.environmentId && p.id === props.projectId) ??
    null;
  const defaultProjectIds: ReadonlyArray<ProjectId> =
    bot !== null
      ? bot.assignedProjectIds
      : props.projectId && !currentAnchorProject?.isScratch
        ? [props.projectId]
        : [];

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
  const [draftShortName, setDraftShortName] = useState<string | null>(null);
  const supportsShortName =
    useAtomValue(environmentServerConfigsAtom).get(props.environmentId)?.environment.capabilities
      .botShortNames === true;
  const [draftSlug, setDraftSlug] = useState<string | null>(null);
  const [draftRoleSubtitle, setDraftRoleSubtitle] = useState<string | null>(null);
  const [draftAvatar, setDraftAvatar] = useState<T4BotAvatar | null | undefined>(undefined);
  const [draftAvatarText, setDraftAvatarText] = useState<string | null>(null);
  const [draftAvatarColor, setDraftAvatarColor] = useState<T4BotAvatarColor | null>(null);
  const [draftProjectIds, setDraftProjectIds] = useState<ReadonlyArray<ProjectId> | null>(null);
  const [draftPeerEnvIds, setDraftPeerEnvIds] = useState<ReadonlyArray<EnvironmentId> | null>(null);
  const [draftAutonomy, setDraftAutonomy] = useState<T4BotAutonomyLevel | null>(null);
  const [draftCharter, setDraftCharter] = useState<{ text: string; rev: number } | null>(null);
  const [draftPinboard, setDraftPinboard] = useState<{ text: string; rev: number } | null>(null);
  const [draftMaxWakes, setDraftMaxWakes] = useState<string | null>(null);
  const [selectedPlaybookId, setSelectedPlaybookId] = useState<T4BotPlaybookId | null>(null);
  const [revisionConflictMessage, setRevisionConflictMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const recommendedPlaybookId = recommendBotPlaybookId(props.projectHint ?? props.threadTitle);
  const selectedPlaybook =
    selectedPlaybookId === null
      ? null
      : (T4_BOT_PLAYBOOKS.find((item) => item.id === selectedPlaybookId) ?? null);

  const editCharter = (text: string) =>
    setDraftCharter({ text, rev: draftCharter?.rev ?? bot?.charterRev ?? 0 });
  const editPinboard = (text: string) =>
    setDraftPinboard({ text, rev: draftPinboard?.rev ?? bot?.pinboardRev ?? 0 });
  const applyPlaybook = (playbook: T4BotPlaybookPreset) => {
    setSelectedPlaybookId(playbook.id);
    const localizedName = formatBotPlaybookDefaultName(playbook.id, m);
    const localizedSubtitle = formatBotPlaybookDefaultSubtitle(playbook.id, m);
    if (localizedName) setDraftName(localizedName);
    setDraftRoleSubtitle(localizedSubtitle);
    if (playbook.defaultAvatar !== null) setDraftAvatar(playbook.defaultAvatar);
    if (playbook.defaultAvatarText) setDraftAvatarText(playbook.defaultAvatarText);
    setDraftAvatarColor(playbook.defaultAvatarColor);
    setDraftProjectIds(
      playbook.defaultScope === "global"
        ? []
        : props.projectId && !currentAnchorProject?.isScratch
          ? [props.projectId]
          : [],
    );
    setDraftAutonomy(playbook.autonomyLevel);
    setDraftMaxWakes(String(playbook.maxWakesPerHour));
    editCharter(playbook.charterMd);
    editPinboard(playbook.pinboardMd);
  };

  const [addingProbe, setAddingProbe] = useState(false);
  const [probeKey, setProbeKey] = useState("health-check");
  const [probeCommand, setProbeCommand] = useState("");
  const [probeIntervalSec, setProbeIntervalSec] = useState("900");
  const [probeTrust, setProbeTrust] = useState<T4BotTrustLevel>("trusted");
  const [editing, setEditing] = useState(bot === null);
  const [activeTab, setActiveTab] = useState<BotDutyTab>(
    bot === null ? "settings" : (props.initialTab ?? "instructions"),
  );

  const name = draftName ?? bot?.name ?? (props.threadTitle || "Proactive Bot");
  const slugValue = draftSlug ?? bot?.slug ?? "";
  const slugPlaceholder = deriveDefaultBotSlug(name, props.threadId);
  const roleSubtitle = draftRoleSubtitle ?? bot?.roleSubtitle ?? "";
  const avatar = draftAvatar !== undefined ? draftAvatar : (bot?.avatar ?? null);
  const avatarText = draftAvatarText ?? bot?.avatarText ?? "";
  const avatarColor = draftAvatarColor ?? bot?.avatarColor ?? pickDefaultBotAvatarColor(name);
  const assignedProjectIds = draftProjectIds ?? defaultProjectIds;
  const locksCompany = assignedProjectIds.some((id) => {
    const candidate = envProjects.find((p) => p.id === id);
    return (
      candidate !== undefined &&
      classifyIdentitiesRealm([candidate.repositoryIdentity]) === "company"
    );
  });
  const peerEnvironmentIds = locksCompany ? [] : (draftPeerEnvIds ?? bot?.peerEnvironmentIds ?? []);
  const autonomyLevel = draftAutonomy ?? bot?.autonomyLevel ?? "bounded";
  const charterMd = draftCharter?.text ?? bot?.charterMd ?? "";
  const pinboardMd = draftPinboard?.text ?? bot?.pinboardMd ?? "";
  const maxWakesStr =
    draftMaxWakes ?? String(bot?.maxWakesPerHour ?? T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR);

  const charterBytes = utf8ByteLength(charterMd);
  const pinboardBytes = utf8ByteLength(pinboardMd);
  const overBudget =
    charterBytes > T4_BOT_CHARTER_MAX_BYTES || pinboardBytes > T4_BOT_PINBOARD_MAX_BYTES;

  const hasEdits =
    bot === null ||
    draftAvatar !== undefined ||
    [
      draftName,
      draftShortName,
      draftSlug,
      draftRoleSubtitle,
      draftAvatarText,
      draftAvatarColor,
      draftProjectIds,
      draftPeerEnvIds,
      draftAutonomy,
      draftCharter,
      draftPinboard,
      draftMaxWakes,
    ].some((value) => value !== null);
  const toggleDuty = useAtomCommand(proactiveBotsEnvironment.upsert);
  const [choosingTime, setChoosingTime] = useState(false);
  const locale = useLocale();
  const openReceipt = useOpenLinkedThread();
  const handleToggle = async () => {
    if (!bot || busy || !props.canOperate) return;
    setBusy(true);
    await toggleDuty({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        enabled: !bot.enabled,
        expectedCharterRev: bot.charterRev,
      },
    });
    setBusy(false);
  };
  const handleSave = async () => {
    const parsedMaxWakes = Math.max(
      1,
      Math.min(60, Number.parseInt(maxWakesStr, 10) || T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR),
    );
    const trimmedSlug = slugValue.trim();
    const cleanSlug = trimmedSlug ? sanitizeBotSlugInput(trimmedSlug) : "";
    if (trimmedSlug.length > 0 && !isValidBotSlug(cleanSlug)) {
      Dialog.alert(
        gt`Invalid bot handle`,
        gt`Use lowercase letters, digits, hyphens, or underscores starting with a letter or digit.`,
      );
      return;
    }
    const anchorProjectId = assignedProjectIds[0] ?? props.projectId;
    setBusy(true);
    const result = await upsertBot({
      environmentId: props.environmentId,
      input: {
        threadId: props.threadId,
        ...(anchorProjectId ? { projectId: anchorProjectId } : {}),
        assignedProjectIds: [...assignedProjectIds],
        peerEnvironmentIds: locksCompany ? [] : [...peerEnvironmentIds],
        ...(cleanSlug ? { slug: cleanSlug } : {}),
        name: name.trim() || "Proactive Bot",
        ...(supportsShortName && draftShortName !== null
          ? { shortName: draftShortName.trim() || null }
          : {}),
        roleSubtitle: roleSubtitle.trim(),
        avatarText: avatarText.trim() ? avatarText.trim().slice(0, 4) : null,
        avatarColor,
        ...(draftAvatar !== undefined
          ? { avatar: draftAvatar }
          : bot === null
            ? { avatar: pickDefaultBotWinkfoldAvatar(props.threadId) }
            : {}),
        enabled: bot?.enabled ?? true,
        autonomyLevel,
        charterMd,
        pinboardMd,
        maxWakesPerHour: parsedMaxWakes,
        ...(bot
          ? {
              expectedCharterRev: draftCharter?.rev ?? bot.charterRev,
              expectedPinboardRev: draftPinboard?.rev ?? bot.pinboardRev,
            }
          : {}),
      },
    });
    if (result._tag === "Failure") {
      setBusy(false);
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      const message = failure instanceof Error ? failure.message : gt`Try again.`;
      if (/revision conflict|expected.*rev|concurrently/i.test(message)) {
        setRevisionConflictMessage(message);
        return;
      }
      Dialog.alert(gt`Could not save Bot Duty`, message);
      return;
    }
    setRevisionConflictMessage(null);
    if (
      selectedPlaybook?.sentinel &&
      !sentinels.some(
        (existing) =>
          existing.kind === "scheduled_gate" &&
          existing.sentinelKey === selectedPlaybook.sentinel?.sentinelKey,
      )
    ) {
      const sentinelResult = await upsertSentinel({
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
      if (sentinelResult._tag === "Failure" && !isAtomCommandInterrupted(sentinelResult)) {
        const failure = squashAtomCommandFailure(sentinelResult);
        Dialog.alert(
          gt`Specialist hired, but sentinel could not start`,
          failure instanceof Error ? failure.message : gt`Try again.`,
        );
      }
    }
    const avatarUnsupportedByServer =
      draftAvatar !== undefined && result.value.bot.avatar === undefined;
    setBusy(false);
    setDraftName(null);
    setDraftShortName(null);
    setDraftSlug(null);
    setDraftRoleSubtitle(null);
    setDraftAvatar(undefined);
    setDraftAvatarText(null);
    setDraftAvatarColor(null);
    setDraftProjectIds(null);
    setDraftPeerEnvIds(null);
    setDraftAutonomy(null);
    setDraftCharter(null);
    setDraftPinboard(null);
    setDraftMaxWakes(null);
    setEditing(false);
    setSelectedPlaybookId(null);
    if (avatarUnsupportedByServer) {
      Dialog.alert(
        gt`Bot saved, but custom avatar was not saved`,
        gt`Update this environment to save custom Bot avatars.`,
      );
    }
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
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not undo PinBoard`,
        failure instanceof Error ? failure.message : gt`Try again.`,
      );
      return;
    }
    setDraftPinboard(null);
  };

  const confirmRemoveBot = () =>
    Dialog.confirm({
      title: gt`Remove Bot Duty from this thread?`,
      message: gt`This returns the thread to an ordinary session and deletes its sentinels, alarms, and inbox cards. Conversation messages stay intact.`,
      confirmText: gt`Remove Bot Duty`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setBusy(true);
          const result = await demoteBot({
            environmentId: props.environmentId,
            input: { threadId: props.threadId, remove: true },
          });
          setBusy(false);
          if (result._tag === "Failure") {
            if (isAtomCommandInterrupted(result)) return;
            const failure = squashAtomCommandFailure(result);
            Dialog.alert(
              gt`Could not remove Bot Duty`,
              failure instanceof Error ? failure.message : gt`Try again.`,
            );
            return;
          }
          props.onClose();
        })();
      },
    });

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
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not save sentinel probe`,
        failure instanceof Error ? failure.message : gt`Try again.`,
      );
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

  const formatSentinelKind = (kind: T4BotSentinel["kind"]) =>
    kind === "alarm" ? gt`Follow-up alarm` : gt`Scheduled check`;

  const formatSentinelState = (sentinel: T4BotSentinel) => {
    if (sentinel.consecutiveFailures > 0) return gt`Failing`;
    switch (sentinel.state) {
      case "active":
        return gt`Active`;
      case "paused":
        return gt`Paused`;
      case "fired":
        return gt`Completed`;
      case "cancelled":
        return gt`Cancelled`;
    }
  };

  return (
    <Sheet title={gt`Bot Settings`} dismissDisabled={busy} onClose={props.onClose}>
      <SheetScrollView
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 32,
          gap: 16,
        }}
      >
        {bot ? (
          <View className="flex-row items-center gap-3">
            <MobileBotAvatar
              name={name}
              seed={bot.threadId}
              avatar={avatar}
              avatarText={avatarText}
              avatarColor={avatarColor}
              statusTone={bot.enabled ? "armed" : "paused"}
              size="md"
            />
            <View className="flex-1 gap-0.5">
              <Text className="font-t3-semibold text-base text-foreground" numberOfLines={1}>
                {name}
              </Text>
              {bot.slug ? (
                <Text
                  selectable
                  numberOfLines={1}
                  className="font-t3-mono text-xs text-foreground-muted"
                >
                  @{bot.slug}
                </Text>
              ) : null}
            </View>
            {props.canOperate ? (
              <Button
                label={bot.enabled ? gt`Pause` : gt`Resume`}
                tone="secondary"
                size="compact"
                disabled={busy}
                onPress={() =>
                  bot.enabled && bot.pausedUntil !== undefined
                    ? setChoosingTime(!choosingTime)
                    : void handleToggle()
                }
              />
            ) : null}
          </View>
        ) : null}
        {bot?.enabled && props.canOperate && choosingTime ? (
          <DutyTimes
            environmentId={props.environmentId}
            threadId={props.threadId}
            onDone={() => setChoosingTime(false)}
            onPause={() => void handleToggle()}
          />
        ) : null}
        {bot?.pausedUntil ? (
          <Text className="text-xs text-foreground-muted">
            {gt`Resumes`} {botTime(bot.pausedUntil, locale)}
          </Text>
        ) : null}
        <SegmentedControl
          variant="card"
          size="compact"
          selected={activeTab}
          onSelect={setActiveTab}
          options={[
            {
              value: "instructions",
              label: gt({ context: "Bot memory, instructions and working notes" })`Memory`,
            },
            { value: "checks", label: gt`Checks` },
            { value: "tasks", label: gt`Tasks` },
            { value: "settings", label: gt`Profile` },
          ]}
        />

        {bot === null && props.canOperate ? (
          <FormSection title={gt`Starter templates`}>
            <View className="flex-row flex-wrap gap-2">
              {T4_BOT_PLAYBOOKS.map((playbook) => (
                <Button
                  key={playbook.id}
                  label={formatBotPlaybookLabel(playbook.id, m)}
                  icon="bolt.fill"
                  size="compact"
                  tone={
                    selectedPlaybookId === playbook.id || recommendedPlaybookId === playbook.id
                      ? "primary"
                      : "secondary"
                  }
                  disabled={busy}
                  onPress={() => applyPlaybook(playbook)}
                />
              ))}
            </View>
          </FormSection>
        ) : null}

        {activeTab === "tasks" && bot ? (
          <DecisionHistory
            environmentId={props.environmentId}
            threadId={props.threadId}
            onOpen={(id) => {
              props.onClose();
              openReceipt({ environmentId: props.environmentId, threadId: id });
            }}
          />
        ) : null}
        {activeTab === "tasks" ? (
          <MobileBotHistory
            section="tasks"
            thread={{ id: props.threadId, environmentId: props.environmentId }}
            onClose={props.onClose}
          />
        ) : null}
        {activeTab === "instructions" ? (
          <>
            <FormSection title={gt`Autonomy level`}>
              <SegmentedControl
                variant="card"
                size="compact"
                selected={autonomyLevel}
                onSelect={(value) => {
                  if (props.canOperate && !busy) setDraftAutonomy(value);
                }}
                options={[
                  { value: "observe", label: formatBotAutonomyLabel("observe", m) },
                  { value: "bounded", label: formatBotAutonomyLabel("bounded", m) },
                  { value: "autonomous", label: formatBotAutonomyLabel("autonomous", m) },
                ]}
              />
            </FormSection>

            {bot && props.canOperate ? (
              <Button
                label={editing ? gt`Preview` : gt`Edit`}
                tone="text"
                size="compact"
                onPress={() => setEditing(!editing)}
              />
            ) : null}
            <FormSection
              title={
                editing
                  ? `${gt`Instructions`} (${charterBytes}/${T4_BOT_CHARTER_MAX_BYTES} B)`
                  : gt`Instructions`
              }
            >
              {editing ? (
                <TextInput
                  multiline
                  value={charterMd}
                  editable={props.canOperate && !busy}
                  onChangeText={editCharter}
                  placeholder={gt`Mission goals, routine actions allowed without asking, and redlines requiring a Decision Card.`}
                  className="min-h-28 rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
                  textAlignVertical="top"
                />
              ) : (
                <SelectableMarkdownText
                  markdown={charterMd || gt`Empty`}
                  textStyle={styles.nativeTextStyle}
                  onLinkPress={openLink}
                />
              )}
            </FormSection>

            <FormSection
              title={
                !editing
                  ? gt`Working notes`
                  : bot
                    ? `${gt`Working notes`} v${bot.pinboardRev} (${pinboardBytes}/${T4_BOT_PINBOARD_MAX_BYTES} B)`
                    : `${gt`Working notes`} (${pinboardBytes}/${T4_BOT_PINBOARD_MAX_BYTES} B)`
              }
            >
              {editing ? (
                <TextInput
                  multiline
                  value={pinboardMd}
                  editable={props.canOperate && !busy}
                  onChangeText={editPinboard}
                  placeholder={gt`Standing notes, temporary holds, or thresholds shared between you and the bot.`}
                  className="min-h-24 rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
                  textAlignVertical="top"
                />
              ) : (
                <SelectableMarkdownText
                  markdown={pinboardMd || gt`Empty`}
                  textStyle={styles.nativeTextStyle}
                  onLinkPress={openLink}
                />
              )}
              {bot && bot.pinboardHistory.length > 0 && props.canOperate ? (
                <Button
                  label={gt`Undo notes`}
                  icon="arrow.uturn.backward"
                  size="compact"
                  tone="text"
                  disabled={busy || draftPinboard !== null}
                  onPress={() => void handleUndoPinboard()}
                />
              ) : null}
            </FormSection>
          </>
        ) : null}

        {activeTab === "checks" ? (
          <>
            <FormSection title={gt`Hourly wake limit`}>
              <View className="flex-row items-center justify-between gap-3">
                <Text className="text-xs text-foreground-secondary tabular-nums">
                  {bot
                    ? gt`Used ${{ used: bot.wakesLastHour }} / ${{ cap: bot.maxWakesPerHour }} this hour`
                    : gt`Max automated wakes per hour`}
                </Text>
                <TextInput
                  value={maxWakesStr}
                  editable={props.canOperate && !busy}
                  keyboardType="number-pad"
                  onChangeText={setDraftMaxWakes}
                  className="w-20 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-center text-sm text-foreground tabular-nums"
                />
              </View>
            </FormSection>
            {bot ? (
              <View className="h-1 overflow-hidden rounded-full bg-subtle-strong">
                <View
                  className="h-full rounded-full bg-primary"
                  style={{
                    width: `${Math.min(100, (100 * bot.wakesLastHour) / bot.maxWakesPerHour)}%`,
                  }}
                />
              </View>
            ) : null}
            {sentinels.some(
              (item) => item.state === "active" && item.trustLevel === "untrusted_external",
            ) ? (
              <Text className="text-xs text-foreground-secondary">{gt`External ingress guard`}</Text>
            ) : null}
            <MobileBotHistory
              section="quiet"
              thread={{ id: props.threadId, environmentId: props.environmentId }}
              onClose={props.onClose}
            />

            {bot ? (
              <FormSection title={gt`Scheduled Checks & Alarms`}>
                {sentinels.length === 0 ? (
                  <Text className="text-xs text-foreground-secondary">
                    {gt`No checks or alarms yet.`}
                  </Text>
                ) : (
                  <View className="gap-2">
                    {sentinels.map((sentinel) => (
                      <View
                        key={sentinel.id}
                        className="flex-row items-start justify-between gap-2 rounded-xl border border-border-subtle bg-screen p-2.5"
                      >
                        <View className="min-w-0 flex-1 gap-0.5">
                          <Text className="text-xs font-t3-bold text-foreground">
                            {`${sentinel.sentinelKey}  ${formatSentinelKind(sentinel.kind)} (${formatSentinelState(sentinel)})`}
                          </Text>
                          {sentinel.gateCommand ? (
                            <Text className="text-2xs text-foreground-muted" numberOfLines={2}>
                              {sentinel.gateCommand}
                            </Text>
                          ) : null}
                          {props.canOperate && bot?.pausedUntil !== undefined ? (
                            <CheckTrial environmentId={props.environmentId} sentinel={sentinel} />
                          ) : null}
                          {sentinel.alarmReason ? (
                            <Text className="text-2xs text-foreground-secondary">
                              {sentinel.alarmReason}
                            </Text>
                          ) : null}
                        </View>
                        {props.canOperate ? (
                          <Button
                            label={gt`Delete`}
                            size="compact"
                            tone="text"
                            disabled={busy}
                            onPress={() => void handleDeleteSentinel(sentinel)}
                          />
                        ) : null}
                      </View>
                    ))}
                  </View>
                )}

                {props.canOperate ? (
                  addingProbe ? (
                    <View className="gap-2 pt-1">
                      <TextInput
                        value={probeKey}
                        onChangeText={setProbeKey}
                        placeholder={gt`Key (e.g. ci-status)`}
                        className="rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                      />
                      <TextInput
                        value={probeIntervalSec}
                        keyboardType="number-pad"
                        onChangeText={setProbeIntervalSec}
                        placeholder={gt`Interval seconds (e.g. 900)`}
                        className="rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground tabular-nums"
                      />
                      <TextInput
                        value={probeCommand}
                        onChangeText={setProbeCommand}
                        placeholder={gt`Check command (e.g. git status --short)`}
                        className="rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                      />
                      <SegmentedControl
                        variant="card"
                        size="compact"
                        selected={probeTrust}
                        onSelect={setProbeTrust}
                        options={[
                          { value: "trusted", label: gt`Trusted` },
                          { value: "untrusted_external", label: gt`Untrusted external` },
                        ]}
                      />
                      <View className="flex-row items-center gap-2">
                        <Button
                          label={gt`Save check`}
                          size="compact"
                          tone="primary"
                          disabled={busy || !probeKey.trim() || !probeCommand.trim()}
                          onPress={() => void handleAddProbe()}
                        />
                        <Button
                          label={gt`Cancel`}
                          size="compact"
                          tone="text"
                          disabled={busy}
                          onPress={() => setAddingProbe(false)}
                        />
                      </View>
                    </View>
                  ) : (
                    <Button
                      label={gt`Add check`}
                      icon="plus"
                      size="compact"
                      tone="secondary"
                      disabled={busy}
                      onPress={() => setAddingProbe(true)}
                    />
                  )
                ) : null}
              </FormSection>
            ) : null}
          </>
        ) : null}

        {activeTab === "settings" ? (
          <>
            <FormSection title={gt`Identity & Avatar`}>
              <TextInput
                value={name}
                editable={props.canOperate && !busy}
                onChangeText={setDraftName}
                placeholder={gt`Bot name`}
                className="rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
              />
              {supportsShortName ? (
                <TextInput
                  value={draftShortName ?? bot?.shortName ?? ""}
                  onChangeText={setDraftShortName}
                  editable={props.canOperate && !busy}
                  maxLength={T4_BOT_SHORT_NAME_MAX_LENGTH}
                  accessibilityLabel={gt`Short name`}
                  placeholder={gt`Short name`}
                  className="rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
                />
              ) : null}
              {bot === null || bot.slug ? (
                <TextInput
                  value={slugValue}
                  editable={props.canOperate && !busy}
                  autoCapitalize="none"
                  autoCorrect={false}
                  maxLength={32}
                  onChangeText={(text) => setDraftSlug(text.replace(/^[@＠]+/u, "").toLowerCase())}
                  placeholder={`@${slugPlaceholder}`}
                  className="rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
                />
              ) : null}
              <TextInput
                value={roleSubtitle}
                editable={props.canOperate && !busy}
                onChangeText={setDraftRoleSubtitle}
                placeholder={gt`Role subtitle (e.g. CI checks & release summaries)`}
                className="rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
              />
              <MobileBotAvatarPicker
                name={name}
                seed={props.threadId}
                avatar={avatar}
                avatarText={avatarText}
                avatarColor={avatarColor}
                disabled={!props.canOperate || busy}
                onChangeAvatar={setDraftAvatar}
                onChangeAvatarText={setDraftAvatarText}
                onChangeAvatarColor={setDraftAvatarColor}
              />
            </FormSection>

            <FormSection title={gt`Workspace scope`}>
              <View className="flex-row flex-wrap gap-1.5">
                <Button
                  label={gt`Global`}
                  size="compact"
                  tone={assignedProjectIds.length === 0 ? "primary" : "secondary"}
                  disabled={!props.canOperate || busy}
                  onPress={() => setDraftProjectIds([])}
                />
                {envProjects.map((proj) => {
                  const selected = assignedProjectIds.includes(proj.id);
                  const isCompany =
                    classifyIdentitiesRealm([proj.repositoryIdentity]) === "company";
                  const selectedHasCompany = assignedProjectIds.some((id) => {
                    const candidate = envProjects.find((item) => item.id === id);
                    return (
                      candidate !== undefined &&
                      classifyIdentitiesRealm([candidate.repositoryIdentity]) === "company"
                    );
                  });
                  const conflict =
                    !selected &&
                    assignedProjectIds.length > 0 &&
                    ((selectedHasCompany && !isCompany) || (!selectedHasCompany && isCompany));
                  return (
                    <Button
                      key={proj.id}
                      label={proj.title}
                      size="compact"
                      tone={selected ? "primary" : "secondary"}
                      disabled={!props.canOperate || busy || conflict}
                      onPress={() => {
                        const nextIds = selected
                          ? assignedProjectIds.filter((id) => id !== proj.id)
                          : [...assignedProjectIds, proj.id];
                        setDraftProjectIds(nextIds);
                        if (
                          nextIds.some((id) => {
                            const candidate = envProjects.find((p) => p.id === id);
                            return (
                              candidate !== undefined &&
                              classifyIdentitiesRealm([candidate.repositoryIdentity]) === "company"
                            );
                          })
                        ) {
                          setDraftPeerEnvIds([]);
                        }
                      }}
                    />
                  );
                })}
              </View>
            </FormSection>

            {environments.filter((env) => env.environmentId !== props.environmentId).length > 0 ? (
              <FormSection title={gt`Linked devices`}>
                {locksCompany ? (
                  <Text className="mb-1.5 text-2xs text-foreground-muted">
                    {gt`Company-isolated Bots stay pinned to their primary machine.`}
                  </Text>
                ) : null}
                <View className="flex-row flex-wrap gap-1.5">
                  {environments
                    .filter((env) => env.environmentId !== props.environmentId)
                    .map((env) => {
                      const selected = peerEnvironmentIds.includes(env.environmentId);
                      return (
                        <Button
                          key={env.environmentId}
                          label={env.environmentLabel}
                          size="compact"
                          tone={selected ? "primary" : "secondary"}
                          disabled={!props.canOperate || busy || locksCompany}
                          onPress={() =>
                            setDraftPeerEnvIds(
                              selected
                                ? peerEnvironmentIds.filter((id) => id !== env.environmentId)
                                : [...peerEnvironmentIds, env.environmentId],
                            )
                          }
                        />
                      );
                    })}
                </View>
              </FormSection>
            ) : null}

            {bot && props.canOperate ? (
              <ListSection>
                <ListActionRow
                  icon="trash"
                  label={gt`Remove Bot Duty`}
                  tone="danger"
                  disabled={busy}
                  onPress={confirmRemoveBot}
                />
              </ListSection>
            ) : null}
          </>
        ) : null}

        {props.canOperate && hasEdits && activeTab !== "tasks" ? (
          <View className="gap-2">
            {revisionConflictMessage ? (
              <View className="gap-2 rounded-xl border border-warning/45 bg-warning/10 p-3">
                <Text className="text-xs text-foreground">
                  {gt`This Bot changed on another device (${{ message: revisionConflictMessage }}).`}
                </Text>
                <View className="flex-row items-center gap-2">
                  <Button
                    label={gt`Load latest`}
                    size="compact"
                    tone="secondary"
                    onPress={() => {
                      setDraftCharter(null);
                      setDraftPinboard(null);
                      setRevisionConflictMessage(null);
                    }}
                  />
                  <Button
                    label={gt`Keep my edits`}
                    size="compact"
                    tone="primary"
                    onPress={() => {
                      if (bot && draftCharter)
                        setDraftCharter({ ...draftCharter, rev: bot.charterRev });
                      if (bot && draftPinboard)
                        setDraftPinboard({ ...draftPinboard, rev: bot.pinboardRev });
                      setRevisionConflictMessage(null);
                    }}
                  />
                </View>
              </View>
            ) : null}
            <Button
              label={bot ? gt`Save changes` : gt`Enable Bot`}
              tone="primary"
              fullWidth
              loading={busy}
              disabled={busy || overBudget || revisionConflictMessage !== null}
              onPress={() => void handleSave()}
            />
          </View>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}
