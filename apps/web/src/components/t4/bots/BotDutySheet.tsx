import { DutyTimes, CheckTrial, DecisionHistory } from "./BotOperations";
import { botTime } from "@t3tools/client-runtime/t4/proactive-bots";
import { useLocale } from "gt-react";
import type { BotDutyTab } from "@t3tools/client-runtime/t4/proactive-bots";
import ChatMarkdown from "../../ChatMarkdown";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  pickDefaultBotWinkfoldAvatar,
  pickRandomBotWinkfoldAvatar,
  type T4BotAvatar,
} from "@t3tools/client-runtime/t4/bot-avatar";
import {
  formatBotAutonomyLabel,
  botHireRetryThread,
  type PendingBotHire,
  botTaskStatusLabel,
  botStatusLabel,
  quietCheckSourceLabel,
  type T4BotAvatarColor,
  type UnifiedBotDispatchedTask,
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
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { classifyIdentitiesRealm } from "@t3tools/contracts/t4/realm";
import {
  T4_BOT_CHARTER_MAX_BYTES,
  T4_BOT_DEFAULT_MAX_WAKES_PER_HOUR,
  T4_BOT_SHORT_NAME_MAX_LENGTH,
  T4_BOT_PINBOARD_MAX_BYTES,
  type T4Bot,
  type T4BotAutonomyLevel,
  type T4BotQuietCheck,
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
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClockIcon,
  EyeIcon,
  EyeOffIcon,
  GlobeIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  ShuffleIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { EnvironmentMachineIcon } from "~/components/EnvironmentMachineIcon";
import { RelativeTimeLabel } from "~/components/sidebar/SidebarThreadRow";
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
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn, newThreadId } from "~/lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { useProjects } from "~/state/entities";
import { useEnvironmentMachines, useEnvironments } from "~/state/environments";
import {
  proactiveBotsEnvironment,
  useEnvironmentSupportsProactiveBots,
  useThreadBot,
  useBotDutyStatus,
  useThreadBotDispatchedTasks,
  useThreadBotOpenInbox,
  useThreadBotQuietChecks,
  useThreadBotSentinels,
} from "~/state/proactiveBots";
import { environmentServerConfigsAtom } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { readComposerDraftPrompt, useComposerDraftStore } from "~/composerDraftStore";
import { botFollowUpDraft } from "@t3tools/client-runtime/t4/proactive-bots";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { BotAvatarBadge } from "./BotAvatarBadge";
import { BotAvatarPicker } from "./BotAvatarPicker";
import { useBotSheetStore } from "./botSheetStore";

const AUTONOMY_LEVELS: ReadonlyArray<T4BotAutonomyLevel> = ["observe", "bounded", "autonomous"];

function GovernedProjectsPicker(props: {
  readonly environmentId: EnvironmentId;
  readonly selectedProjectIds: ReadonlyArray<ProjectId>;
  readonly disabled: boolean;
  readonly onChange: (nextIds: ReadonlyArray<ProjectId>) => void;
}) {
  const gt = useGT();
  const allProjects = useProjects();
  const envProjects = allProjects.filter(
    (project) =>
      project.environmentId === props.environmentId &&
      !project.isScratch &&
      project.archivedAt === null,
  );

  const realmById = new Map(
    envProjects.map((project) => [
      project.id,
      classifyIdentitiesRealm([project.repositoryIdentity]),
    ]),
  );

  const selectedRealms = props.selectedProjectIds
    .map((id) => realmById.get(id))
    .filter((realm): realm is NonNullable<typeof realm> => realm !== undefined);
  const locksCompanyOnly = selectedRealms.includes("company");
  const locksNonCompanyOnly = selectedRealms.length > 0 && !locksCompanyOnly;
  const isGlobal = props.selectedProjectIds.length === 0;

  const toggleProject = (projectId: ProjectId) => {
    if (props.selectedProjectIds.includes(projectId)) {
      props.onChange(props.selectedProjectIds.filter((id) => id !== projectId));
    } else {
      props.onChange([...props.selectedProjectIds, projectId]);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label>
          <T>Workspace scope</T>
        </Label>
        <span className="text-2xs text-muted-foreground">
          {isGlobal ? gt`Global` : gt`${{ count: props.selectedProjectIds.length }} selected`}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button
          type="button"
          size="xs"
          variant={isGlobal ? "default" : "outline"}
          disabled={props.disabled}
          onClick={() => props.onChange([])}
        >
          <GlobeIcon className="size-3" />
          <span>
            <T>Global</T>
          </span>
        </Button>
        {envProjects.map((project) => {
          const isSelected = props.selectedProjectIds.includes(project.id);
          const isCompany = realmById.get(project.id) === "company";
          const realmConflict =
            !isSelected && ((locksCompanyOnly && !isCompany) || (locksNonCompanyOnly && isCompany));
          return (
            <Button
              key={project.id}
              type="button"
              size="xs"
              variant={isSelected ? "default" : "outline"}
              disabled={props.disabled || realmConflict}
              title={
                realmConflict
                  ? gt`Company-isolated repositories cannot be mixed with personal repositories on the same Bot.`
                  : project.workspaceRoot
              }
              onClick={() => toggleProject(project.id)}
            >
              {isSelected ? <CheckIcon className="size-3" /> : null}
              <span className="max-w-36 truncate">{project.title}</span>
              {isCompany ? (
                <Badge variant="outline" size="sm">
                  <T>Company</T>
                </Badge>
              ) : null}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function PeerEnvironmentsPicker(props: {
  readonly primaryEnvironmentId: EnvironmentId;
  readonly selectedProjectIds: ReadonlyArray<ProjectId>;
  readonly selectedPeerIds: ReadonlyArray<EnvironmentId>;
  readonly disabled: boolean;
  readonly onChange: (nextIds: ReadonlyArray<EnvironmentId>) => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const machineById = useEnvironmentMachines();
  const allProjects = useProjects();

  const candidateEnvs = environments.filter(
    (env) =>
      env.environmentId !== props.primaryEnvironmentId &&
      env.entry?.enabled !== false &&
      env.entry?.unsupportedReason === undefined,
  );
  if (candidateEnvs.length === 0) return null;

  const primaryProjects = allProjects.filter(
    (p) =>
      p.environmentId === props.primaryEnvironmentId && props.selectedProjectIds.includes(p.id),
  );
  const hasCompanyProject = primaryProjects.some(
    (p) => classifyIdentitiesRealm([p.repositoryIdentity]) === "company",
  );
  const selectedCanonicals = new Set(
    primaryProjects
      .map((p) => p.repositoryIdentity?.canonicalKey)
      .filter((key): key is string => Boolean(key)),
  );

  const autoLinkedEnvIds = new Set<EnvironmentId>();
  if (!hasCompanyProject && selectedCanonicals.size > 0) {
    for (const proj of allProjects) {
      if (proj.environmentId === props.primaryEnvironmentId || proj.archivedAt !== null) continue;
      if (
        proj.repositoryIdentity?.canonicalKey &&
        selectedCanonicals.has(proj.repositoryIdentity.canonicalKey)
      ) {
        autoLinkedEnvIds.add(proj.environmentId);
      }
    }
  }

  const togglePeer = (envId: EnvironmentId) => {
    if (props.selectedPeerIds.includes(envId)) {
      props.onChange(props.selectedPeerIds.filter((id) => id !== envId));
    } else {
      props.onChange([...props.selectedPeerIds, envId]);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label>
          <T>Linked devices</T>
        </Label>
        {hasCompanyProject ? (
          <span className="text-2xs text-muted-foreground">
            <T>Locked to local machine (Company realm)</T>
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {candidateEnvs.map((env) => {
          const isAuto = autoLinkedEnvIds.has(env.environmentId);
          const isExplicit = props.selectedPeerIds.includes(env.environmentId);
          const active = !hasCompanyProject && (isAuto || isExplicit);
          return (
            <Button
              key={env.environmentId}
              type="button"
              size="xs"
              variant={active ? "default" : "outline"}
              disabled={props.disabled || hasCompanyProject || isAuto}
              title={
                isAuto
                  ? gt`Automatically linked because this repository also exists on this device.`
                  : undefined
              }
              onClick={() => togglePeer(env.environmentId)}
            >
              <EnvironmentMachineIcon
                kind={machineById.get(env.environmentId) ?? "desktop"}
                className="size-3"
              />
              <span>{env.label}</span>
              {isAuto ? (
                <Badge variant="secondary" size="sm">
                  <T>Same repo</T>
                </Badge>
              ) : isExplicit ? (
                <CheckIcon className="size-3" />
              ) : null}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function BotDutyForm(props: {
  readonly initialTab?: BotDutyTab | undefined;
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
  const tasks = useThreadBotDispatchedTasks(props.environmentId, props.threadId);
  const quietChecks = useThreadBotQuietChecks(props.environmentId, props.threadId);
  const digests = useThreadBotOpenInbox(props.environmentId, props.threadId).filter(
    (item) => item.level === "digest",
  );
  const respond = useAtomCommand(proactiveBotsEnvironment.respondInbox);
  const canRespond = useAtomValue(
    proactiveBotsEnvironment.respondInbox.permissionAtom(props.environmentId),
  );
  const [editing, setEditing] = useState(bot === null);
  const allProjects = useProjects();
  const { environments } = useEnvironments();
  const machineById = useEnvironmentMachines();
  const stationedEnvironmentLabel =
    environments.find((env) => env.environmentId === props.environmentId)?.label ??
    props.environmentId;
  const stationedMachineKind = machineById.get(props.environmentId) ?? "desktop";
  const currentAnchorProject =
    allProjects.find(
      (project) => project.environmentId === props.environmentId && project.id === props.projectId,
    ) ?? null;
  const defaultInitialProjectIds: ReadonlyArray<ProjectId> =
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
  const supportsRichAvatars =
    useAtomValue(environmentServerConfigsAtom).get(props.environmentId)?.environment.capabilities
      .botRichAvatars === true;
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
  const [busy, setBusy] = useState(false);
  const [revisionConflictMessage, setRevisionConflictMessage] = useState<string | null>(null);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);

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
  const assignedProjectIds = draftProjectIds ?? defaultInitialProjectIds;
  const peerEnvironmentIds = draftPeerEnvIds ?? bot?.peerEnvironmentIds ?? [];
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
  const openReceipt = useNavigate();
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
    const trimmedAvatar = avatarText.trim();
    const trimmedSlug = slugValue.trim();
    const cleanSlug = trimmedSlug ? sanitizeBotSlugInput(trimmedSlug) : "";
    if (trimmedSlug.length > 0 && !isValidBotSlug(cleanSlug)) {
      toastManager.add({
        type: "error",
        title: gt`Invalid bot handle`,
        description: gt`Use lowercase letters, digits, hyphens, or underscores starting with a letter or digit.`,
      });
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
        peerEnvironmentIds: [...peerEnvironmentIds],
        ...(cleanSlug ? { slug: cleanSlug } : {}),
        name: name.trim() || "Proactive Bot",
        ...(supportsShortName && draftShortName !== null
          ? { shortName: draftShortName.trim() || null }
          : {}),
        roleSubtitle: roleSubtitle.trim(),
        avatarText: trimmedAvatar.length > 0 ? trimmedAvatar.slice(0, 4) : null,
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
      const err = squashAtomCommandFailure(result);
      const message = err instanceof Error ? err.message : gt`Try again.`;
      if (/revision conflict|expected.*rev|concurrently/i.test(message)) {
        setRevisionConflictMessage(message);
        return;
      }
      toastManager.add({
        type: "error",
        title: gt`Could not save Bot Duty`,
        description: message,
      });
      return;
    }
    setRevisionConflictMessage(null);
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
    toastManager.add(
      avatarUnsupportedByServer
        ? {
            type: "warning",
            title: gt`Bot saved, but custom avatar was not saved`,
            description: gt`Update this environment to save custom Bot avatars.`,
          }
        : {
            type: "success",
            title: bot ? gt`Bot Duty updated` : gt`Promoted thread to Proactive Bot`,
          },
    );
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
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-3 border-b border-border/60 px-4 pb-3">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <BotAvatarBadge
              name={name}
              seed={props.threadId}
              environmentId={props.environmentId}
              avatar={avatar}
              avatarText={avatarText || null}
              avatarColor={avatarColor}
              status={bot === null ? null : bot.enabled ? "armed" : "paused"}
              size="lg"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-sm font-semibold text-foreground">{name}</span>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                {bot?.slug ? (
                  <button
                    type="button"
                    aria-label={gt`Copy handle`}
                    className="cursor-pointer truncate font-mono hover:text-foreground"
                    onClick={() =>
                      void writeTextToClipboard(`@${bot.slug}`).catch(() =>
                        toastManager.add({ type: "error", title: gt`Copy failed` }),
                      )
                    }
                  >
                    @{bot.slug}
                  </button>
                ) : null}
                <span className="inline-flex items-center gap-1">
                  <EnvironmentMachineIcon kind={stationedMachineKind} className="size-3" />
                  <span>{stationedEnvironmentLabel}</span>
                </span>
                <Badge variant={bot?.enabled ? "success" : "secondary"} size="sm">
                  {bot === null ? gt`Not enabled` : bot.enabled ? gt`Active` : gt`Paused`}
                </Badge>
              </div>
            </div>
          </div>
          {bot && props.canOperate ? (
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  bot.enabled && bot.pausedUntil !== undefined
                    ? setChoosingTime(!choosingTime)
                    : void handleToggle()
                }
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
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Remove Bot Duty`}
                disabled={busy}
                onClick={() => setConfirmRemoveOpen(true)}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            </div>
          ) : null}
        </div>

        {bot?.enabled && props.canOperate && choosingTime ? (
          <DutyTimes
            environmentId={props.environmentId}
            threadId={props.threadId}
            onDone={() => setChoosingTime(false)}
            onPause={() => void handleToggle()}
          />
        ) : null}
        {bot?.pausedUntil ? (
          <p className="text-xs text-muted-foreground">
            {gt`Resumes`} {botTime(bot.pausedUntil, locale)}
          </p>
        ) : null}
        <div
          role="tablist"
          aria-label={gt`Bot configuration sections`}
          className="grid grid-cols-4 rounded-lg border border-border/60 bg-muted p-0.5"
        >
          {(
            [
              {
                id: "instructions",
                label: gt({ context: "Bot memory, instructions and working notes" })`Memory`,
              },
              { id: "checks", label: gt`Checks` },
              { id: "tasks", label: gt`Tasks` },
              { id: "settings", label: gt`Profile` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "min-w-0 cursor-pointer truncate rounded-md px-1 py-1.5 text-xs font-medium transition-colors",
                activeTab === tab.id
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
        {bot === null && props.canOperate ? (
          <div className="flex flex-col gap-1.5">
            <Label>
              <T>Starter templates</T>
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

        {activeTab === "tasks" && bot ? (
          <DecisionHistory
            environmentId={props.environmentId}
            threadId={props.threadId}
            onOpen={(id) => {
              useBotSheetStore.getState().closeDutySheet();
              void openReceipt({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams({
                  environmentId: props.environmentId,
                  threadId: id,
                }),
              });
            }}
          />
        ) : null}
        {activeTab === "tasks" ? (
          <BotDispatchedTasks botEnvironmentId={props.environmentId} tasks={tasks} />
        ) : null}
        {activeTab === "instructions" ? (
          <>
            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Autonomy level</T>
              </Label>
              <div className="grid grid-cols-3 gap-1.5">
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
                  <T>Instructions</T>
                </Label>
                {bot && props.canOperate ? (
                  <Button
                    size="xs"
                    type="button"
                    variant="ghost"
                    onClick={() => setEditing(!editing)}
                  >
                    {editing ? gt`Preview` : gt`Edit`}
                  </Button>
                ) : null}
                {editing ? (
                  <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                    {`${charterBytes} / ${T4_BOT_CHARTER_MAX_BYTES} B`}
                  </span>
                ) : null}
              </div>
              {editing ? (
                <Textarea
                  rows={7}
                  value={charterMd}
                  disabled={!props.canOperate || busy}
                  onChange={(event) => editCharter(event.currentTarget.value)}
                  placeholder={gt`Define mission goals, routine actions allowed without asking, and redlines (release, payment, public reply) that require a Decision Card.`}
                />
              ) : (
                <div
                  dir="auto"
                  className="rounded-lg bg-muted/40 px-3 py-2.5 text-sm leading-relaxed whitespace-normal wrap-anywhere"
                >
                  {charterMd ? (
                    <ChatMarkdown text={charterMd} cwd={undefined} className="text-sm" />
                  ) : (
                    gt`Empty`
                  )}
                </div>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Label>
                    <T>Working notes</T>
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
                      disabled={busy || draftPinboard !== null}
                      onClick={() => void handleUndoPinboard()}
                    >
                      <RotateCcwIcon className="size-3" />
                      <span>
                        <T>Undo</T>
                      </span>
                    </Button>
                  ) : null}
                  {editing ? (
                    <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                      {`${pinboardBytes} / ${T4_BOT_PINBOARD_MAX_BYTES} B`}
                    </span>
                  ) : null}
                </div>
              </div>
              {editing ? (
                <Textarea
                  rows={5}
                  value={pinboardMd}
                  disabled={!props.canOperate || busy}
                  onChange={(event) => editPinboard(event.currentTarget.value)}
                  placeholder={gt`Standing notes, temporary holds, or thresholds shared between you and the bot.`}
                />
              ) : (
                <div
                  dir="auto"
                  className="rounded-lg bg-muted/40 px-3 py-2.5 text-sm leading-relaxed whitespace-normal wrap-anywhere"
                >
                  {pinboardMd ? (
                    <ChatMarkdown text={pinboardMd} cwd={undefined} className="text-sm" />
                  ) : (
                    gt`Empty`
                  )}
                </div>
              )}
            </div>
          </>
        ) : null}

        {activeTab === "checks" ? (
          <>
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-card px-3 py-2.5">
              <div className="flex flex-col gap-0.5">
                <Label>
                  <T>Hourly wake limit</T>
                </Label>
                {bot ? (
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    {gt`Used ${{ used: bot.wakesLastHour }} / ${{ cap: bot.maxWakesPerHour }} this hour`}
                  </span>
                ) : null}
              </div>
              <Input
                type="number"
                size="sm"
                min={1}
                max={60}
                value={maxWakesStr}
                disabled={!props.canOperate || busy}
                onChange={(event) => setDraftMaxWakes(event.currentTarget.value)}
                className="w-20"
              />
            </div>

            {bot ? (
              <div className="flex min-w-0 flex-col gap-2">
                <div className="h-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{
                      width: `${Math.min(100, (100 * bot.wakesLastHour) / bot.maxWakesPerHour)}%`,
                    }}
                  />
                </div>
                {props.sentinels.some(
                  (s) => s.state === "active" && s.trustLevel === "untrusted_external",
                ) ? (
                  <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                    <ShieldCheckIcon className="size-3" />
                    <T>External ingress guard</T>
                  </span>
                ) : null}
                {quietChecks.length > 0 ? (
                  <BotQuietChecksPopover
                    threadKey={scopedThreadKey({
                      environmentId: props.environmentId,
                      threadId: props.threadId,
                    })}
                    quietChecks={quietChecks}
                  />
                ) : null}
                {digests.map((item) => (
                  <div className="flex items-center gap-1 text-xs" key={item.id}>
                    <span className="min-w-0 flex-1 truncate">{item.title}</span>
                    {canRespond ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        aria-label={gt`Dismiss digest`}
                        onClick={() =>
                          void respond({
                            environmentId: props.environmentId,
                            input: { inboxId: item.id, wakeBot: false },
                          })
                        }
                      >
                        <XIcon className="size-3" />
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
            {bot ? (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    <T>Scheduled Checks & Alarms</T>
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
                        <T>Add check</T>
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
                        placeholder={gt`Key (e.g. ci-status)`}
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
                      placeholder={gt`Check command (e.g. git status --short)`}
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
                          variant={
                            probeTrust === "untrusted_external" ? "warning-outline" : "outline"
                          }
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
                        <T>Save check</T>
                      </Button>
                    </div>
                  </div>
                ) : null}

                {props.sentinels.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border/70 px-3 py-5 text-center text-xs text-muted-foreground">
                    <T>
                      No checks or alarms yet. Add a scheduled check command above, or let the bot
                      set follow-up alarms automatically.
                    </T>
                  </p>
                ) : (
                  <div className="flex flex-col gap-2">
                    {props.sentinels.map((sentinel) => (
                      <div
                        key={sentinel.id}
                        className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-card p-3 text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-foreground">
                              {sentinel.sentinelKey}
                            </span>
                            <Badge variant="outline" size="sm">
                              {formatSentinelKind(sentinel.kind)}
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
                              {formatSentinelState(sentinel)}
                            </Badge>
                            {sentinel.trustLevel === "untrusted_external" ? (
                              <Badge variant="warning" size="sm">
                                <T>Untrusted</T>
                              </Badge>
                            ) : null}
                          </div>
                          {sentinel.gateCommand ? (
                            <p className="mt-1.5 truncate font-mono text-2xs text-muted-foreground">
                              {sentinel.gateCommand}
                            </p>
                          ) : null}
                          {props.canOperate && bot?.pausedUntil !== undefined ? (
                            <CheckTrial environmentId={props.environmentId} sentinel={sentinel} />
                          ) : null}
                          {sentinel.alarmReason ? (
                            <p className="mt-1 text-muted-foreground">{sentinel.alarmReason}</p>
                          ) : null}
                          <div className="mt-1.5 flex flex-wrap items-center gap-3 text-2xs text-muted-foreground">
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
                                  Next{" "}
                                  <Var>{new Date(sentinel.nextDueAt).toLocaleTimeString()}</Var>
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
            ) : (
              <p className="rounded-lg border border-dashed border-border/70 px-3 py-5 text-center text-xs text-muted-foreground">
                <T>Enable this bot first to add scheduled checks or follow-up alarms.</T>
              </p>
            )}
          </>
        ) : null}

        {activeTab === "settings" ? (
          <>
            <div className="flex items-end gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label>
                  <T>Bot name</T>
                </Label>
                <Input
                  value={name}
                  disabled={!props.canOperate || busy}
                  onChange={(event) => setDraftName(event.currentTarget.value)}
                  placeholder={gt`e.g. Release Assistant`}
                />
              </div>
              {supportsShortName ? (
                <div className="flex w-28 flex-col gap-1.5">
                  <Label htmlFor="bot-short-name">{gt`Short name`}</Label>
                  <Input
                    id="bot-short-name"
                    value={draftShortName ?? bot?.shortName ?? ""}
                    disabled={!props.canOperate || busy}
                    maxLength={T4_BOT_SHORT_NAME_MAX_LENGTH}
                    onChange={(event) => setDraftShortName(event.currentTarget.value)}
                  />
                </div>
              ) : null}
            </div>

            {bot === null || bot.slug ? (
              <div className="flex flex-col gap-1.5">
                <Label>
                  <T>Handle (@slug)</T>
                </Label>
                <Input
                  maxLength={32}
                  value={slugValue}
                  disabled={!props.canOperate || busy}
                  onChange={(event) =>
                    setDraftSlug(event.currentTarget.value.replace(/^[@＠]+/u, "").toLowerCase())
                  }
                  placeholder={slugPlaceholder}
                />
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Role subtitle</T>
              </Label>
              <Input
                maxLength={160}
                value={roleSubtitle}
                disabled={!props.canOperate || busy}
                onChange={(event) => setDraftRoleSubtitle(event.currentTarget.value)}
                placeholder={gt`e.g. Watch CI checks, summarize updates & draft replies`}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Avatar</T>
              </Label>
              <BotAvatarPicker
                name={name}
                seed={props.threadId}
                environmentId={props.environmentId}
                assignedProjectIds={assignedProjectIds}
                supportsRichAvatars={supportsRichAvatars}
                avatar={avatar}
                avatarText={avatarText}
                avatarColor={avatarColor}
                disabled={!props.canOperate || busy}
                onChangeAvatar={setDraftAvatar}
                onChangeAvatarText={setDraftAvatarText}
                onChangeAvatarColor={setDraftAvatarColor}
              />
            </div>

            <GovernedProjectsPicker
              environmentId={props.environmentId}
              selectedProjectIds={assignedProjectIds}
              disabled={!props.canOperate || busy}
              onChange={setDraftProjectIds}
            />

            <PeerEnvironmentsPicker
              primaryEnvironmentId={props.environmentId}
              selectedProjectIds={assignedProjectIds}
              selectedPeerIds={peerEnvironmentIds}
              disabled={!props.canOperate || busy}
              onChange={setDraftPeerEnvIds}
            />
          </>
        ) : null}
      </div>

      {props.canOperate && hasEdits && activeTab !== "tasks" ? (
        <div className="flex shrink-0 flex-col gap-2 border-t border-border/60 bg-background px-4 py-3">
          {revisionConflictMessage ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/45 bg-warning/10 px-2.5 py-2 text-xs">
              <span className="min-w-0 flex-1 text-foreground">
                <T>
                  This Bot changed on another device (<Var>{revisionConflictMessage}</Var>).
                </T>
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    setDraftCharter(null);
                    setDraftPinboard(null);
                    setRevisionConflictMessage(null);
                  }}
                >
                  <T>Load latest</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  onClick={() => {
                    if (bot && draftCharter)
                      setDraftCharter({ ...draftCharter, rev: bot.charterRev });
                    if (bot && draftPinboard)
                      setDraftPinboard({ ...draftPinboard, rev: bot.pinboardRev });
                    setRevisionConflictMessage(null);
                  }}
                >
                  <T>Keep my edits</T>
                </Button>
              </div>
            </div>
          ) : null}
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-muted-foreground">
              {overBudget ? gt`Instructions or notes exceed size limit` : ""}
            </span>
            <Button
              type="button"
              size="sm"
              disabled={busy || overBudget || revisionConflictMessage !== null}
              onClick={() => void handleSave()}
            >
              <span>{bot ? gt`Save changes` : gt`Enable Bot`}</span>
            </Button>
          </div>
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
  const m = useMessages();
  const supported = useEnvironmentSupportsProactiveBots(props.environmentId);
  const bot = useThreadBot(props.environmentId, props.threadId);
  const openInbox = useThreadBotOpenInbox(props.environmentId, props.threadId);
  const tasks = useThreadBotDispatchedTasks(props.environmentId, props.threadId);
  const openDutySheet = useBotSheetStore((state) => state.openDutySheet);
  const urgentCount = openInbox.filter((item) => item.level !== "digest").length;
  const hasActiveTasks = tasks.some(
    (task) => task.status === "working" || task.status === "blocked",
  );
  const status = useBotDutyStatus(props.environmentId, bot, urgentCount);
  if (!supported || !bot) return null;
  const handleOpen = () => {
    openDutySheet({
      environmentId: props.environmentId,
      threadId: props.threadId,
      projectId: props.projectId,
      projectHint: props.projectHint ?? null,
      threadTitle: props.threadTitle,
      ...(urgentCount === 0 && hasActiveTasks ? { initialTab: "tasks" as const } : {}),
    });
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant={urgentCount > 0 ? "warning-outline" : bot.enabled ? "secondary" : "outline"}
            aria-label={gt`Proactive Bot Duty`}
            onClick={handleOpen}
          />
        }
      >
        <SlidersHorizontalIcon className="size-3" />
        <span>
          {botStatusLabel(urgentCount > 0 ? "decision" : status, m)}
          {urgentCount > 0 ? ` (${urgentCount})` : ""}
        </span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">
        <T>Open Bot Duty, PinBoard & governed scope</T>
      </TooltipPopup>
    </Tooltip>
  );
}

function dispatchedTaskStatusDotClass(status: UnifiedBotDispatchedTask["status"]): string {
  switch (status) {
    case "blocked":
      return "bg-warning";
    case "working":
      return "bg-info";
    case "failed":
      return "bg-destructive";
    case "completed":
      return "bg-success";
    case "cancelled":
      return "bg-muted-foreground/45";
  }
}

function BotQuietChecksPopover(props: {
  readonly threadKey: string;
  readonly quietChecks: ReadonlyArray<T4BotQuietCheck>;
}) {
  const m = useMessages();
  const revealQuiet = useBotSheetStore((state) =>
    state.revealedQuietThreadKeys.has(props.threadKey),
  );
  const toggleReveal = useBotSheetStore((state) => state.toggleRevealQuietChecks);
  const latest = props.quietChecks[0];
  if (!latest) return null;

  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="inline-flex min-w-0 max-w-xs cursor-pointer items-center gap-1 rounded-full border border-border/70 bg-card px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:text-foreground"
          />
        }
      >
        <CheckCircle2Icon className="size-3 shrink-0 text-success-foreground" />
        <span className="shrink-0 font-medium text-foreground tabular-nums">
          <T>
            <Var>{props.quietChecks.length}</Var> silent checks
          </T>
        </span>
        <span aria-hidden>/</span>
        <span className="truncate">{latest.summary}</span>
      </PopoverTrigger>
      <PopoverPopup width="lg" padding="compact" align="start">
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-1.5">
            <span className="text-xs font-semibold text-foreground">
              <T>Silent Check Footprints</T>
            </span>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => toggleReveal(props.threadKey)}
            >
              {revealQuiet ? (
                <>
                  <EyeOffIcon className="size-3" />
                  <T>Fold in chat</T>
                </>
              ) : (
                <>
                  <EyeIcon className="size-3" />
                  <T>Show raw turns</T>
                </>
              )}
            </Button>
          </div>
          <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto pr-0.5">
            {props.quietChecks.slice(0, 20).map((check) => (
              <div
                key={check.id}
                className="flex flex-col gap-0.5 rounded-md border border-border/50 bg-muted/25 px-2.5 py-1.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-2xs text-muted-foreground">
                    {quietCheckSourceLabel(check.sentinelKey, m)}
                  </span>
                  <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                    <RelativeTimeLabel timestamp={check.createdAt} />
                  </span>
                </div>
                <span className="text-xs text-foreground">{check.summary}</span>
              </div>
            ))}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function BotDispatchedTasks(props: {
  readonly botEnvironmentId: EnvironmentId;
  readonly tasks: ReadonlyArray<UnifiedBotDispatchedTask>;
}) {
  const navigate = useNavigate();
  const close = useBotSheetStore((state) => state.closeDutySheet);
  const m = useMessages();
  const gt = useGT();
  const open = (task: UnifiedBotDispatchedTask, draft = false) => {
    const target = { environmentId: task.targetEnvironmentId, threadId: task.targetThreadId };
    if (draft)
      useComposerDraftStore
        .getState()
        .setPrompt(target, botFollowUpDraft(task, readComposerDraftPrompt(target) ?? "", m));
    close();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) });
  };
  if (!props.tasks.length)
    return (
      <div className="py-8 text-center text-sm text-muted-foreground">
        <T>No dispatched tasks</T>
      </div>
    );
  return (
    <div className="flex flex-col gap-1.5">
      {props.tasks.map((task) => (
        <div key={task.key} className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={() => open(task)}
            className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md border border-border/50 bg-card px-2.5 py-2 text-left transition-colors hover:bg-accent/50"
          >
            <div className="flex min-w-0 flex-1 items-start gap-2">
              <span
                aria-hidden
                className={cn(
                  "mt-1 size-2 shrink-0 rounded-full",
                  dispatchedTaskStatusDotClass(task.status),
                )}
              />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-xs font-medium text-foreground">{task.title}</span>
                <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                  {task.targetEnvironmentId !== props.botEnvironmentId ? (
                    <>
                      <span className="font-medium text-foreground/80">
                        {task.targetEnvironmentLabel}
                      </span>
                      <span aria-hidden>/</span>
                    </>
                  ) : null}
                  <span>
                    {task.kind === "remote_delegate" ? (
                      <T>Cross-machine delegate</T>
                    ) : task.kind === "peer_dispatch" ? (
                      <T>
                        Peer task (round <Var>{task.round ?? 1}</Var>)
                      </T>
                    ) : (
                      <T>Subagent</T>
                    )}
                  </span>
                  <span aria-hidden>/</span>
                  <span>{botTaskStatusLabel(task.status, m)}</span>
                  <span aria-hidden>/</span>
                  <RelativeTimeLabel timestamp={task.updatedAt} />
                </div>
              </div>
            </div>
            <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </button>
          <Button type="button" size="xs" variant="ghost" onClick={() => open(task, true)}>
            {task.status === "failed" ? gt`Draft retry` : gt`Follow up`}
          </Button>
        </div>
      ))}
    </div>
  );
}

function GlobalBotDutySheetBody(props: {
  readonly initialTab?: BotDutyTab | undefined;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly projectHint: string | null;
  readonly threadTitle: string;
}) {
  const bot = useThreadBot(props.environmentId, props.threadId);
  const sentinels = useThreadBotSentinels(props.environmentId, props.threadId);
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);

  return (
    <BotDutyForm
      initialTab={props.initialTab}
      environmentId={props.environmentId}
      projectId={props.projectId}
      projectHint={props.projectHint}
      threadId={props.threadId}
      threadTitle={props.threadTitle}
      bot={bot}
      sentinels={sentinels}
      canOperate={canOperate}
    />
  );
}

export function GlobalBotDutySheetHost() {
  const target = useBotSheetStore((state) => state.dutyTarget);
  const closeDutySheet = useBotSheetStore((state) => state.closeDutySheet);

  return (
    <Sheet open={target !== null} onOpenChange={(open) => !open && closeDutySheet()}>
      <SheetPopup side="right" layer="dialog" className="w-full max-w-lg">
        <SheetHeader>
          <SheetTitle>
            <T>Bot Settings</T>
          </SheetTitle>
        </SheetHeader>
        {target ? (
          <GlobalBotDutySheetBody
            initialTab={target.initialTab}
            key={`${target.environmentId}:${target.threadId}`}
            environmentId={target.environmentId}
            threadId={target.threadId}
            projectId={target.projectId}
            projectHint={target.projectHint}
            threadTitle={target.threadTitle}
          />
        ) : null}
      </SheetPopup>
    </Sheet>
  );
}

export function HireBotDialogHost() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const hireOpen = useBotSheetStore((state) => state.hireOpen);
  const hireEnvironmentId = useBotSheetStore((state) => state.hireEnvironmentId);
  const closeHireDialog = useBotSheetStore((state) => state.closeHireDialog);

  const { environments } = useEnvironments();
  const machineById = useEnvironmentMachines();
  const allProjects = useProjects();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);

  const createThreadCmd = useOrchestrationCommand(threadEnvironment.create, {
    reportFailure: false,
  });
  const upsertBot = useAtomCommand(proactiveBotsEnvironment.upsert, { reportFailure: false });
  const upsertSentinel = useAtomCommand(proactiveBotsEnvironment.upsertSentinel, {
    reportFailure: false,
  });

  const activeEnvs = environments.filter(
    (env) =>
      env.entry?.enabled !== false &&
      env.entry?.unsupportedReason === undefined &&
      serverConfigs.get(env.environmentId)?.environment.capabilities.proactiveBots === true,
  );

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);
  const effectiveEnvId = selectedEnvId ?? hireEnvironmentId ?? activeEnvs[0]?.environmentId ?? null;

  const initialPreset = T4_BOT_PLAYBOOKS[0]!;
  const [playbookId, setPlaybookId] = useState<T4BotPlaybookId>(initialPreset.id);
  const [name, setName] = useState(() => formatBotPlaybookDefaultName(initialPreset.id, m));
  const [shortName, setShortName] = useState("");
  const canSetShortName =
    effectiveEnvId !== null &&
    serverConfigs.get(effectiveEnvId)?.environment.capabilities.botShortNames === true;
  const canSetRichAvatars =
    effectiveEnvId !== null &&
    serverConfigs.get(effectiveEnvId)?.environment.capabilities.botRichAvatars === true;
  const [roleSubtitle, setRoleSubtitle] = useState(() =>
    formatBotPlaybookDefaultSubtitle(initialPreset.id, m),
  );
  const [avatar, setAvatar] = useState<T4BotAvatar>(
    () => initialPreset.defaultAvatar ?? pickRandomBotWinkfoldAvatar(),
  );
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [avatarText, setAvatarText] = useState(initialPreset.defaultAvatarText);
  const [avatarColor, setAvatarColor] = useState<T4BotAvatarColor>(
    initialPreset.defaultAvatarColor,
  );
  const [assignedProjectIds, setAssignedProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [peerEnvironmentIds, setPeerEnvironmentIds] = useState<ReadonlyArray<EnvironmentId>>([]);
  const [busy, setBusy] = useState(false);

  const selectHost = (environmentId: EnvironmentId | null) => {
    setSelectedEnvId(environmentId);
    setAssignedProjectIds([]);
    setPeerEnvironmentIds([]);
    setAvatar((current) => (current.kind === "project" ? pickRandomBotWinkfoldAvatar() : current));
  };

  const selectPreset = (preset: T4BotPlaybookPreset) => {
    setPlaybookId(preset.id);
    setName(formatBotPlaybookDefaultName(preset.id, m));
    setRoleSubtitle(formatBotPlaybookDefaultSubtitle(preset.id, m));
    if (preset.defaultAvatar !== null) {
      setAvatar(preset.defaultAvatar);
    }
    setAvatarText(preset.defaultAvatarText);
    setAvatarColor(preset.defaultAvatarColor);
    if (preset.id === "custom-specialist") {
      return;
    }
    if (preset.defaultScope === "global") {
      setAssignedProjectIds([]);
    } else if (effectiveEnvId) {
      const firstRepo = allProjects.find(
        (p) => p.environmentId === effectiveEnvId && !p.isScratch && p.archivedAt === null,
      );
      setAssignedProjectIds(firstRepo ? [firstRepo.id] : []);
    }
  };

  const pendingHire = useRef<PendingBotHire | "busy" | null>(null);

  const handleHire = async () => {
    if (!effectiveEnvId || pendingHire.current === "busy") return;
    const serverConfig = serverConfigs.get(effectiveEnvId);
    const envProjects = allProjects.filter((p) => p.environmentId === effectiveEnvId);
    const scratchOrFirst = envProjects.find((p) => p.isScratch) ?? envProjects[0] ?? null;
    const anchorProjectId = assignedProjectIds[0] ?? scratchOrFirst?.id ?? null;
    if (!serverConfig || !anchorProjectId) {
      toastManager.add({
        type: "error",
        title: gt`Cannot hire Bot on this machine yet`,
        description: gt`Wait for the machine connection and workspace snapshot to load.`,
      });
      return;
    }
    const modelSelection = resolveProjectDefaultProviderModelSelection(
      serverConfig.providers,
      serverConfig.settings,
      anchorProjectId,
    );
    if (!modelSelection) {
      toastManager.add({
        type: "error",
        title: gt`No active AI provider configured on this machine`,
      });
      return;
    }

    const preset = T4_BOT_PLAYBOOKS.find((p) => p.id === playbookId) ?? initialPreset;
    const trimmedName = name.trim() || formatBotPlaybookDefaultName(preset.id, m) || gt`New Bot`;
    const target = {
      environmentId: effectiveEnvId,
      projectId: anchorProjectId,
      title: trimmedName,
    };
    const retryThreadId = botHireRetryThread(pendingHire.current, target);
    const threadId = retryThreadId ?? newThreadId();
    pendingHire.current = "busy";
    setBusy(true);

    if (retryThreadId === null) {
      const created = await createThreadCmd({
        environmentId: effectiveEnvId,
        input: {
          threadId,
          projectId: anchorProjectId,
          title: trimmedName,
          modelSelection,
          runtimeMode: "auto",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        },
      });
      if (created._tag === "Failure") {
        pendingHire.current = null;
        setBusy(false);
        if (isAtomCommandInterrupted(created)) return;
        const err = squashAtomCommandFailure(created);
        toastManager.add({
          type: "error",
          title: gt`Could not create Bot session`,
          description: err instanceof Error ? err.message : gt`Try again.`,
        });
        return;
      }
    }

    const promoted = await upsertBot({
      environmentId: effectiveEnvId,
      input: {
        threadId,
        projectId: anchorProjectId,
        assignedProjectIds: [...assignedProjectIds],
        peerEnvironmentIds: [...peerEnvironmentIds],
        name: trimmedName,
        ...(canSetShortName && shortName.trim() ? { shortName: shortName.trim() } : {}),
        roleSubtitle: roleSubtitle.trim(),
        avatarText: avatarText.trim() ? avatarText.trim().slice(0, 4) : null,
        avatarColor,
        avatar:
          !canSetRichAvatars && (avatar.kind === "project" || avatar.kind === "icon")
            ? pickRandomBotWinkfoldAvatar()
            : avatar,
        enabled: true,
        autonomyLevel: preset.autonomyLevel,
        charterMd: preset.charterMd,
        pinboardMd: preset.pinboardMd,
        maxWakesPerHour: preset.maxWakesPerHour,
      },
    });
    if (promoted._tag === "Failure") {
      pendingHire.current = { ...target, threadId };
      setBusy(false);
      if (isAtomCommandInterrupted(promoted)) return;
      const err = squashAtomCommandFailure(promoted);
      toastManager.add({
        type: "error",
        title: gt`Could not activate Bot Duty`,
        description: err instanceof Error ? err.message : gt`Try again.`,
      });
      return;
    }

    let sentinelError: string | null = null;
    if (preset.sentinel) {
      const sentinelResult = await upsertSentinel({
        environmentId: effectiveEnvId,
        input: {
          botThreadId: threadId,
          kind: "scheduled_gate",
          sentinelKey: preset.sentinel.sentinelKey,
          gateCommand: preset.sentinel.gateCommand,
          intervalSeconds: preset.sentinel.intervalSeconds,
          trustLevel: preset.sentinel.trustLevel,
          state: "active",
          nextDueAt: new Date(Date.now() + 5_000).toISOString(),
        },
      });
      if (sentinelResult._tag === "Failure" && !isAtomCommandInterrupted(sentinelResult)) {
        const err = squashAtomCommandFailure(sentinelResult);
        sentinelError = err instanceof Error ? err.message : gt`Try again.`;
      }
    }

    const avatarUnsupportedByServer = promoted.value.bot.avatar === undefined;
    pendingHire.current = null;
    setBusy(false);
    setAvatarPickerOpen(false);
    closeHireDialog();
    selectPreset(initialPreset);
    setShortName("");
    setAvatar(initialPreset.defaultAvatar ?? pickRandomBotWinkfoldAvatar());
    if (sentinelError !== null) {
      toastManager.add({
        type: "error",
        title: gt`Specialist hired, but sentinel could not start`,
        description: sentinelError,
      });
    } else if (avatarUnsupportedByServer) {
      toastManager.add({
        type: "warning",
        title: gt`Bot saved, but custom avatar was not saved`,
        description: gt`Update this environment to save custom Bot avatars.`,
      });
    } else {
      toastManager.add({
        type: "success",
        title: gt`Specialist hired and on duty`,
      });
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: effectiveEnvId, threadId },
    });
  };

  return (
    <Dialog
      open={hireOpen}
      onOpenChangeComplete={(open) => {
        if (!open) selectHost(null);
      }}
      onOpenChange={(open) => {
        if (!open && pendingHire.current !== "busy") {
          pendingHire.current = null;
          closeHireDialog();
        }
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New Bot</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Create a dedicated assistant thread that can watch repositories, run scheduled checks,
              and ask for approval before key actions.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            {activeEnvs.length > 1 ? (
              <div className="flex flex-col gap-1.5">
                <Label>
                  <T>Host device</T>
                </Label>
                <div className="flex flex-wrap gap-1.5">
                  {activeEnvs.map((env) => (
                    <Button
                      key={env.environmentId}
                      type="button"
                      size="xs"
                      variant={effectiveEnvId === env.environmentId ? "default" : "outline"}
                      aria-pressed={effectiveEnvId === env.environmentId}
                      disabled={busy}
                      onClick={() => selectHost(env.environmentId)}
                    >
                      <EnvironmentMachineIcon
                        kind={machineById.get(env.environmentId) ?? "desktop"}
                        className="size-3.5"
                      />
                      <span>{env.label}</span>
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label>
                <T>Starter template</T>
              </Label>
              <div className="flex flex-wrap gap-1.5">
                {T4_BOT_PLAYBOOKS.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    size="xs"
                    variant={playbookId === preset.id ? "default" : "outline"}
                    disabled={busy}
                    onClick={() => selectPreset(preset)}
                  >
                    <ZapIcon className="size-3" />
                    <span>{formatBotPlaybookLabel(preset.id, m)}</span>
                  </Button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={busy}
                aria-label={gt`Choose avatar`}
                onClick={() => setAvatarPickerOpen((open) => !open)}
                className="cursor-pointer rounded-xl outline-none transition-transform hover:scale-105 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <BotAvatarBadge
                  name={name || gt`New Bot`}
                  environmentId={effectiveEnvId}
                  avatar={avatar}
                  avatarText={avatarText || null}
                  avatarColor={avatarColor}
                  status="armed"
                  size="lg"
                />
              </button>
              <Input
                value={name}
                disabled={busy}
                onChange={(event) => setName(event.currentTarget.value)}
                placeholder={gt`Bot name (e.g. Release Assistant)`}
                className="flex-1"
              />
              {canSetShortName ? (
                <Input
                  aria-label={gt`Short name`}
                  placeholder={gt`Short name`}
                  value={shortName}
                  disabled={busy}
                  maxLength={T4_BOT_SHORT_NAME_MAX_LENGTH}
                  onChange={(event) => setShortName(event.currentTarget.value)}
                  className="w-24"
                />
              ) : null}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="outline"
                      aria-label={gt`Random avatar`}
                      disabled={busy}
                      onClick={() =>
                        setAvatar(
                          pickRandomBotWinkfoldAvatar({
                            excludeAvatarId: avatar.kind === "winkfold" ? avatar.avatarId : null,
                          }),
                        )
                      }
                    />
                  }
                >
                  <ShuffleIcon className="size-3.5" />
                </TooltipTrigger>
                <TooltipPopup side="top">
                  <T>Random avatar</T>
                </TooltipPopup>
              </Tooltip>
              <Button
                type="button"
                size="xs"
                variant={avatarPickerOpen ? "secondary" : "outline"}
                disabled={busy}
                onClick={() => setAvatarPickerOpen((open) => !open)}
              >
                <T>Avatar</T>
              </Button>
            </div>

            {avatarPickerOpen ? (
              <BotAvatarPicker
                name={name}
                environmentId={effectiveEnvId}
                assignedProjectIds={assignedProjectIds}
                supportsRichAvatars={canSetRichAvatars}
                avatar={avatar}
                avatarText={avatarText}
                avatarColor={avatarColor}
                disabled={busy}
                hideHeader
                onChangeAvatar={setAvatar}
                onChangeAvatarText={setAvatarText}
                onChangeAvatarColor={setAvatarColor}
              />
            ) : null}

            <Input
              maxLength={160}
              value={roleSubtitle}
              disabled={busy}
              onChange={(event) => setRoleSubtitle(event.currentTarget.value)}
              placeholder={gt`Short role description (optional)`}
            />

            {effectiveEnvId ? (
              <>
                <GovernedProjectsPicker
                  environmentId={effectiveEnvId}
                  selectedProjectIds={assignedProjectIds}
                  disabled={busy}
                  onChange={setAssignedProjectIds}
                />
                <PeerEnvironmentsPicker
                  primaryEnvironmentId={effectiveEnvId}
                  selectedProjectIds={assignedProjectIds}
                  selectedPeerIds={peerEnvironmentIds}
                  disabled={busy}
                  onChange={setPeerEnvironmentIds}
                />
              </>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose
            disabled={busy}
            render={<Button type="button" variant="outline" size="sm" />}
          >
            <T>Cancel</T>
          </DialogClose>
          <Button
            type="button"
            size="sm"
            disabled={busy || !effectiveEnvId}
            onClick={() => void handleHire()}
          >
            <T>Create & Start</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
