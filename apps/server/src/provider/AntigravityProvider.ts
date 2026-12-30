import { ANTIGRAVITY_BUILTIN_SKILL_SCOPE } from "./Drivers/AntigravitySkills.ts";
import { resolveProviderProbeTimeoutMs } from "@t3tools/provider-core/server/snapshotProbe";
import { ANTIGRAVITY_DEFAULT_MODEL } from "@t3tools/contracts/model";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type {
  ServerProvider,
  ServerProviderModel,
  ServerProviderSlashCommand,
} from "@t3tools/contracts/server";
import type { AntigravitySettings } from "@t3tools/contracts/settings";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as FiberHandle from "effect/FiberHandle";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import {
  acpProviderOptionDescriptors,
  parseSessionModeState,
} from "@t3tools/provider-acp/server/sessionConfig";
import {
  DeferringFailedCheck,
  makeManagedServerProvider,
} from "@t3tools/provider-core/server/managedProvider";
import {
  makeManualOnlyProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import {
  buildServerProvider,
  isCommandMissingCause,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import { resolveUsageLimitsAfterProbe } from "@t3tools/provider-core/server/usageLimits";

import { antigravityThinkingConfig } from "./acp/AntigravityConfig.ts";
import type {
  AntigravityCliUsageProbeContext,
  AntigravityCliUsageTrigger,
} from "./antigravityCliUsage.ts";

const EMPTY_MODEL_CAPABILITIES = createModelCapabilities({ optionDescriptors: [] });
const MAX_WORKSPACE_SNAPSHOTS = 32;
const HEALTH_CHECK_TIMEOUT_MS = 90_000;
const SIGN_IN_MESSAGE = "Sign in with Google to use Antigravity.";
const AUTH_UNCHECKED_MESSAGE =
  "Antigravity is installed. Google account access is not checked yet.";
const ACCOUNT_RESTRICTED_MESSAGE =
  "Google has restricted Antigravity access on this account (Terms of Service). Automated checks and helpers are paused until you sign in again or manually refresh.";
// Set while a finished quota read republishes, so that health check does not read again.
const PublishingUsage = Context.Reference<boolean>("t3/provider/AntigravityPublishingUsage", {
  defaultValue: () => false,
});

type SessionSetupResult = Pick<
  AcpSessionRuntime.AcpSessionRuntimeStartResult["sessionSetupResult"],
  "configOptions" | "models"
>;

type RawThinkingConfig = NonNullable<ReturnType<typeof antigravityThinkingConfig>>;
/** Live and resumed observations omit `currentValue` until an authoritative default is known. */
type ThinkingConfig = Omit<RawThinkingConfig, "currentValue"> & {
  readonly currentValue?: string | undefined;
};

/** Thinking options each model reported when selected; `null` means it has none. */
export type AntigravityThinkingLevels = ReadonlyMap<string, ThinkingConfig | null>;

function thinkingCapabilities(config: ThinkingConfig | null | undefined) {
  const descriptor = config
    ? acpProviderOptionDescriptors({ configOptions: [config], modeState: undefined })[0]
    : undefined;
  if (descriptor?.type !== "select") return EMPTY_MODEL_CAPABILITIES;
  return createModelCapabilities({ optionDescriptors: [descriptor] });
}

/** Levels the last run published, so a restart keeps the defaults the picker still shows. */
function rememberedThinkingLevels(
  models: ReadonlyArray<ServerProviderModel>,
): ReadonlyArray<readonly [string, ThinkingConfig]> {
  return models.flatMap((model) => {
    const descriptor = model.capabilities?.optionDescriptors?.find(
      (option) => option.type === "select" && option.role === "reasoning",
    );
    if (descriptor?.type !== "select") return [];
    const { id, label, description, currentValue, options } = descriptor;
    const config: ThinkingConfig = {
      id,
      name: label,
      description: description ?? null,
      category: "thought_level",
      type: "select",
      currentValue,
      options: options.map((option) => ({
        value: option.id,
        name: option.label,
        description: option.description ?? null,
      })),
    };
    return [[model.slug, config] as const];
  });
}

function selectOptionValues(config: ThinkingConfig): ReadonlyArray<string> {
  return config.options.flatMap((entry) =>
    "value" in entry ? [entry.value] : entry.options.map((option) => option.value),
  );
}

function mergeLiveThinkingConfig(
  existing: ThinkingConfig | null | undefined,
  next: RawThinkingConfig | null,
): ThinkingConfig | null {
  if (next === null) return null;
  if (existing?.currentValue !== undefined) {
    return selectOptionValues(next).includes(existing.currentValue)
      ? { ...next, currentValue: existing.currentValue }
      : next;
  }
  // A live session's value is the thread's choice, not the model's default.
  const { currentValue: _selected, ...withoutDefault } = next;
  return withoutDefault;
}

function sessionModelSlug(setup: SessionSetupResult): string | undefined {
  const config = setup.configOptions?.find(
    (option) => option.id === "model" || option.category === "model",
  );
  return config?.type === "select" ? config.currentValue : setup.models?.currentModelId;
}

export function buildAntigravityModelsFromSession(
  setup: SessionSetupResult,
  thinkingLevels: AntigravityThinkingLevels = new Map(),
  options?: {
    readonly defaultModel?: string | undefined;
    readonly authoritative?: boolean;
    readonly supportsAudioInput?: boolean;
  },
): ReadonlyArray<ServerProviderModel> {
  const config = setup.configOptions?.find(
    (option) => option.id === "model" || option.category === "model",
  );
  const currentValue =
    config?.type === "select" ? config.currentValue : setup.models?.currentModelId;
  const entries =
    config?.type === "select"
      ? config.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options))
      : config === undefined
        ? (setup.models?.availableModels.map((model) => ({
            value: model.modelId,
            name: model.name,
          })) ?? [])
        : [];
  const authoritative = options?.authoritative ?? true;
  const defaultModel =
    options?.defaultModel !== undefined
      ? entries.some((entry) => entry.value === options.defaultModel)
        ? options.defaultModel
        : currentValue
      : authoritative
        ? currentValue
        : undefined;
  const currentThinking = antigravityThinkingConfig(setup.configOptions);
  const seen = new Set<string>();
  // The agent can list two IDs under one name; label the later ones so the picker tells them apart.
  const names = new Set<string>();
  return entries.flatMap((entry): ServerProviderModel[] => {
    if (!entry.value.trim() || seen.has(entry.value)) return [];
    seen.add(entry.value);
    const baseName = entry.name.trim() ? entry.name : entry.value;
    const name = names.has(baseName) ? `${baseName} (${entry.value})` : baseName;
    names.add(baseName);
    const observed =
      authoritative && entry.value === currentValue
        ? (currentThinking ?? null)
        : thinkingLevels.get(entry.value);
    return [
      {
        slug: entry.value,
        name,
        isCustom: false,
        ...(options?.supportsAudioInput ? { supportsAudioInput: true } : {}),
        ...(entry.value === defaultModel
          ? { isDefault: true, aliases: [ANTIGRAVITY_DEFAULT_MODEL] }
          : {}),
        // Levels differ per model. The registry keeps cached levels for a model reported without
        // any, and a cached default for one learned from a live session.
        capabilities: thinkingCapabilities(observed),
      },
    ];
  });
}

