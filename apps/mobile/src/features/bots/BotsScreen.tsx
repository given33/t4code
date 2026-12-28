import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { BotContact } from "../../persistence/botRoster";
import { botStatusLabel } from "@t3tools/client-runtime/t4/proactive-bots";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  pickRandomBotWinkfoldAvatar,
  type T4BotAvatar,
} from "@t3tools/client-runtime/t4/bot-avatar";
import {
  formatBotMachineBadge,
  formatBotScopeSummary,
  summarizeBotHeartbeat,
  matchesBotSearch,
  botHireRetryThread,
  type PendingBotHire,
  type T4BotAvatarColor,
} from "@t3tools/client-runtime/t4/proactive-bots";
import {
  formatBotPlaybookDefaultName,
  formatBotPlaybookDefaultSubtitle,
  formatBotPlaybookLabel,
  T4_BOT_PLAYBOOKS,
  type T4BotPlaybookId,
  type T4BotPlaybookPreset,
} from "@t3tools/client-runtime/t4/proactive-bot-playbooks";
import { classifyIdentitiesRealm } from "@t3tools/contracts/t4/realm";
import { ThreadId, type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { T4_BOT_SHORT_NAME_MAX_LENGTH } from "@t3tools/contracts/t4/bot";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { GlassView } from "expo-glass-effect";
import { T, useGT, useMessages } from "gt-react-native";
import { use, useMemo, useRef, useState } from "react";
import { Keyboard, Platform, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";

import { CompactBrandTitle } from "../../components/CompactBrandTitle";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { RelativeTime } from "../../components/RelativeTime";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Chip } from "../../components/ui/Chip";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { FormSection } from "../../components/ui/FormSection";
import { usePaneRole } from "../../components/ui/Pane";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import {
  mobileHireBotSheetOpenAtom,
  proactiveBotsEnvironment,
  useMobileScopedBotsIndex,
  mobileRosterAtom,
  type MobileScopedBotRecord,
} from "../../state/proactiveBots";
import { environmentServerConfigsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { environmentOrderAtom } from "../../state/use-environment-order";
import { formatMultiSelectFilterLabel } from "../home/home-list-filter-menu";
import { WorkspaceConnectionTitle } from "../home/WorkspaceConnectionTitle";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { useWorkspaceTabs } from "../layout/workspace/WorkspaceTabsContext";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { openSettings } from "../settings/settings-navigation";
import { MobileBotInboxDecisionCard } from "../threads/t4/BotInboxCard";
import { MobileBotAvatar } from "./MobileBotAvatar";
import { MobileBotAvatarPicker } from "./MobileBotAvatarPicker";

export { MobileBotAvatar };

const FilterResetGlass = withUniwind(GlassView, {
  style: { fromClassName: "className" },
});

type BotScopeFilter = "all" | "global" | "workspace";
type BotFilterMenuId = "environment" | "scope";

function resolveFirstProviderModelSelection(
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  for (const provider of providers) {
    if (!provider.enabled || provider.models.length === 0) continue;
    const model = provider.models[0]?.slug;
    if (model) {
      return { instanceId: provider.instanceId, model };
    }
  }
  return null;
}

function MobileBotContactRow(props: {
  readonly record:
    | MobileScopedBotRecord
    | {
        bot: BotContact;
        environmentId: EnvironmentId;
        environmentLabel: string;
        threadKey: string;
        offline: boolean;
        extraEnvironmentLabels: string[];
        urgentInbox: [];
      };
  readonly selected?: boolean;
  readonly resolveProjectTitle: (
    environmentId: EnvironmentId,
    projectId: ProjectId,
  ) => string | null | undefined;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { record } = props;
  const { bot } = record;
  const cached = "offline" in record;
  const heartbeat = cached
    ? null
    : summarizeBotHeartbeat(
        record.environmentId,
        record.environmentLabel,
        record.bot,
        record.sentinels,
      );
  const scopeLabel = formatBotScopeSummary(
    bot,
    (projectId) => props.resolveProjectTitle(record.environmentId, projectId),
    m,
  );
  const machineLabel = formatBotMachineBadge(
    record.environmentLabel,
    record.extraEnvironmentLabels,
  );
  const urgentTop = record.urgentInbox[0] ?? null;
  const status = cached ? null : record.dutyStatus;

  return (
    <Pressable
      accessibilityRole="button"
      disabled={cached}
      accessibilityState={{ disabled: cached, selected: props.selected ?? false }}
      onPress={props.onPress}
      className={cn(
        "flex-row items-center gap-3 rounded-2xl border px-3.5 py-3 active:opacity-85",
        props.selected ? "border-primary/40 bg-primary/10" : "border-border bg-card",
      )}
    >
      <MobileBotAvatar
        name={bot.name}
        seed={bot.threadId}
        avatar={bot.avatar}
        avatarText={bot.avatarText}
        avatarColor={bot.avatarColor}
        statusTone={status}
      />
      <View className="min-w-0 flex-1 gap-1">
        <View className="flex-row items-center justify-between gap-2">
          <Text
            numberOfLines={1}
            className="min-w-0 flex-1 font-t3-semibold text-sm text-foreground"
          >
            {bot.shortName ?? bot.name}
          </Text>
          <View className="shrink-0 flex-row items-center gap-1.5">
            {cached ? (
              <Text className="text-2xs text-foreground-muted">
                {record.offline ? gt`Offline` : gt`Connecting`}
              </Text>
            ) : status === "paused" ? (
              <Text className="text-2xs text-foreground-muted">{gt`Paused`}</Text>
            ) : status === "working" ? (
              <Text className="text-2xs text-primary-text">{gt`Working`}</Text>
            ) : status === "waiting" ? (
              <Text className="text-2xs text-foreground-muted">{botStatusLabel(status, m)}</Text>
            ) : status === "decision" ? null : heartbeat && heartbeat.failingSentinelCount > 0 ? (
              <Text className="font-t3-medium text-2xs text-danger-foreground">
                {gt`Check failed`}
              </Text>
            ) : heartbeat?.latestCheckedAt ? (
              <Text className="text-2xs text-foreground-muted">
                <RelativeTime timestamp={heartbeat.latestCheckedAt} />
              </Text>
            ) : (
              <Text className="text-2xs text-foreground-muted">{gt`On duty`}</Text>
            )}
            {record.urgentInbox.length > 0 ? (
              <View className="rounded-full bg-warning/20 px-1.5 py-0.5">
                <Text className="font-t3-bold text-3xs text-warning-foreground">
                  {gt`${{ count: record.urgentInbox.length }} pending`}
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        <View className="flex-row items-center justify-between gap-2">
          <View className="min-w-0 flex-1 flex-row items-center gap-2">
            <Text numberOfLines={1} className="text-xs text-foreground-muted">
              {machineLabel}
            </Text>
            <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-secondary">
              {scopeLabel}
            </Text>
          </View>
          {urgentTop ? (
            <Text
              numberOfLines={1}
              className="max-w-36 shrink-0 font-t3-medium text-2xs text-warning-foreground"
            >
              {urgentTop.title}
            </Text>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function MobileHireBotSheet(props: {
  readonly defaultEnvironmentId: EnvironmentId | null;
  readonly onClose: () => void;
  readonly onHired: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environments } = useMobileScopedBotsIndex();
  const allProjects = useProjects();
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);

  const createThreadCmd = useAtomCommand(threadEnvironment.create, { reportFailure: false });
  const upsertBot = useAtomCommand(proactiveBotsEnvironment.upsert, { reportFailure: false });
  const upsertSentinel = useAtomCommand(proactiveBotsEnvironment.upsertSentinel, {
    reportFailure: false,
  });

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(null);
  const effectiveEnvId =
    selectedEnvId ?? props.defaultEnvironmentId ?? environments[0]?.environmentId ?? null;

  const firstPreset = T4_BOT_PLAYBOOKS[0]!;
  const [playbookId, setPlaybookId] = useState<T4BotPlaybookId>(firstPreset.id);
  const [name, setName] = useState(() => formatBotPlaybookDefaultName(firstPreset.id, m));
  const [shortName, setShortName] = useState("");
  const canSetShortName =
    effectiveEnvId !== null &&
    serverConfigs.get(effectiveEnvId)?.environment.capabilities.botShortNames === true;
  const [roleSubtitle, setRoleSubtitle] = useState(() =>
    formatBotPlaybookDefaultSubtitle(firstPreset.id, m),
  );
  const [avatar, setAvatar] = useState<T4BotAvatar>(
    () => firstPreset.defaultAvatar ?? pickRandomBotWinkfoldAvatar(),
  );
  const [avatarPickerOpen, setAvatarPickerOpen] = useState(false);
  const [avatarText, setAvatarText] = useState(firstPreset.defaultAvatarText);
  const [avatarColor, setAvatarColor] = useState<T4BotAvatarColor>(firstPreset.defaultAvatarColor);
  const [assignedProjectIds, setAssignedProjectIds] = useState<ReadonlyArray<ProjectId>>([]);
  const [busy, setBusy] = useState(false);

  const envProjects = allProjects.filter(
    (p) => p.environmentId === effectiveEnvId && !p.isScratch && p.archivedAt === null,
  );
  const realmById = new Map(
    envProjects.map((p) => [p.id, classifyIdentitiesRealm([p.repositoryIdentity])]),
  );
  const selectedRealms = assignedProjectIds
    .map((id) => realmById.get(id))
    .filter((r): r is NonNullable<typeof r> => r !== undefined);
  const locksCompany = selectedRealms.includes("company");
  const locksNonCompany = selectedRealms.length > 0 && !locksCompany;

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
    } else {
      const firstRepo = envProjects[0];
      setAssignedProjectIds(firstRepo ? [firstRepo.id] : []);
    }
  };

  const toggleProject = (projectId: ProjectId) => {
    if (assignedProjectIds.includes(projectId)) {
      setAssignedProjectIds(assignedProjectIds.filter((id) => id !== projectId));
    } else {
      setAssignedProjectIds([...assignedProjectIds, projectId]);
    }
  };

  const pendingHire = useRef<PendingBotHire | "busy" | null>(null);

  const handleHire = async () => {
    if (!effectiveEnvId || pendingHire.current === "busy") return;
    const serverConfig = serverConfigs.get(effectiveEnvId);
    const machineProjects = allProjects.filter((p) => p.environmentId === effectiveEnvId);
    const anchorProject = machineProjects.find((p) => p.isScratch) ?? machineProjects[0] ?? null;
    const anchorProjectId = assignedProjectIds[0] ?? anchorProject?.id ?? null;
    if (!serverConfig || !anchorProjectId) {
      Dialog.alert(gt`Cannot hire Bot yet`, gt`Wait for machine workspace snapshot to load.`);
      return;
    }
    const modelSelection = resolveFirstProviderModelSelection(serverConfig.providers);
    if (!modelSelection) {
      Dialog.alert(gt`No active AI provider configured on this machine`);
      return;
    }
    const preset = T4_BOT_PLAYBOOKS.find((p) => p.id === playbookId) ?? firstPreset;
    const trimmedName = name.trim() || formatBotPlaybookDefaultName(preset.id, m) || gt`New Bot`;
    const target = {
      environmentId: effectiveEnvId,
      projectId: anchorProjectId,
      title: trimmedName,
    };
    const retryThreadId = botHireRetryThread(pendingHire.current, target);
    const threadId = retryThreadId ?? ThreadId.make(uuidv4());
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
          creationSource: "mobile",
        },
      });
      if (created._tag === "Failure") {
        pendingHire.current = null;
        setBusy(false);
        if (isAtomCommandInterrupted(created)) return;
        const err = squashAtomCommandFailure(created);
        Dialog.alert(gt`Could not create Bot`, err instanceof Error ? err.message : gt`Try again.`);
        return;
      }
    }

    const promoted = await upsertBot({
      environmentId: effectiveEnvId,
      input: {
        threadId,
        projectId: anchorProjectId,
        assignedProjectIds: [...assignedProjectIds],
        name: trimmedName,
        ...(canSetShortName && shortName.trim() ? { shortName: shortName.trim() } : {}),
        roleSubtitle: roleSubtitle.trim(),
        avatarText: avatarText.trim() ? avatarText.trim().slice(0, 4) : null,
        avatarColor,
        avatar,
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
      Dialog.alert(
        gt`Could not activate Bot Duty`,
        err instanceof Error ? err.message : gt`Try again.`,
      );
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
    if (sentinelError !== null) {
      Dialog.alert(gt`Specialist hired, but sentinel could not start`, sentinelError);
    } else if (avatarUnsupportedByServer) {
      Dialog.alert(
        gt`Bot saved, but custom avatar was not saved`,
        gt`Update this environment to save custom Bot avatars.`,
      );
    }
    props.onHired(effectiveEnvId, threadId);
  };

  return (
    <Sheet title={gt`New Bot`} dismissDisabled={busy} onClose={props.onClose}>
      <SheetScrollView
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 32,
          gap: 16,
        }}
      >
        {environments.length > 1 ? (
          <FormSection title={gt`Host device`}>
            <View className="flex-row flex-wrap gap-1.5">
              {environments.map((env) => (
                <Button
                  key={env.environmentId}
                  label={env.environmentLabel}
                  size="compact"
                  tone={effectiveEnvId === env.environmentId ? "primary" : "secondary"}
                  disabled={busy}
                  onPress={() => {
                    setSelectedEnvId(env.environmentId);
                    setAssignedProjectIds([]);
                  }}
                />
              ))}
            </View>
          </FormSection>
        ) : null}

        <FormSection title={gt`Starter template`}>
          <View className="flex-row flex-wrap gap-1.5">
            {T4_BOT_PLAYBOOKS.map((preset) => (
              <Button
                key={preset.id}
                label={formatBotPlaybookLabel(preset.id, m)}
                icon="bolt.fill"
                size="compact"
                tone={playbookId === preset.id ? "primary" : "secondary"}
                disabled={busy}
                onPress={() => selectPreset(preset)}
              />
            ))}
          </View>
        </FormSection>

        <FormSection title={gt`Identity & Avatar`}>
          <View className="flex-row items-center gap-2.5">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Choose avatar`}
              disabled={busy}
              onPress={() => setAvatarPickerOpen((open) => !open)}
              className="active:opacity-75"
            >
              <MobileBotAvatar
                name={name || gt`New Bot`}
                avatar={avatar}
                avatarText={avatarText || null}
                avatarColor={avatarColor}
                statusTone="armed"
              />
            </Pressable>
            <TextInput
              value={name}
              editable={!busy}
              onChangeText={setName}
              placeholder={gt`Bot name (e.g. Release Assistant)`}
              className="flex-1 rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
            />
            <Button
              label={gt`Avatar`}
              size="compact"
              tone={avatarPickerOpen ? "primary" : "secondary"}
              disabled={busy}
              onPress={() => setAvatarPickerOpen((open) => !open)}
            />
          </View>
          {avatarPickerOpen ? (
            <View className="mt-2">
              <MobileBotAvatarPicker
                name={name}
                avatar={avatar}
                avatarText={avatarText}
                avatarColor={avatarColor}
                disabled={busy}
                onChangeAvatar={setAvatar}
                onChangeAvatarText={setAvatarText}
                onChangeAvatarColor={setAvatarColor}
              />
            </View>
          ) : null}
          {canSetShortName ? (
            <TextInput
              value={shortName}
              editable={!busy}
              onChangeText={setShortName}
              maxLength={T4_BOT_SHORT_NAME_MAX_LENGTH}
              accessibilityLabel={gt`Short name`}
              placeholder={gt`Short name`}
              className="mt-2 rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
            />
          ) : null}
          <TextInput
            value={roleSubtitle}
            editable={!busy}
            onChangeText={setRoleSubtitle}
            placeholder={gt`Short role description (optional)`}
            className="mt-2 rounded-xl border border-border-subtle bg-screen px-3 py-2.5 text-sm text-foreground"
          />
        </FormSection>

        <FormSection title={gt`Workspace scope`}>
          <View className="flex-row flex-wrap gap-1.5">
            <Button
              label={gt`Global`}
              size="compact"
              tone={assignedProjectIds.length === 0 ? "primary" : "secondary"}
              disabled={busy}
              onPress={() => setAssignedProjectIds([])}
            />
            {envProjects.map((proj) => {
              const selected = assignedProjectIds.includes(proj.id);
              const isCompany = realmById.get(proj.id) === "company";
              const realmConflict =
                !selected && ((locksCompany && !isCompany) || (locksNonCompany && isCompany));
              return (
                <Button
                  key={proj.id}
                  label={proj.title}
                  size="compact"
                  tone={selected ? "primary" : "secondary"}
                  disabled={busy || realmConflict}
                  onPress={() => toggleProject(proj.id)}
                />
              );
            })}
          </View>
        </FormSection>

        <Button
          label={gt`Create & Start`}
          tone="primary"
          disabled={busy || !effectiveEnvId}
          onPress={() => void handleHire()}
        />
      </SheetScrollView>
    </Sheet>
  );
}

export function BotsScreen(
  props: {
    readonly sidebar?: boolean;
    readonly selectedThreadKey?: string | null;
    readonly onRequestVisibility?: () => void;
  } = {},
) {
  const gt = useGT();
  const navigation = useNavigation();
  const registry = use(RegistryContext);
  const workspace = useWorkspaceTabs();
  const primaryColumn = use(NativePrimaryColumnContext);
  const paneRole = usePaneRole();
  const sidebar = props.sidebar === true || paneRole === "sidebar";
  const selectedThreadKey = props.selectedThreadKey ?? primaryColumn?.selectedThreadKey ?? null;
  const insets = useSafeAreaInsets();
  const columnSafeBottom = useNativeColumnLayoutMetrics()?.safeArea.bottom;
  const bottomSafeArea =
    Platform.OS === "ios" ? (columnSafeBottom ?? insets.bottom) : insets.bottom;
  const { themeAppearance } = useAppearancePreferences();
  const selectDetail = useSelectWorkspaceDetail();
  const selectBotThread = (environmentId: EnvironmentId, threadId: ThreadId) => {
    Keyboard.dismiss();
    selectDetail({
      name: "Thread",
      params: { environmentId: String(environmentId), threadId: String(threadId) },
    });
  };
  const allProjects = useProjects();
  const machines = useAtomValue(
    threadListEnvironmentsAtom,
    (state) => state.machineByEnvironmentId,
  );
  const environmentOrder = useAtomValue(environmentOrderAtom);
  const {
    retryingEnvironments,
    environments: rawEnvironments,
    allBots,
    actionableInbox,
    openDigests,
  } = useMobileScopedBotsIndex();
  const hireOpen = useAtomValue(mobileHireBotSheetOpenAtom);
  const setHireOpen = (open: boolean) => registry.set(mobileHireBotSheetOpenAtom, open);

  const roster = useAtomValue(mobileRosterAtom);
  const environments = useMemo(() => {
    const orderIndex = new Map(environmentOrder.map((id, index) => [id, index]));
    const choices = new Map<
      EnvironmentId,
      { environmentId: EnvironmentId; environmentLabel: string }
    >();
    for (const entry of [...rawEnvironments, ...retryingEnvironments, ...roster.cached])
      choices.set(entry.environmentId, entry);
    return [...choices.values()]
      .sort((left, right) => {
        const leftOrder = orderIndex.get(left.environmentId) ?? Number.MAX_SAFE_INTEGER;
        const rightOrder = orderIndex.get(right.environmentId) ?? Number.MAX_SAFE_INTEGER;
        if (leftOrder !== rightOrder) return leftOrder - rightOrder;
        return left.environmentLabel.localeCompare(right.environmentLabel);
      })
      .map((env) => ({
        ...env,
        machineKind: machines.get(env.environmentId) ?? null,
      }));
  }, [rawEnvironments, retryingEnvironments, roster.cached, environmentOrder, machines]);

  const [selectedEnvironmentIds, setSelectedEnvironmentIds] = useState<
    ReadonlyArray<EnvironmentId>
  >([]);
  const [scopeFilter, setScopeFilter] = useState<BotScopeFilter>("all");
  const [needsDecisionOnly, setNeedsDecisionOnly] = useState(false);
  const [showAllInbox, setShowAllInbox] = useState(false);
  const [showAllDigests, setShowAllDigests] = useState(false);
  const [frozenBar, setFrozenBar] = useState<{
    readonly menuId: BotFilterMenuId;
    readonly environmentLabel: string;
    readonly environmentIcon: AppSymbolName | undefined;
    readonly environmentActive: boolean;
    readonly scopeLabel: string;
    readonly scopeActive: boolean;
    readonly showReset: boolean;
  } | null>(null);

  const botTab = workspace?.state.tabs.bots;
  const searchQuery = botTab?.query ?? "";
  const searching = botTab !== undefined && botTab.searchMode !== "resting";

  const availableEnvironmentIdSet = useMemo(
    () => new Set(environments.map((env) => env.environmentId)),
    [environments],
  );
  const effectiveSelectedEnvironmentIds = useMemo(
    () => selectedEnvironmentIds.filter((id) => availableEnvironmentIdSet.has(id)),
    [selectedEnvironmentIds, availableEnvironmentIdSet],
  );
  const selectedEnvironmentIdSet = useMemo(
    () =>
      effectiveSelectedEnvironmentIds.length === 0
        ? null
        : new Set(effectiveSelectedEnvironmentIds),
    [effectiveSelectedEnvironmentIds],
  );
  const selectedEnvironments = environments.filter(
    (env) => selectedEnvironmentIdSet !== null && selectedEnvironmentIdSet.has(env.environmentId),
  );

  const toggleEnvironmentId = (environmentId: EnvironmentId) => {
    setSelectedEnvironmentIds((current) => {
      const valid = current.filter((id) => availableEnvironmentIdSet.has(id));
      const next = valid.includes(environmentId)
        ? valid.filter((id) => id !== environmentId)
        : [...valid, environmentId];
      if (environments.length > 0 && next.length >= environments.length) {
        return [];
      }
      return next;
    });
  };

  const projectTitleByKey = new Map(
    allProjects.map((p) => [`${p.environmentId}:${p.id}`, p.title]),
  );
  const resolveProjectTitle = (envId: EnvironmentId, projId: ProjectId) =>
    projectTitleByKey.get(`${envId}:${projId}`);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredInbox = actionableInbox.filter(
    (card) => selectedEnvironmentIdSet === null || selectedEnvironmentIdSet.has(card.environmentId),
  );
  const filteredDigests = openDigests.filter(
    (card) => selectedEnvironmentIdSet === null || selectedEnvironmentIdSet.has(card.environmentId),
  );
  const needsDecisionCount = filteredInbox.length;

  const filteredBots = allBots.filter((record) => {
    if (
      selectedEnvironmentIdSet !== null &&
      !record.reachableEnvironmentIds.some((id) => selectedEnvironmentIdSet.has(id))
    ) {
      return false;
    }
    if (scopeFilter === "global" && record.bot.assignedProjectIds.length > 0) {
      return false;
    }
    if (scopeFilter === "workspace" && record.bot.assignedProjectIds.length === 0) {
      return false;
    }
    if (needsDecisionOnly && record.urgentInbox.length === 0) {
      return false;
    }
    return matchesBotSearch(record, normalizedQuery, resolveProjectTitle);
  });

  const m = useMessages();
  const saved = roster.cached.flatMap(({ environmentId, environmentLabel, card, offline }) => {
    if (
      needsDecisionOnly ||
      (selectedEnvironmentIdSet && !selectedEnvironmentIdSet.has(environmentId)) ||
      (scopeFilter === "global" && card.assignedProjectIds.length) ||
      (scopeFilter === "workspace" && !card.assignedProjectIds.length)
    )
      return [];
    const subtitle = formatBotScopeSummary(card, (id) => resolveProjectTitle(environmentId, id), m);
    if (
      normalizedQuery &&
      ![environmentLabel, card.name, card.shortName, card.slug && `@${card.slug}`, subtitle]
        .join(" ")
        .toLowerCase()
        .includes(normalizedQuery)
    )
      return [];
    return [
      {
        bot: card,
        environmentId,
        environmentLabel,
        threadKey: scopedThreadKey({ environmentId, threadId: card.threadId }),
        offline,
        extraEnvironmentLabels: [],
        urgentInbox: [] as [],
      },
    ];
  });
  const contacts = [...filteredBots, ...saved];
  const globalBots = contacts.filter((record) => record.bot.assignedProjectIds.length === 0);
  const projectBots = contacts.filter((record) => record.bot.assignedProjectIds.length > 0);

  const environmentFilterLabel = formatMultiSelectFilterLabel(
    selectedEnvironments.map((env) => env.environmentLabel),
    {
      all: gt`All environments`,
      count: (count) => gt`${{ count }} environments`,
    },
  );
  const environmentActive = selectedEnvironments.length > 0;
  const environmentIcon: AppSymbolName | undefined =
    selectedEnvironments.length === 1
      ? selectedEnvironments[0]!.machineKind
        ? ENVIRONMENT_MACHINE_SYMBOLS[selectedEnvironments[0]!.machineKind]
        : "desktopcomputer"
      : undefined;

  const scopeLabel =
    scopeFilter === "global"
      ? gt`Global`
      : scopeFilter === "workspace"
        ? gt`Workspace Bots`
        : gt`All scopes`;
  const scopeActive = scopeFilter !== "all";
  const showNeedsDecision = needsDecisionCount > 0 || needsDecisionOnly;
  const showReset = environmentActive || scopeActive || needsDecisionOnly;

  const displayedEnvironmentLabel = frozenBar?.environmentLabel ?? environmentFilterLabel;
  const displayedEnvironmentIcon = frozenBar ? frozenBar.environmentIcon : environmentIcon;
  const displayedEnvironmentActive = frozenBar?.environmentActive ?? environmentActive;
  const displayedScopeLabel = frozenBar?.scopeLabel ?? scopeLabel;
  const displayedScopeActive = frozenBar?.scopeActive ?? scopeActive;
  const displayedShowReset = frozenBar?.showReset ?? showReset;

  const freezeBarForMenu = (menuId: BotFilterMenuId) => {
    if (Platform.OS !== "ios") return;
    setFrozenBar({
      menuId,
      environmentLabel: environmentFilterLabel,
      environmentIcon,
      environmentActive,
      scopeLabel,
      scopeActive,
      showReset,
    });
  };
  const unfreezeBarForMenu = (menuId: BotFilterMenuId) => {
    setFrozenBar((current) => (current?.menuId === menuId ? null : current));
  };

  const resetFilters = () => {
    setSelectedEnvironmentIds([]);
    setScopeFilter("all");
    setNeedsDecisionOnly(false);
  };

  const defaultHireEnvironmentId =
    effectiveSelectedEnvironmentIds.length === 1 ? effectiveSelectedEnvironmentIds[0]! : null;

  const retryingHosts = retryingEnvironments
    .filter(
      (env) => !selectedEnvironmentIds.length || selectedEnvironmentIds.includes(env.environmentId),
    )
    .map((env) => env.environmentLabel);
  const surfaceClass = sidebar ? "bg-drawer" : "bg-screen";

  return (
    <View className={cn("flex-1", surfaceClass)}>
      {Platform.OS === "android" ? (
        <AppBar
          title="T4 Code"
          titleContent={
            <WorkspaceConnectionTitle
              grow
              onPress={() => openSettings(navigation, "SettingsEnvironments")}
              brand={<CompactBrandTitle accessibilityLabel={gt`T4 Code, Bots`} fit />}
            />
          }
          actions={[
            {
              accessibilityLabel: gt`New bot`,
              icon: "plus",
              onPress: () => setHireOpen(true),
            },
          ]}
          search={
            workspace
              ? {
                  value: searchQuery,
                  onChangeText: (query) =>
                    workspace.dispatch({ type: "query", tab: "bots", query }),
                  placeholder: gt`Search specialists`,
                  active: searching,
                  onOpen: () => {
                    props.onRequestVisibility?.();
                    workspace.dispatch({ type: "search", tab: "bots" });
                  },
                  onClose: () => workspace.cancelSearch("bots"),
                }
              : undefined
          }
        />
      ) : null}

      <ScreenScrollView
        className={cn("flex-1", surfaceClass)}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingBottom:
            Platform.OS === "ios"
              ? Math.max(Math.max(bottomSafeArea, 18) + 18, workspace?.bottomClearance ?? 0) -
                bottomSafeArea
              : Math.max(Math.max(insets.bottom, 18) + 18, workspace?.bottomClearance ?? 0),
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ overflow: "visible" }}
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingTop: 2,
            paddingBottom: 10,
            gap: 8,
            alignItems: "center",
          }}
        >
          {Platform.OS === "android" ? (
            <Chip
              label={gt`New bot`}
              accessibilityLabel={gt`New bot`}
              trailingIcon="plus"
              trailingIconSize={12}
              onPress={() => setHireOpen(true)}
            />
          ) : null}
          <ListFilterMenu
            label={displayedEnvironmentLabel}
            selectionIcon={displayedEnvironmentIcon}
            accessibilityLabel={gt`Filter bots by environment`}
            active={displayedEnvironmentActive}
            onOpenMenu={() => freezeBarForMenu("environment")}
            onCloseMenu={() => unfreezeBarForMenu("environment")}
            actions={[
              {
                id: "all",
                title: gt`All environments`,
                image: "square.stack",
                state: selectedEnvironments.length === 0 ? "on" : "off",
              },
              ...environments.map((env) => ({
                id: JSON.stringify(env.environmentId),
                title: env.environmentLabel,
                image: env.machineKind
                  ? ENVIRONMENT_MACHINE_SYMBOLS[env.machineKind]
                  : "desktopcomputer",
                state:
                  selectedEnvironmentIdSet !== null &&
                  selectedEnvironmentIdSet.has(env.environmentId)
                    ? ("on" as const)
                    : ("off" as const),
                ...(Platform.OS === "ios" ? { attributes: { keepsMenuPresented: true } } : {}),
              })),
            ]}
            onSelect={(id) => {
              if (id === "all") {
                setSelectedEnvironmentIds([]);
              } else {
                const env = environments.find(
                  (candidate) => JSON.stringify(candidate.environmentId) === id,
                );
                if (env) toggleEnvironmentId(env.environmentId);
              }
            }}
          />

          <ListFilterMenu
            label={displayedScopeLabel}
            accessibilityLabel={gt`Filter bots by scope`}
            active={displayedScopeActive}
            onOpenMenu={() => freezeBarForMenu("scope")}
            onCloseMenu={() => unfreezeBarForMenu("scope")}
            actions={[
              {
                id: "all",
                title: gt`All scopes`,
                image: "square.grid.2x2",
                state: scopeFilter === "all" ? "on" : "off",
              },
              {
                id: "global",
                title: gt`Global`,
                image: "globe",
                state: scopeFilter === "global" ? "on" : "off",
              },
              {
                id: "workspace",
                title: gt`Workspace Bots`,
                image: "folder",
                state: scopeFilter === "workspace" ? "on" : "off",
              },
            ]}
            onSelect={(id) => {
              if (id === "all" || id === "global" || id === "workspace") {
                setScopeFilter(id);
              }
            }}
          />

          {showNeedsDecision ? (
            <Chip
              label={gt`Needs decision`}
              accessibilityLabel={gt`Filter bots needing a decision`}
              trailingText={needsDecisionCount >= 2 ? String(needsDecisionCount) : undefined}
              trailingIcon={needsDecisionCount === 1 ? "hand.raised" : undefined}
              trailingIconSize={13}
              selected={needsDecisionOnly}
              glass
              onPress={() => setNeedsDecisionOnly((current) => !current)}
            />
          ) : null}

          {displayedShowReset ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Reset bot filters`}
              hitSlop={6}
              className="active:opacity-70"
              onPress={resetFilters}
            >
              {NATIVE_LIQUID_GLASS_SUPPORTED ? (
                <FilterResetGlass
                  glassEffectStyle="regular"
                  isInteractive
                  colorScheme={themeAppearance}
                  className="size-8 items-center justify-center rounded-full"
                  style={{ borderRadius: 9999 }}
                >
                  <SymbolView
                    name="xmark"
                    size={13}
                    weight="semibold"
                    tintColorClassName="accent-icon-muted"
                  />
                </FilterResetGlass>
              ) : (
                <View className="size-8 items-center justify-center rounded-full bg-subtle">
                  <SymbolView
                    name="xmark"
                    size={13}
                    weight="semibold"
                    tintColorClassName="accent-icon-muted"
                  />
                </View>
              )}
            </Pressable>
          ) : null}
        </ScrollView>

        <View className="gap-4 px-5 pt-1">
          {retryingHosts.length ? (
            <Text accessibilityRole="alert" className="text-xs text-warning-foreground">
              {gt`Retrying Bot sync`} / {retryingHosts.join(", ")}
            </Text>
          ) : null}
          {filteredInbox.length > 0 ? (
            <View className="gap-2">
              <Text className="px-1 font-t3-semibold text-xs text-warning-foreground">
                <T>Awaiting your decision</T>
              </Text>
              {(showAllInbox ? filteredInbox : filteredInbox.slice(0, 4)).map((card) => (
                <MobileBotInboxDecisionCard
                  key={`${card.environmentId}:${card.item.id}`}
                  card={card}
                  showEnvironmentLabel={environments.length > 1}
                  onOpenThread={selectBotThread}
                />
              ))}
              {filteredInbox.length > 4 ? (
                <Button
                  label={
                    showAllInbox
                      ? gt`Show fewer`
                      : gt`Show all (${{ count: filteredInbox.length }})`
                  }
                  size="compact"
                  tone="text"
                  onPress={() => setShowAllInbox((current) => !current)}
                />
              ) : null}
            </View>
          ) : null}

          {filteredDigests.length > 0 ? (
            <View className="gap-2">
              <Text className="px-1 font-t3-semibold text-xs text-foreground-muted">
                <T>Recent digests</T>
              </Text>
              {(showAllDigests ? filteredDigests : filteredDigests.slice(0, 2)).map((card) => (
                <MobileBotInboxDecisionCard
                  key={`${card.environmentId}:${card.item.id}`}
                  card={card}
                  showEnvironmentLabel={environments.length > 1}
                  onOpenThread={selectBotThread}
                />
              ))}
              {filteredDigests.length > 2 ? (
                <Button
                  label={
                    showAllDigests
                      ? gt`Show fewer`
                      : gt`Show all (${{ count: filteredDigests.length }})`
                  }
                  size="compact"
                  tone="text"
                  onPress={() => setShowAllDigests((current) => !current)}
                />
              ) : null}
            </View>
          ) : null}

          {!contacts.length && roster.pending.length && !retryingHosts.length ? (
            <Text className="text-xs text-foreground-muted">
              {gt`Connecting`} / {roster.pending.join(", ")}
            </Text>
          ) : !contacts.length && !retryingHosts.length ? (
            <EmptyState
              title={
                normalizedQuery.length > 0
                  ? gt`No results`
                  : allBots.length === 0
                    ? gt`No bots on duty yet`
                    : gt`No matching bots`
              }
              detail={
                normalizedQuery.length > 0
                  ? gt`No bots matching "${{ query: searchQuery.trim() }}".`
                  : allBots.length === 0
                    ? gt`Create a bot to watch repositories, summarize updates, or run scheduled health checks.`
                    : gt`Try clearing your filters or switching environments.`
              }
              actionLabel={
                allBots.length === 0 && normalizedQuery.length === 0
                  ? gt`New bot`
                  : showReset
                    ? gt`Reset filters`
                    : undefined
              }
              onAction={
                allBots.length === 0 && normalizedQuery.length === 0
                  ? () => setHireOpen(true)
                  : showReset
                    ? resetFilters
                    : undefined
              }
            />
          ) : (
            <>
              {globalBots.length > 0 ? (
                <View className="gap-2">
                  <Text className="px-1 font-t3-semibold text-xs text-foreground-muted">
                    <T>Global</T>
                  </Text>
                  {globalBots.map((record) => (
                    <MobileBotContactRow
                      key={record.threadKey}
                      record={record}
                      selected={sidebar && record.threadKey === selectedThreadKey}
                      resolveProjectTitle={resolveProjectTitle}
                      onPress={() => selectBotThread(record.environmentId, record.bot.threadId)}
                    />
                  ))}
                </View>
              ) : null}

              {projectBots.length > 0 ? (
                <View className="gap-2">
                  <Text className="px-1 font-t3-semibold text-xs text-foreground-muted">
                    <T>Workspace Bots</T>
                  </Text>
                  {projectBots.map((record) => (
                    <MobileBotContactRow
                      key={record.threadKey}
                      record={record}
                      selected={sidebar && record.threadKey === selectedThreadKey}
                      resolveProjectTitle={resolveProjectTitle}
                      onPress={() => selectBotThread(record.environmentId, record.bot.threadId)}
                    />
                  ))}
                </View>
              ) : null}
            </>
          )}
        </View>
      </ScreenScrollView>

      {hireOpen ? (
        <MobileHireBotSheet
          defaultEnvironmentId={defaultHireEnvironmentId}
          onClose={() => setHireOpen(false)}
          onHired={(envId, threadId) => {
            setHireOpen(false);
            selectBotThread(envId, threadId);
          }}
        />
      ) : null}
    </View>
  );
}