function nativeCommands(
  commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
): ReadonlyArray<ServerProviderSlashCommand> {
  const seen = new Set<string>();
  return commands.flatMap((command): ServerProviderSlashCommand[] => {
    if (!command.name.trim() || seen.has(command.name)) return [];
    seen.add(command.name);
    const description = command.description.trim();
    const hint = command.input?.hint.trim();
    return [
      {
        name: command.name,
        ...(description ? { description } : {}),
        ...(hint ? { input: { hint } } : {}),
      },
    ];
  });
}

function offeredSkills(
  skills: ServerProvider["skills"],
  slashCommands: ServerProvider["slashCommands"],
): ServerProvider["skills"] {
  return skills.filter(
    (skill) =>
      skill.scope !== ANTIGRAVITY_BUILTIN_SKILL_SCOPE ||
      slashCommands.some((command) => command.name === skill.name),
  );
}

function isMissingInstallation(error: EffectAcpErrors.AcpError | ProviderSetupError): boolean {
  if (error._tag === "AcpSpawnError") {
    return (
      isCommandMissingCause(error.cause) ||
      (Predicate.isObject(error.cause) && error.cause.code === "ENOENT")
    );
  }
  return (
    error._tag === "ProviderSetupError" &&
    error.operation === "resolve" &&
    /not installed|missing|incomplete|changed on disk|does not publish/i.test(error.detail)
  );
}

interface AntigravityProviderState {
  readonly draft: ServerProviderDraft;
  readonly authRevision: number;
  readonly accountRevision: number;
  readonly restricted: boolean;
  readonly supportsAudioInput: boolean;
}

function hasAccountEmailChanged(
  previous: string | undefined,
  next: string | undefined,
): boolean {
  return (
    previous !== undefined &&
    next !== undefined &&
    previous.trim().toLowerCase() !== next.trim().toLowerCase()
  );
}

function withAccountEmail(
  auth: ServerProviderDraft["auth"],
  email: string | undefined,
): ServerProviderDraft["auth"] {
  const { email: _previous, ...rest } = auth;
  return email ? { ...rest, email } : rest;
}

interface AntigravityProviderOptions {
  readonly environment?: NodeJS.ProcessEnv;
  readonly stampIdentity: (snapshot: ServerProviderDraft) => Effect.Effect<ServerProvider>;
  readonly probe: Effect.Effect<
    EffectAcpSchema.InitializeResponse,
    EffectAcpErrors.AcpError | ProviderSetupError
  >;
  readonly supportsTextGeneration: Effect.Effect<boolean>;
  readonly probeUsage?: (
    context: AntigravityCliUsageProbeContext,
    trigger?: AntigravityCliUsageTrigger,
  ) => Effect.Effect<ServerProviderUsageLimits | undefined>;
  readonly clearUsage?: Effect.Effect<void>;
  readonly quarantineUsage?: Effect.Effect<void>;
  readonly persistedRestricted?: boolean;
  readonly persistRestricted?: (restricted: boolean) => Effect.Effect<void>;
  readonly enrichVersionAdvisory?: (snapshot: ServerProvider) => Effect.Effect<ServerProvider>;
  readonly resolveMaintenance?: Effect.Effect<ProviderMaintenanceCapabilities>;
  /** Republishes the snapshot when something `stampIdentity` reads besides the draft changes. */
  readonly snapshotInputChanges?: Stream.Stream<unknown>;
  readonly canInstall?: boolean;
  readonly auth?: { readonly type: string; readonly label: string };
  readonly readAccountEmail?: Effect.Effect<string | undefined>;
  /** Modes the last session advertised, saved because initialize alone does not report them. */
  readonly rememberedRuntimeModes?: ReadonlyArray<RuntimeMode>;
  readonly rememberRuntimeModes?: (modes: ReadonlyArray<RuntimeMode>) => Effect.Effect<void>;
  /** Last saved values, because passive health checks do not open an ACP session to observe slash commands, thinking levels, or unversioned overrides. */
  readonly rememberedMetadata?: Pick<ServerProvider, "version" | "slashCommands" | "models">;
}

const AUTO_USAGE_TICK = "1 minute";

const RUNTIME_MODES_WITHOUT_AUTO = [
  "approval-required",
  "auto-accept-edits",
  "full-access",
] as const;

/** Auto is offered only where the session advertises agy's own Auto; elsewhere it runs Supervised. */
function antigravityRuntimeModes(
  sessionSetupResult: AcpSessionRuntime.AcpSessionRuntimeStartResult["sessionSetupResult"],
): ReadonlyArray<RuntimeMode> {
  return parseSessionModeState(sessionSetupResult)?.availableModes.some(
    (mode) => mode.id === "auto",
  )
    ? ["approval-required", "auto-accept-edits", "auto", "full-access"]
    : RUNTIME_MODES_WITHOUT_AUTO;
}

export const makeAntigravityProvider = Effect.fn("makeAntigravityProvider")(function* (
  settings: AntigravitySettings,
  options: AntigravityProviderOptions,
) {
  const usesCredentials =
    options.auth?.type === "gemini-api-key" || options.auth?.type === "agent-platform";
  const signInMessage = usesCredentials
    ? `Connect with ${options.auth.label} to use Antigravity and load models.`
    : SIGN_IN_MESSAGE;
  const authUncheckedMessage = usesCredentials
    ? `Antigravity is installed. Connect with ${options.auth.label} to load models.`
    : AUTH_UNCHECKED_MESSAGE;
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const initiallyRestricted = options.persistedRestricted === true;
  const initialDraft = {
    ...buildServerProvider({
      presentation: {
        displayName: "Antigravity",
        showInteractionModeToggle: false,
        supportedRuntimeModes: options.rememberedRuntimeModes ?? RUNTIME_MODES_WITHOUT_AUTO,
      },
      enabled: settings.enabled,
      checkedAt,
      models: [],
      slashCommands: options.rememberedMetadata?.slashCommands ?? [],
      probe: {
        installed: false,
        version: options.rememberedMetadata?.version ?? null,
        status: initiallyRestricted ? "error" : "warning",
        auth: { status: "unknown", ...(options.auth ? { type: options.auth.type } : {}) },
        message: !settings.enabled
          ? "Antigravity is disabled in T4 Code settings."
          : initiallyRestricted
            ? ACCOUNT_RESTRICTED_MESSAGE
            : "Checking Antigravity availability.",
      },
    }),
    setup: { canAuthenticate: true, canInstall: options.canInstall ?? true },
    supportsConversationRollback: true,
    supportsTextGeneration: false,
    workspaceSnapshots: [],
  } satisfies ServerProviderDraft;
  const metadata = yield* SubscriptionRef.make<AntigravityProviderState>({
    draft: initialDraft,
    authRevision: 0,
    accountRevision: 0,
    restricted: initiallyRestricted,
    supportsAudioInput: false,
  });
  // Preserve disk-discovered skills when callbacks replace workspace commands; the registry will not rescan them.
  const discoveredSkills = new Map<string, ServerProvider["skills"]>();
  const thinkingLevels = new Map<string, ThinkingConfig | null>(
    rememberedThinkingLevels(options.rememberedMetadata?.models ?? []),
  );
  let defaultModelSlug: string | undefined;
  const observeThinkingLevels = (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined,
    authoritative: boolean,
  ) => {
    const model = configOptions?.find(
      (option) => option.id === "model" || option.category === "model",
    );
    if (model?.type !== "select" || !model.currentValue) return;
    const next = antigravityThinkingConfig(configOptions) ?? null;
    if (authoritative) {
      thinkingLevels.set(model.currentValue, next);
      return;
    }
    thinkingLevels.set(
      model.currentValue,
      mergeLiveThinkingConfig(thinkingLevels.get(model.currentValue), next),
    );
  };
  const rememberRuntimeModes = Effect.fn("AntigravityProvider.rememberRuntimeModes")(function* (
    previous: ReadonlyArray<RuntimeMode> | undefined,
    next: ReadonlyArray<RuntimeMode>,
  ) {
    if (options.rememberRuntimeModes && previous?.join() !== next.join()) {
      yield* options.rememberRuntimeModes(next);
    }
  });
  const getSnapshot = SubscriptionRef.get(metadata).pipe(
    Effect.flatMap((state) => options.stampIdentity(state.draft)),
  );

  // Opt-in quota check: Refresh clicks, plus a slow timer when the user chose automatic checks.
  // One read runs at a time; sign-in and sign-out interrupt it so a stale account never lands.
  const usageRead = yield* FiberHandle.make<void, never>();
  const republish = yield* Deferred.make<Effect.Effect<ServerProvider>>();
  const refreshUsage = Effect.fn("AntigravityProvider.refreshUsage")(function* (
    trigger: AntigravityCliUsageTrigger = "manual",
  ) {
    if (!settings.enabled || !options.probeUsage || (yield* PublishingUsage)) return;
    const before = yield* SubscriptionRef.get(metadata);
    if (before.restricted) return;
    const context: AntigravityCliUsageProbeContext = {
      version: before.draft.version,
      // Status stays unknown until a session starts; agy aborts fast on a sign-in prompt, so only skip known sign-outs.
      authenticated: before.draft.auth.status !== "unauthenticated",
    };
    const startedAccountRevision = before.accountRevision;
    yield* FiberHandle.run(
      usageRead,
      options.probeUsage(context, trigger).pipe(
        Effect.flatMap((probed) => {
          if (probed === undefined) return Effect.succeed(false);
          return SubscriptionRef.modify(metadata, (state) => {
            // After sign-out an in-flight read must not restore account windows. A pure
            // capability signal (e.g. unsupported) carries no account data and still publishes.
            const signedOutWithAccountWindows =
              state.draft.auth.status === "unauthenticated" && probed.windows.length > 0;
            if (
              state.restricted ||
              state.accountRevision !== startedAccountRevision ||
              signedOutWithAccountWindows
            ) {
              return [false, state] as const;
            }
            const nextLimits = resolveUsageLimitsAfterProbe({
              published: state.draft.usageLimits,
              probed,
            });
            return [
              true,
              {
                ...state,
                draft: {
                  ...state.draft,
                  usageLimits: nextLimits,
                },
              },
            ] as const;
          });
        }),
        Effect.flatMap((updated) =>
          updated
            ? Deferred.await(republish).pipe(
                Effect.flatten,
                Effect.provideService(PublishingUsage, true),
                Effect.ignoreCause({ log: true }),
                Effect.asVoid,
              )
            : Effect.void,
        ),
      ),
      // Store the fiber before it runs, so a sign-out during the read can interrupt it.
      { onlyIfMissing: true, startImmediately: false },
    );
    yield* FiberHandle.awaitEmpty(usageRead);
  });
  const resetUsage = Effect.gen(function* () {
    yield* FiberHandle.clear(usageRead);
    if (options.clearUsage) yield* options.clearUsage;
  });

  const persistRestricted = (restricted: boolean) =>
    options.persistRestricted ? options.persistRestricted(restricted) : Effect.void;

  const clearAccountRestriction = Effect.fn("AntigravityProvider.clearAccountRestriction")(
    function* () {
      const wasRestricted = yield* SubscriptionRef.modify(metadata, (state) => [
        state.restricted,
        state.restricted ? { ...state, restricted: false } : state,
      ]);
      if (wasRestricted) {
        yield* persistRestricted(false);
      }
    },
  );

  const onAccountRestricted = Effect.fn("AntigravityProvider.onAccountRestricted")(function* () {
    yield* FiberHandle.clear(usageRead);
    if (options.quarantineUsage) yield* options.quarantineUsage;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    yield* SubscriptionRef.update(metadata, (state) => ({
      ...state,
      restricted: true,
      draft: {
        ...state.draft,
        status: "error" as const,
        message: ACCOUNT_RESTRICTED_MESSAGE,
        checkedAt: updatedAt,
        supportsTextGeneration: false,
      },
    }));
    yield* persistRestricted(true);
  });

  const isRestricted = SubscriptionRef.get(metadata).pipe(Effect.map((state) => state.restricted));

  const checkProvider = Effect.fn("checkAntigravityProvider")(function* () {
    if (!settings.enabled) return yield* getSnapshot;
    const before = yield* SubscriptionRef.get(metadata);
    // Stop all automated background health probes while a ToS restriction is active.
    if (before.restricted) return yield* options.stampIdentity(before.draft);
    const timeoutMs = resolveProviderProbeTimeoutMs(
      "antigravity",
      HEALTH_CHECK_TIMEOUT_MS,
      options.environment,
    );
    const result = yield* options.probe.pipe(Effect.timeoutOption(timeoutMs), Effect.result);
    const initialized =
      Result.isSuccess(result) && Option.isSome(result.success) ? result.success.value : undefined;
    const version = initialized?.agentInfo?.version;
    const failure = Result.isFailure(result) ? result.failure : undefined;
    const missingInstallation = failure !== undefined && isMissingInstallation(failure);
    const errorMessage =
      initialized !== undefined
        ? undefined
        : failure?._tag === "ProviderSetupError"
          ? failure.detail.trim() || "Antigravity could not complete its local health check."
          : missingInstallation
            ? "Antigravity ACP runtime is not installed or its executable could not be found."
            : failure
              ? "Antigravity could not complete its local health check."
              : `Antigravity did not respond to its local health check within ${timeoutMs / 1_000} seconds.`;
    const supportsTextGeneration =
      initialized !== undefined ? yield* options.supportsTextGeneration : false;
    const accountEmail =
      options.readAccountEmail && !missingInstallation ? yield* options.readAccountEmail : undefined;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const applyCheck = (state: AntigravityProviderState) => {
      if (state.authRevision !== before.authRevision) return state;
      const { message: _previousMessage, ...draft } = state.draft;
      const authenticated = draft.auth.status === "authenticated";
      const nextAuth =
        options.readAccountEmail && draft.auth.status !== "unauthenticated"
          ? withAccountEmail(draft.auth, accountEmail)
          : draft.auth;
      const emailChanged =
        options.readAccountEmail !== undefined &&
        draft.auth.status !== "unauthenticated" &&
        hasAccountEmailChanged(draft.auth.email, accountEmail);
      const message =
        errorMessage ??
        (authenticated
          ? undefined
          : draft.auth.status === "unauthenticated"
            ? signInMessage
            : authUncheckedMessage);
      return {
        ...state,
        ...(emailChanged ? { accountRevision: state.accountRevision + 1 } : {}),
        draft: {
          ...draft,
          auth: nextAuth,
          installed: !missingInstallation,
          // Lightweight custom-launcher probes lack versions; preserve the real handshake's version.
          version: version === "unknown" ? draft.version : version || draft.version,
          status: errorMessage ? "error" : authenticated ? "ready" : "warning",
          checkedAt: updatedAt,
          usageLimits: missingInstallation || emailChanged ? undefined : draft.usageLimits,
          ...(missingInstallation
            ? {
                models: [],
                slashCommands: [],
                skills: [],
                workspaceSnapshots: [],
                supportsTextGeneration: false,
              }
            : {}),
          ...(initialized !== undefined
            ? {
                supportsTextGeneration:
                  supportsTextGeneration && draft.auth.status !== "unauthenticated",
              }
            : {}),
          ...(message ? { message } : {}),
        },
      } satisfies AntigravityProviderState;
    };
    // This state is published as it changes, so a failure the managed provider discards stays out.
    const deferFailure = errorMessage !== undefined && (yield* DeferringFailedCheck);
    const next = yield* SubscriptionRef.modifySome(metadata, (state) => {
      const checked = applyCheck(state);
      const stored = deferFailure && state.draft.status === "ready" ? state : checked;
      return [checked, stored === state ? Option.none() : Option.some(stored)];
    });
    const stamped = yield* options.stampIdentity(next.draft);
    if (!options.enrichVersionAdvisory) return stamped;
    const enriched = yield* options.enrichVersionAdvisory(stamped);
    const versionAdvisory = enriched.versionAdvisory;
    if (
      !deferFailure &&
      versionAdvisory !== undefined &&
      versionAdvisory !== stamped.versionAdvisory
    ) {
      yield* SubscriptionRef.update(metadata, (state) =>
        state.authRevision === next.authRevision
          ? { ...state, draft: { ...state.draft, versionAdvisory } }
          : state,
      );
    }
    return enriched;
  });

  const resolveMaintenance =
    options.resolveMaintenance ??
    Effect.succeed(
      makeManualOnlyProviderMaintenanceCapabilities({
        provider: ProviderDriverKind.make("antigravity"),
        packageName: null,
      }),
    );
  const managed = yield* makeManagedServerProvider({
    resolveMaintenance: () => resolveMaintenance,
    getSettings: Effect.succeed(settings),
    streamSettings: Stream.empty,
    haveSettingsChanged: () => false,
    initialSnapshot: () => getSnapshot,
    checkProvider: checkProvider(),
    enrichSnapshot: ({ snapshot, publishSnapshot }) =>
      Stream.merge(
        SubscriptionRef.changes(metadata),
        Stream.mapEffect(options.snapshotInputChanges ?? Stream.empty, () =>
          SubscriptionRef.get(metadata),
        ),
      ).pipe(
        // Enrichment retains the published windows. Let the health check publish a new
        // identity and its windows together.
        Stream.filter(
          (state) =>
            !state.draft.usageLimits?.windows.length ||
            state.draft.auth.email === snapshot.auth.email,
        ),
        Stream.runForEach((state) =>
          options.stampIdentity(state.draft).pipe(Effect.flatMap(publishSnapshot)),
        ),
      ),
  });
  yield* Deferred.succeed(republish, managed.refresh);

  if (settings.enabled && settings.usageProbeMode === "auto" && options.probeUsage) {
    // Ticks are cheap: the probe itself decides when agy actually runs (interval and failure backoff).
    yield* Effect.sleep(AUTO_USAGE_TICK).pipe(
      Effect.andThen(refreshUsage("automatic").pipe(Effect.ignoreCause({ log: true }))),
      Effect.forever,
      Effect.forkScoped,
    );
  }

  const onSessionStarted = Effect.fn("AntigravityProvider.onSessionStarted")(function* (
    started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
    cwd?: string,
    session?: { readonly resumed?: boolean },
  ) {
    if (!settings.enabled) return;
    const fresh = session?.resumed !== true;
    const modelSlug = sessionModelSlug(started.sessionSetupResult);
    // A new chat can start at another level than the one the catalog probe recorded for the model.
    const authoritative =
      fresh &&
      (session === undefined ||
        modelSlug === undefined ||
        thinkingLevels.get(modelSlug)?.currentValue === undefined);
    const supportsAudioInput =
      started.initializeResult.agentCapabilities?.promptCapabilities?.audio === true;
    if (fresh && modelSlug) defaultModelSlug = modelSlug;
    observeThinkingLevels(started.sessionSetupResult.configOptions, authoritative);
    const before = yield* SubscriptionRef.get(metadata);
    const supportsTextGeneration = yield* options.supportsTextGeneration;
    const accountEmail = options.readAccountEmail ? yield* options.readAccountEmail : undefined;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const supportedRuntimeModes = antigravityRuntimeModes(started.sessionSetupResult);
    const previousModes = yield* SubscriptionRef.modify(metadata, (state) => {
      if (
        state.authRevision !== before.authRevision &&
        state.draft.auth.status === "unauthenticated"
      ) {
        return [supportedRuntimeModes, state] as const;
      }
      const { message: _previousMessage, ...draft } = state.draft;
      const workspaces = draft.workspaceSnapshots ?? [];
      const workspace = cwd ? workspaces.find((entry) => entry.cwd === cwd) : undefined;
      const emailChanged = hasAccountEmailChanged(draft.auth.email, accountEmail);
      const authStatusChanged = draft.auth.status !== "authenticated";
      // Routine session starts on the same login must not bump accountRevision and discard an in-flight quota probe.
      const accountChanged = draft.auth.status === "unauthenticated" || emailChanged;
      const next = {
        authRevision: authStatusChanged || emailChanged ? state.authRevision + 1 : state.authRevision,
        accountRevision: accountChanged ? state.accountRevision + 1 : state.accountRevision,
        restricted: false,
        supportsAudioInput,
        draft: {
          ...draft,
          ...(emailChanged ? { usageLimits: undefined } : {}),
          installed: true,
          status: "ready",
          version: started.initializeResult.agentInfo?.version || draft.version,
          auth: {
            status: "authenticated",
            type: options.auth?.type ?? "oauth-personal",
            label: options.auth?.label ?? "Google account",
            ...(accountEmail ? { email: accountEmail } : {}),
          },
          checkedAt: updatedAt,
          models: buildAntigravityModelsFromSession(started.sessionSetupResult, thinkingLevels, {
            defaultModel: defaultModelSlug,
            authoritative,
            supportsAudioInput,
          }),
          supportedRuntimeModes,
          supportsTextGeneration,
          ...(cwd
            ? {
                workspaceSnapshots: [
                  ...workspaces.filter((entry) => entry.cwd !== cwd),
                  {
                    cwd,
                    checkedAt: updatedAt,
                    slashCommands: workspace?.slashCommands ?? draft.slashCommands,
                    skills: offeredSkills(
                      discoveredSkills.get(cwd) ?? workspace?.skills ?? [],
                      workspace?.slashCommands ?? draft.slashCommands,
                    ),
                  },
                ].slice(-MAX_WORKSPACE_SNAPSHOTS),
              }
            : {}),
        },
      } satisfies AntigravityProviderState;
      return [draft.supportedRuntimeModes, next] as const;
    });
    yield* rememberRuntimeModes(previousModes, supportedRuntimeModes);
    if (before.restricted) {
      yield* persistRestricted(false);
    }
    const after = yield* SubscriptionRef.get(metadata);
    if (
      options.enrichVersionAdvisory &&
      after.draft.version !== null &&
      after.draft.version !== before.draft.version
    ) {
      const stamped = yield* options.stampIdentity(after.draft).pipe(Effect.option);
      const enriched = Option.isSome(stamped)
        ? yield* options.enrichVersionAdvisory(stamped.value).pipe(Effect.option)
        : Option.none<ServerProvider>();
      if (
        Option.isSome(stamped) &&
        Option.isSome(enriched) &&
        enriched.value.versionAdvisory !== undefined &&
        enriched.value.versionAdvisory !== stamped.value.versionAdvisory
      ) {
        const versionAdvisory = enriched.value.versionAdvisory;
        yield* SubscriptionRef.update(metadata, (state) =>
          state.authRevision === after.authRevision
            ? { ...state, draft: { ...state.draft, versionAdvisory } }
            : state,
        );
      }
    }
  });

  const onConfigOptionsUpdated = Effect.fn("AntigravityProvider.onConfigOptionsUpdated")(function* (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
    update?: { readonly fromCatalogProbe?: boolean },
  ) {
    // Only catalog probes report a model's default level; live sessions carry per-thread overrides.
    const authoritative = update?.fromCatalogProbe === true;
    observeThinkingLevels(configOptions, authoritative);
    yield* SubscriptionRef.updateSome(metadata, (state) => {
      if (state.draft.auth.status !== "authenticated") return Option.none();
      const models = buildAntigravityModelsFromSession({ configOptions }, thinkingLevels, {
        defaultModel: defaultModelSlug,
        authoritative,
        supportsAudioInput: state.supportsAudioInput,
      });
      if (Equal.equals(state.draft.models, models)) return Option.none();
      return Option.some({ ...state, draft: { ...state.draft, models } });
    });
  });

  const onAvailableCommands = Effect.fn("AntigravityProvider.onAvailableCommands")(function* (
    commands: ReadonlyArray<EffectAcpSchema.AvailableCommand>,
    cwd?: string,
  ) {
    if (!settings.enabled) return;
    const slashCommands = nativeCommands(commands);
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    yield* SubscriptionRef.update(metadata, (state) => {
      if (state.draft.auth.status === "unauthenticated") return state;
      return {
        ...state,
        draft: {
          ...state.draft,
          slashCommands,
          ...(cwd
            ? {
                workspaceSnapshots: [
                  ...(state.draft.workspaceSnapshots ?? []).filter((entry) => entry.cwd !== cwd),
                  {
                    cwd,
                    checkedAt: updatedAt,
                    slashCommands,
                    skills: offeredSkills(
                      discoveredSkills.get(cwd) ??
                        state.draft.workspaceSnapshots?.find((entry) => entry.cwd === cwd)
                          ?.skills ??
                        [],
                      slashCommands,
                    ),
                  },
                ].slice(-MAX_WORKSPACE_SNAPSHOTS),
              }
            : {}),
        },
      };
    });
  });

  const clearAccountMetadata = Effect.fn("AntigravityProvider.clearAccountMetadata")(function* (
    clearQuarantine: boolean,
  ) {
    if (clearQuarantine) {
      yield* resetUsage;
      yield* clearAccountRestriction();
    } else {
      yield* FiberHandle.clear(usageRead);
    }
    if (!settings.enabled) return;
    const updatedAt = DateTime.formatIso(yield* DateTime.now);
    const previousModes = yield* SubscriptionRef.modify(metadata, (state) => [
      state.draft.supportedRuntimeModes,
      {
        authRevision: state.authRevision + 1,
        accountRevision: state.accountRevision + 1,
        restricted: clearQuarantine ? false : state.restricted,
        supportsAudioInput: false,
        draft: {
          ...state.draft,
          auth: {
            status: "unauthenticated",
            ...(usesCredentials ? options.auth : {}),
          },
          status: clearQuarantine || !state.restricted ? "warning" : "error",
          message:
            !clearQuarantine && state.restricted ? ACCOUNT_RESTRICTED_MESSAGE : signInMessage,
          checkedAt: updatedAt,
          models: [],
          slashCommands: [],
          skills: [],
          workspaceSnapshots: [],
          supportedRuntimeModes: RUNTIME_MODES_WITHOUT_AUTO,
          supportsTextGeneration: false,
          usageLimits: undefined,
        },
      } satisfies AntigravityProviderState,
    ]);
    yield* rememberRuntimeModes(previousModes, RUNTIME_MODES_WITHOUT_AUTO);
    discoveredSkills.clear();
    thinkingLevels.clear();
    defaultModelSlug = undefined;
  });

  const snapshotForCwd = Effect.fn("AntigravityProvider.snapshotForCwd")(function* (
    cwd: string,
    skills?: ServerProvider["skills"],
  ) {
    if (skills) {
      discoveredSkills.set(cwd, skills);
      yield* SubscriptionRef.update(metadata, (state) =>
        state.draft.workspaceSnapshots?.some((entry) => entry.cwd === cwd)
          ? {
              ...state,
              draft: {
                ...state.draft,
                workspaceSnapshots: state.draft.workspaceSnapshots.map((entry) =>
                  entry.cwd === cwd
                    ? { ...entry, skills: offeredSkills(skills, entry.slashCommands) }
                    : entry,
                ),
              },
            }
          : state,
      );
    }
    const snapshot = yield* getSnapshot;
    const workspace = snapshot.workspaceSnapshots?.find((entry) => entry.cwd === cwd);
    const resolvedSkills = offeredSkills(
      skills ?? discoveredSkills.get(cwd) ?? workspace?.skills ?? [],
      workspace?.slashCommands ?? snapshot.slashCommands,
    );
    return workspace
      ? { ...snapshot, slashCommands: workspace.slashCommands, skills: resolvedSkills }
      : { ...snapshot, skills: resolvedSkills };
  });

  return {
    snapshot: { ...managed, getSnapshot },
    refreshUsage,
    onAccountRestricted: onAccountRestricted(),
    clearAccountRestriction: clearAccountRestriction(),
    isRestricted,
    onSessionStarted,
    onConfigOptionsUpdated,
    onAvailableCommands,
    // The new sign-in may be another account. Clear its cached limits and any restriction/quarantine
    // so a previous account's state cannot bleed into the new account.
    onSignedIn: resetUsage.pipe(
      Effect.andThen(clearAccountRestriction()),
      Effect.andThen(
        SubscriptionRef.update(metadata, (state) => {
          const { usageLimits: _previousAccount, ...draft } = state.draft;
          return {
            ...state,
            authRevision: state.authRevision + 1,
            accountRevision: state.accountRevision + 1,
            restricted: false,
            draft: {
              ...draft,
              auth: withAccountEmail(draft.auth, undefined),
            },
          };
        }),
      ),
      Effect.andThen(
        Deferred.await(republish).pipe(
          Effect.flatten,
          Effect.provideService(PublishingUsage, true),
        ),
      ),
      Effect.asVoid,
    ),
    onSignedOut: clearAccountMetadata(true),
    onAuthRequired: clearAccountMetadata(false),
    snapshotForCwd,
  };
});
