#!/usr/bin/env node

// oxlint-disable-next-line effecttsgo/node-builtin-import -- Packaging script hashes local build inputs synchronously with NodeCrypto.
import * as NodeCrypto from "node:crypto";
import * as NodeModule from "node:module";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import Plist from "plist";
import { acquireDevRunnerLock } from "./lib/dev-runner-lock.ts";
import { loadRepoEnv } from "./lib/public-config.ts";
import {
  buildProfileEnv,
  detectT4BuildProfile,
  formatBuildProfileSummary,
  wrapCommandWithBuildProfile,
} from "./lib/t4-build-profile.ts";

const relay = "https://relay.appstoreprice.com";
const team = "PRYY9PKKUP";
const bundleId = "com.frameflowtech.t4code";
const APP_STORE_PROVISIONING_PROFILES = {
  [bundleId]: "T4Code AppStore Main",
  [`${bundleId}.widgets`]: "T4Code AppStore Widgets",
  [`${bundleId}.sharing`]: "T4Code AppStore Sharing",
} as const;
const BUILD_NUMBER_PATTERN = /^\d+$/u;
const DELIVERY_UUID_PATTERN = /Delivery UUID:\s*([0-9a-f-]+)/iu;

const DEFAULT_FAILURE_TAIL_LINES = 100;
const DEFAULT_FAILURE_MAX_CHARS = 14_000;
const MAX_LINE_CHARS = 500;
const MAX_KEY_ERROR_LINES = 30;

const KEY_ERROR_LINE_PATTERN =
  /(?:^|[\s:])(?:fatal error|error):|\*\*\s*(?:BUILD|ARCHIVE|EXPORT)\s+FAILED\s*\*\*|\bld:\s+.*(?:error|symbol\(s\) not found)|Undefined symbols|Provisioning profile|Code Signing Error|Command .+ failed/i;

export class PackagingError extends Schema.TaggedError<
  PackagingError,
  { readonly brand: unique symbol }
>()("PackagingError", {
  message: Schema.String,
  exitCode: Schema.optional(Schema.Number),
  logPath: Schema.optional(Schema.String),
}) {}

const ensure = (ok: boolean, message: string, exitCode?: number) =>
  ok ? Effect.void : Effect.fail(new PackagingError({ message, exitCode }));

export const formatDuration = (ms: number): string => {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${mins}m${rem}s`;
};

export function nextBuildNumber(
  current: string,
  now: Date = DateTime.toDate(DateTime.nowUnsafe()),
): string {
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const todayFirst = BigInt(`${yyyy}${mm}${dd}01`);
  const trimmed = current.trim();
  const parsedCurrent = BUILD_NUMBER_PATTERN.test(trimmed) ? BigInt(trimmed) : 0n;
  return (parsedCurrent >= todayFirst ? parsedCurrent + 1n : todayFirst).toString();
}

export function extractDeliveryUuid(logContent: string): string | undefined {
  return DELIVERY_UUID_PATTERN.exec(logContent)?.[1];
}

export function buildExportOptionsPlist(mode: "ad-hoc" | "app-store"): string {
  if (mode === "app-store") {
    return Plist.build({
      method: "app-store-connect",
      signingStyle: "manual",
      teamID: team,
      signingCertificate: "Apple Distribution",
      provisioningProfiles: APP_STORE_PROVISIONING_PROFILES,
      uploadSymbols: true,
      compileBitcode: false,
      manageAppVersionAndBuildNumber: false,
    });
  }
  return Plist.build({
    method: "release-testing",
    signingStyle: "automatic",
    teamID: team,
    manageAppVersionAndBuildNumber: false,
  });
}

const clipLine = (line: string): string =>
  line.length > MAX_LINE_CHARS
    ? `${line.slice(0, MAX_LINE_CHARS)}… [truncated ${line.length - MAX_LINE_CHARS} chars]`
    : line;

export function summarizeBuildFailure(
  logContent: string,
  options: { readonly tailLines?: number; readonly maxChars?: number } = {},
): string {
  const tailLimit = options.tailLines ?? DEFAULT_FAILURE_TAIL_LINES;
  const maxChars = options.maxChars ?? DEFAULT_FAILURE_MAX_CHARS;
  const normalized = logContent.replace(/\r\n?/g, "\n").trimEnd();
  if (!normalized) return "(日志为空)";

  const allLines = normalized.split("\n");
  const tailStart = Math.max(0, allLines.length - tailLimit);
  const tailLines = allLines.slice(tailStart).map(clipLine);

  const seenKeyErrors = new Set<string>();
  const keyErrors: string[] = [];
  for (let i = 0; i < tailStart; i += 1) {
    const raw = allLines[i]!;
    if (!KEY_ERROR_LINE_PATTERN.test(raw)) continue;
    const clipped = clipLine(raw.trim());
    if (seenKeyErrors.has(clipped)) continue;
    seenKeyErrors.add(clipped);
    keyErrors.push(`L${i + 1}: ${clipped}`);
    if (keyErrors.length >= MAX_KEY_ERROR_LINES) break;
  }

  const sections: string[] = [];
  if (keyErrors.length > 0) {
    sections.push(`--- 关键报错摘要 (${keyErrors.length} 条) ---\n${keyErrors.join("\n")}`);
  }
  const tailHeader =
    tailStart > 0
      ? `--- 日志末尾 ${tailLines.length} 行（共 ${allLines.length} 行）---`
      : `--- 日志内容（共 ${allLines.length} 行）---`;
  sections.push(`${tailHeader}\n${tailLines.join("\n")}`);

  const combined = sections.join("\n\n");
  if (combined.length <= maxChars) return combined;
  return `… [摘要超出 ${maxChars} 字符，已保留末尾]\n${combined.slice(combined.length - maxChars)}`;
}

const capture = Effect.fn("ios-package.capture")(function* (
  executable: string,
  args: string[],
  options: ChildProcess.CommandOptions = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make(executable, args, { ...options, stdin: "ignore" }),
  );
  const [out, err, code] = yield* Effect.all(
    [
      Stream.mkString(Stream.decodeText(child.stdout)),
      Stream.mkString(Stream.decodeText(child.stderr)),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  );
  yield* ensure(Number(code) === 0, `${executable} 失败 (${code})：${err.trim()}`, Number(code));
  return { out: out.trim(), err };
});

const run = Effect.fn("ios-package.run")(function* (
  executable: string,
  args: string[],
  options: ChildProcess.CommandOptions = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const code = yield* spawner.exitCode(
    ChildProcess.make(executable, args, {
      ...options,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  yield* ensure(Number(code) === 0, `${executable} 退出码 ${code}`, Number(code));
});

/** Stream child stdout+stderr to an overwritten log file; print only a compact summary on failure. */
export const runLogged = Effect.fn("ios-package.runLogged")(function* (
  label: string,
  executable: string,
  args: string[],
  logPath: string,
  options: ChildProcess.CommandOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  yield* fs.makeDirectory(path.dirname(logPath), { recursive: true });
  const started = yield* Clock.currentTimeMillis;
  yield* Console.log(`▶ ${label}…（日志：${logPath}）`);
  const code = yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(executable, args, {
          ...options,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const drain = Stream.merge(child.stdout, child.stderr).pipe(
        Stream.run(fs.sink(logPath, { flag: "w" })),
      );
      const [, exitCode] = yield* Effect.all([drain, child.exitCode], {
        concurrency: "unbounded",
      });
      return Number(exitCode);
    }),
  );
  const elapsedMs = (yield* Clock.currentTimeMillis) - started;
  if (code === 0) {
    yield* Console.log(`✓ ${label} 完成（${formatDuration(elapsedMs)}）`);
    return { elapsedMs, logPath };
  }
  const content = yield* fs.readFileString(logPath).pipe(Effect.orElseSucceed(() => ""));
  const summary = summarizeBuildFailure(content);
  yield* Console.error(
    `✗ ${label} 失败（退出码 ${code}，耗时 ${formatDuration(elapsedMs)}）\n完整日志：${logPath}\n${summary}`,
  );
  return yield* new PackagingError({
    message: `${label} 失败（退出码 ${code}），完整日志：${logPath}`,
    exitCode: code,
    logPath,
  });
});

const ExpoConfig = Schema.fromJsonString(
  Schema.Struct({
    ios: Schema.Struct({
      supportsTablet: Schema.Boolean,
      bundleIdentifier: Schema.String,
      appleTeamId: Schema.String,
      associatedDomains: Schema.optional(Schema.Array(Schema.String)),
    }),
    extra: Schema.Struct({
      clerk: Schema.optional(
        Schema.Struct({
          publishableKey: Schema.optional(Schema.Unknown),
          jwtTemplate: Schema.optional(Schema.Unknown),
        }),
      ),
      relay: Schema.Struct({ url: Schema.Unknown }),
    }),
  }),
);
const decodeExpo = Schema.decodeEffect(ExpoConfig);

function nonEmptyManifestString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function isAbsentManifestValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim().length === 0;
  // Expo's public config serializer converts `null` inside `extra` into `{}`.
  return typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0;
}

export const validateExpoConfig = Effect.fn("ios-package.validateExpoConfig")(function* (
  json: string,
) {
  const { ios, extra } = yield* decodeExpo(json);
  yield* ensure(
    ios.bundleIdentifier === bundleId && ios.appleTeamId === team,
    "请检查 Expo 正式版的包名和 T3CODE_IOS_TEAM_ID。",
  );
  const relayUrl = nonEmptyManifestString(extra.relay.url);
  yield* ensure(
    ios.supportsTablet &&
      relayUrl !== null &&
      relayUrl.replace(/\/$/u, "") === relay &&
      isAbsentManifestValue(extra.clerk?.publishableKey),
    "Expo 配置未同时满足自建 Relay (relay-google，无 Clerk publishableKey) 和 iPad 要求。",
  );
});

const Profile = Schema.Struct({
  TeamIdentifier: Schema.Array(Schema.String),
  ProvisionedDevices: Schema.optional(Schema.Array(Schema.String)),
  ExpirationDate: Schema.Date,
  Entitlements: Schema.Struct({ "get-task-allow": Schema.optional(Schema.Boolean) }),
});
const Entitlements = Schema.Struct({
  "application-identifier": Schema.String,
  "get-task-allow": Schema.optional(Schema.Boolean),
  "com.apple.developer.associated-domains": Schema.optional(Schema.Array(Schema.String)),
});
const AppInfoPlist = Schema.Struct({
  CFBundleIdentifier: Schema.String,
  CFBundleShortVersionString: Schema.String,
  CFBundleVersion: Schema.String,
});

const decodeProfile = Schema.decodeUnknownEffect(Profile);
const decodeEntitlements = Schema.decodeUnknownEffect(Entitlements);
const decodeAppInfo = Schema.decodeUnknownEffect(AppInfoPlist);
const decodeFamilies = Schema.decodeEffect(Schema.fromJsonString(Schema.Array(Schema.Number)));

type VerifyIpaOptions = (
  | { readonly mode: "ad-hoc"; readonly devices: readonly string[] }
  | { readonly mode: "app-store"; readonly expectedBuildNumber: string }
) & {
  readonly requiredExpoModuleClasses?: ReadonlyArray<RequiredExpoModuleClass>;
};

export interface AutolinkedExpoPod {
  readonly packageName: string;
  readonly packageVersion: string;
  readonly podName: string;
  readonly podspecDir: string;
  readonly debugOnly: boolean;
}

export interface AutolinkedRnPod {
  readonly packageName: string;
  readonly podName: string;
  readonly podspecPath: string;
}

export interface RequiredExpoModuleClass {
  readonly packageName: string;
  readonly className: string;
}

export interface IosAutolinkingSnapshot {
  readonly expoPods: ReadonlyArray<AutolinkedExpoPod>;
  readonly rnPods: ReadonlyArray<AutolinkedRnPod>;
  readonly releaseExpoModuleClasses: ReadonlyArray<RequiredExpoModuleClass>;
  readonly fingerprintPayload: string;
}

const IOS_SYNC_STATE_FILE = ".t4-ios-sync-state.json";
const IOS_EXPO_MODULES_PROVIDER_RELATIVE =
  "Pods/Target Support Files/Pods-T4Code/ExpoModulesProvider.swift";

const IosSyncState = Schema.fromJsonString(
  Schema.Struct({
    prebuildHash: Schema.String,
    podsHash: Schema.String,
  }),
);
const decodeIosSyncState = Schema.decodeEffect(IosSyncState);
const encodeIosSyncState = Schema.encodeEffect(IosSyncState);

function serializeAutolinkingFingerprint(payload: {
  readonly expoPods: ReadonlyArray<{
    readonly packageName: string;
    readonly packageVersion: string;
    readonly podName: string;
    readonly debugOnly: boolean;
  }>;
  readonly rnPods: ReadonlyArray<{
    readonly packageName: string;
    readonly podName: string;
  }>;
  readonly releaseExpoModuleClasses: ReadonlyArray<RequiredExpoModuleClass>;
}): string {
  return JSON.stringify(payload);
}

const ExpoAutolinkingResolveOutput = Schema.fromJsonString(
  Schema.Struct({
    modules: Schema.Array(
      Schema.Struct({
        packageName: Schema.String,
        packageVersion: Schema.optional(Schema.String),
        debugOnly: Schema.optional(Schema.Boolean),
        pods: Schema.optional(
          Schema.Array(
            Schema.Struct({
              podName: Schema.String,
              podspecDir: Schema.String,
            }),
          ),
        ),
        modules: Schema.optional(
          Schema.Array(
            Schema.Union([
              Schema.String,
              Schema.Struct({
                class: Schema.String,
              }),
            ]),
          ),
        ),
      }),
    ),
  }),
);
const decodeExpoAutolinkingResolve = Schema.decodeEffect(ExpoAutolinkingResolveOutput);

const ReactNativeConfigOutput = Schema.fromJsonString(
  Schema.Struct({
    dependencies: Schema.Record(
      Schema.String,
      Schema.Struct({
        platforms: Schema.optional(
          Schema.Struct({
            ios: Schema.optional(
              Schema.NullOr(
                Schema.Struct({
                  podspecPath: Schema.optional(Schema.NullOr(Schema.String)),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  }),
);
const decodeReactNativeConfig = Schema.decodeEffect(ReactNativeConfigOutput);

const sha256 = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value).digest("hex");

function normalizeExpoConfigForIosPrebuild(expoConfigJson: string): unknown {
  const parsed = JSON.parse(expoConfigJson) as Record<string, unknown>;
  const { android: _android, web: _web, plugins, ...rest } = parsed;
  const iosPlugins = Array.isArray(plugins)
    ? plugins.filter((entry) => {
        const name = Array.isArray(entry) ? entry[0] : entry;
        return typeof name !== "string" || !name.startsWith("./plugins/withAndroid");
      })
    : plugins;
  return { ...rest, plugins: iosPlugins };
}

export function computeIosPrebuildFingerprint(
  expoConfigJson: string,
  iosPluginFiles: ReadonlyArray<{ readonly path: string; readonly content: string }>,
): string {
  const sortedPlugins = [...iosPluginFiles]
    .filter(
      (file) => !file.path.includes("withAndroid") && !/\.test\.[cm]?[jt]sx?$/u.test(file.path),
    )
    .sort((a, b) => a.path.localeCompare(b.path));
  return sha256(
    JSON.stringify({
      expoConfig: normalizeExpoConfigForIosPrebuild(expoConfigJson),
      plugins: sortedPlugins.map((file) => ({ path: file.path, hash: sha256(file.content) })),
    }),
  );
}

export function computeIosPodsFingerprint(params: {
  readonly autolinkingFingerprintPayload: string;
  readonly podfileContent: string;
  readonly podfilePropertiesContent: string;
  readonly localModuleManifest: ReadonlyArray<{
    readonly path: string;
    readonly contentHash: string;
  }>;
}): string {
  const sortedLocal = [...params.localModuleManifest].sort((a, b) => a.path.localeCompare(b.path));
  return sha256(
    JSON.stringify({
      autolinking: params.autolinkingFingerprintPayload,
      podfile: sha256(params.podfileContent),
      podfileProperties: sha256(params.podfilePropertiesContent),
      localModules: sortedLocal,
    }),
  );
}

export function parsePodfileLockPodNames(podfileLockContent: string): ReadonlySet<string> {
  const names = new Set<string>();
  for (const line of podfileLockContent.split(/\r?\n/u)) {
    const podMatch = /^  - "?([^\s/(":]+)/u.exec(line);
    if (podMatch?.[1]) {
      names.add(podMatch[1]);
      continue;
    }
    const checksumMatch = /^  ([^\s:]+): [0-9a-f]{40}$/iu.exec(line);
    if (checksumMatch?.[1]) {
      names.add(checksumMatch[1]);
    }
  }
  return names;
}

export function findMissingIosAutolinkedPods(params: {
  readonly autolinking: Pick<
    IosAutolinkingSnapshot,
    "expoPods" | "rnPods" | "releaseExpoModuleClasses"
  >;
  readonly podfileLockContent: string | null;
  readonly expoModulesProviderContent: string | null;
}): {
  readonly missingPods: ReadonlyArray<{ readonly packageName: string; readonly podName: string }>;
  readonly missingProviderClasses: ReadonlyArray<RequiredExpoModuleClass>;
} {
  const lockedPods =
    params.podfileLockContent !== null
      ? parsePodfileLockPodNames(params.podfileLockContent)
      : new Set<string>();
  const missingPods: Array<{ readonly packageName: string; readonly podName: string }> = [];
  const seenPods = new Set<string>();

  for (const pod of params.autolinking.expoPods) {
    if (pod.debugOnly || seenPods.has(pod.podName)) continue;
    seenPods.add(pod.podName);
    if (!lockedPods.has(pod.podName)) {
      missingPods.push({ packageName: pod.packageName, podName: pod.podName });
    }
  }
  for (const pod of params.autolinking.rnPods) {
    if (seenPods.has(pod.podName)) continue;
    seenPods.add(pod.podName);
    if (!lockedPods.has(pod.podName)) {
      missingPods.push({ packageName: pod.packageName, podName: pod.podName });
    }
  }

  const provider = params.expoModulesProviderContent ?? "";
  const missingProviderClasses = params.autolinking.releaseExpoModuleClasses.filter(
    (item) => !provider.includes(item.className),
  );

  return { missingPods, missingProviderClasses };
}

export function findMissingBinaryExpoModules(
  required: ReadonlyArray<RequiredExpoModuleClass>,
  binaryStrings: ReadonlySet<string>,
): ReadonlyArray<RequiredExpoModuleClass> {
  return required.filter((item) => !binaryStrings.has(item.className));
}

export type IosNativeSyncDecision =
  | { readonly action: "prebuild"; readonly clean: boolean; readonly reason: string }
  | { readonly action: "pod-install"; readonly reason: string }
  | { readonly action: "none"; readonly reason: string };

export function decideIosNativeSyncAction(state: {
  readonly workspaceExists: boolean;
  readonly generatedDirsExist: boolean;
  readonly savedPrebuildHash: string | null;
  readonly currentPrebuildHash: string;
  readonly savedPodsHash: string | null;
  readonly currentPodsHash: string;
  readonly missingPodsCount: number;
  readonly missingProviderClassesCount: number;
}): IosNativeSyncDecision {
  if (!state.workspaceExists) {
    return { action: "prebuild", clean: false, reason: "缺少 ios/T4Code.xcworkspace" };
  }
  if (state.savedPrebuildHash !== null && state.savedPrebuildHash !== state.currentPrebuildHash) {
    return { action: "prebuild", clean: true, reason: "iOS Expo 配置或原生插件已变更" };
  }
  if (!state.generatedDirsExist) {
    return {
      action: "pod-install",
      reason: "缺少 ios/build/generated 或 ios/build/rncore-facades",
    };
  }
  if (state.missingPodsCount > 0 || state.missingProviderClassesCount > 0) {
    return {
      action: "pod-install",
      reason: `检测到未同步的原生依赖（缺失 Pod ${state.missingPodsCount} 个、ExpoModulesProvider 类 ${state.missingProviderClassesCount} 个）`,
    };
  }
  if (state.savedPodsHash !== state.currentPodsHash) {
    return { action: "pod-install", reason: "原生依赖或本地模块清单已变更" };
  }
  return { action: "none", reason: "iOS 原生工程与 Pods 已同步" };
}

const resolveIosAutolinking = Effect.fn("ios-package.resolveAutolinking")(function* (
  mobileDir: string,
  options: ChildProcess.CommandOptions,
) {
  const path = yield* Path.Path;
  const autolinkingBin = yield* Effect.try({
    try: () => {
      const mobileRequire = NodeModule.createRequire(path.join(mobileDir, "package.json"));
      const expoPkgPath = mobileRequire.resolve("expo/package.json");
      const autolinkingPkgPath = mobileRequire.resolve("expo-modules-autolinking/package.json", {
        paths: [path.dirname(expoPkgPath)],
      });
      return path.join(path.dirname(autolinkingPkgPath), "bin/expo-modules-autolinking.js");
    },
    catch: (error) =>
      new PackagingError({
        message: `无法定位 expo-modules-autolinking：${String(error)}`,
      }),
  });

  const expoRaw = (yield* capture(
    process.execPath,
    [autolinkingBin, "resolve", "--platform", "ios", "--json"],
    {
      ...options,
      cwd: mobileDir,
    },
  )).out;
  const rnRaw = (yield* capture(
    process.execPath,
    [autolinkingBin, "react-native-config", "--platform", "ios", "--json"],
    { ...options, cwd: mobileDir },
  )).out;

  const expoResolved = yield* decodeExpoAutolinkingResolve(expoRaw);
  const rnResolved = yield* decodeReactNativeConfig(rnRaw);

  const expoPods: AutolinkedExpoPod[] = [];
  const releaseExpoModuleClasses: RequiredExpoModuleClass[] = [];
  for (const mod of expoResolved.modules) {
    const debugOnly = mod.debugOnly ?? false;
    for (const pod of mod.pods ?? []) {
      expoPods.push({
        packageName: mod.packageName,
        packageVersion: mod.packageVersion ?? "",
        podName: pod.podName,
        podspecDir: pod.podspecDir,
        debugOnly,
      });
    }
    if (!debugOnly) {
      for (const entry of mod.modules ?? []) {
        const className = typeof entry === "string" ? entry : entry.class;
        if (className) {
          releaseExpoModuleClasses.push({ packageName: mod.packageName, className });
        }
      }
    }
  }

  const rnPods: AutolinkedRnPod[] = [];
  for (const [packageName, dep] of Object.entries(rnResolved.dependencies)) {
    const podspecPath = dep.platforms?.ios?.podspecPath;
    if (!podspecPath) continue;
    rnPods.push({
      packageName,
      podName: path.basename(podspecPath, ".podspec"),
      podspecPath,
    });
  }

  expoPods.sort((a, b) => a.podName.localeCompare(b.podName));
  rnPods.sort((a, b) => a.podName.localeCompare(b.podName));
  releaseExpoModuleClasses.sort((a, b) => a.className.localeCompare(b.className));

  const fingerprintPayload = serializeAutolinkingFingerprint({
    expoPods: expoPods.map((pod) => ({
      packageName: pod.packageName,
      packageVersion: pod.packageVersion,
      podName: pod.podName,
      debugOnly: pod.debugOnly,
    })),
    rnPods: rnPods.map((pod) => ({
      packageName: pod.packageName,
      podName: pod.podName,
    })),
    releaseExpoModuleClasses,
  });

  return {
    expoPods,
    rnPods,
    releaseExpoModuleClasses,
    fingerprintPayload,
  } satisfies IosAutolinkingSnapshot;
});

const collectRelativeFiles = Effect.fn("ios-package.collectFiles")(function* (
  rootDir: string,
  skipDirNames: ReadonlySet<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const results: string[] = [];
  if (!(yield* fs.exists(rootDir))) return results;

  const queue: Array<{ readonly dir: string; readonly relPrefix: string }> = [
    { dir: rootDir, relPrefix: "" },
  ];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const entries = yield* fs.readDirectory(current.dir);
    for (const entry of entries) {
      if (skipDirNames.has(entry)) continue;
      const full = path.join(current.dir, entry);
      const rel = current.relPrefix ? `${current.relPrefix}/${entry}` : entry;
      const info = yield* fs.stat(full);
      if (info.type === "Directory") {
        queue.push({ dir: full, relPrefix: rel });
      } else if (info.type === "File") {
        results.push(rel);
      }
    }
  }

  results.sort((a, b) => a.localeCompare(b));
  return results;
});

const readLocalIosModuleManifest = Effect.fn("ios-package.readLocalModules")(function* (
  mobileDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const modulesDir = path.join(mobileDir, "modules");
  const files = yield* collectRelativeFiles(
    modulesDir,
    new Set(["android", "tests", "build", "node_modules", ".git"]),
  );
  const relevant = files.filter((rel) =>
    /(?:\.podspec|expo-module\.config\.json|\.(?:swift|m|mm|h|c|cpp|hpp|metal|modulemap))$/u.test(
      rel,
    ),
  );
  const manifest: Array<{ readonly path: string; readonly contentHash: string }> = [];
  for (const rel of relevant) {
    // Only hash metadata contents; for source files, track path list so adding/removing a Swift file triggers pod install while normal edits stay incremental.
    const hashContents = rel.endsWith(".podspec") || rel.endsWith("expo-module.config.json");
    const contentHash = hashContents
      ? sha256(yield* fs.readFileString(path.join(modulesDir, rel)))
      : "path-only";
    manifest.push({ path: rel, contentHash });
  }
  return manifest;
});

const readIosPluginFiles = Effect.fn("ios-package.readIosPlugins")(function* (mobileDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pluginsDir = path.join(mobileDir, "plugins");
  const files = yield* collectRelativeFiles(pluginsDir, new Set(["node_modules", ".git"]));
  const result: Array<{ readonly path: string; readonly content: string }> = [];
  for (const rel of files) {
    if (rel.includes("withAndroid") || /\.test\.[cm]?[jt]sx?$/u.test(rel)) continue;
    result.push({
      path: rel,
      content: yield* fs.readFileString(path.join(pluginsDir, rel)),
    });
  }
  return result;
});

export const verifyIpa = Effect.fn("ios-package.verifyIpa")(function* (
  ipa: string,
  options: VerifyIpaOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const unpack = yield* fs.makeTempDirectoryScoped({ prefix: "t4-ios-verify-" });
  yield* capture("ditto", ["-x", "-k", ipa, unpack]);
  const app = path.join(unpack, "Payload", "T4Code.app");
  yield* capture("codesign", ["--verify", "--strict", "--deep", app]);
  yield* validateExpoConfig(
    yield* fs.readFileString(path.join(app, "EXConstants.bundle/app.config")),
  );
  const plugins = path.join(app, "PlugIns");
  const extensions = (yield* fs.readDirectory(plugins)).filter((n) => n.endsWith(".appex"));
  const expected = new Set([bundleId, bundleId + ".sharing", bundleId + ".widgets"]);
  const seenBuildNumbers = new Set<string>();
  for (const target of [app, ...extensions.map((n) => path.join(plugins, n))]) {
    const info = path.join(target, "Info.plist");
    const id = (yield* capture("plutil", ["-extract", "CFBundleIdentifier", "raw", info])).out;
    const targetBuild = (yield* capture("plutil", ["-extract", "CFBundleVersion", "raw", info]))
      .out;
    seenBuildNumbers.add(targetBuild);
    const cert = (yield* capture("codesign", ["-dv", "--verbose=4", target])).err;
    const ent = yield* decodeEntitlements(
      Plist.parse((yield* capture("codesign", ["-d", "--entitlements", ":-", target])).out),
    );
    const profile = yield* decodeProfile(
      Plist.parse(
        (yield* capture("security", [
          "cms",
          "-D",
          "-i",
          path.join(target, "embedded.mobileprovision"),
        ])).out,
      ),
    );
    const devicesOk =
      options.mode === "app-store"
        ? profile.ProvisionedDevices === undefined
        : options.devices.every((device) => profile.ProvisionedDevices?.includes(device) ?? false);
    yield* ensure(
      expected.delete(id) &&
        (target !== app || id === bundleId) &&
        cert.includes("Authority=Apple Distribution:") &&
        profile.TeamIdentifier.includes(team) &&
        ent["application-identifier"] === team + "." + id &&
        !ent["get-task-allow"] &&
        !profile.Entitlements["get-task-allow"] &&
        profile.ExpirationDate.getTime() > (yield* Clock.currentTimeMillis) &&
        devicesOk,
      `${id} 的签名、有效期或描述文件类型有误`,
    );
    if (target === app) {
      const families = yield* decodeFamilies(
        (yield* capture("plutil", ["-extract", "UIDeviceFamily", "json", "-o", "-", info])).out,
      );
      yield* ensure(
        families.includes(1) && families.includes(2),
        "主 App 的设备类型有误（需同时支持 iPhone 与 iPad）",
      );
    }
  }
  yield* ensure(expected.size === 0, "IPA 缺少预期的扩展");
  if (options.mode === "app-store") {
    const forbiddenDylibs = (yield* capture("find", [
      app,
      "-type",
      "f",
      "(",
      "-name",
      "*.debug.dylib",
      "-o",
      "-name",
      "__preview.dylib",
      ")",
    ])).out;
    yield* ensure(
      forbiddenDylibs.length === 0,
      `App Store IPA 包含不允许的预览/调试动态库：\n${forbiddenDylibs}`,
    );
    yield* ensure(
      seenBuildNumbers.size === 1 && seenBuildNumbers.has(options.expectedBuildNumber),
      `主 App 与扩展的 CFBundleVersion 不一致（期望 ${options.expectedBuildNumber}，实际 ${[...seenBuildNumbers].join(", ")}）`,
    );
  }
  if (options.requiredExpoModuleClasses && options.requiredExpoModuleClasses.length > 0) {
    const binaries = [path.join(app, "T4Code")];
    const frameworksDir = path.join(app, "Frameworks");
    if (yield* fs.exists(frameworksDir)) {
      for (const entry of yield* fs.readDirectory(frameworksDir)) {
        if (!entry.endsWith(".framework")) continue;
        const frameworkBin = path.join(frameworksDir, entry, entry.slice(0, -".framework".length));
        if (yield* fs.exists(frameworkBin)) binaries.push(frameworkBin);
      }
    }
    const binaryStrings = new Set<string>();
    for (const bin of binaries) {
      const dumped = (yield* capture("strings", [bin])).out;
      for (const line of dumped.split("\n")) {
        binaryStrings.add(line);
      }
    }
    const missingInBinary = findMissingBinaryExpoModules(
      options.requiredExpoModuleClasses,
      binaryStrings,
    );
    yield* ensure(
      missingInBinary.length === 0,
      `IPA 二进制缺少必需的 Expo 原生模块（可能导致启动闪退，请重新执行 pod install 后打包）：${missingInBinary.map((item) => `${item.packageName} (${item.className})`).join(", ")}`,
    );
  }
  return app;
});

/** Assemble a standard .xcarchive from incremental `xcodebuild build` output via APFS CoW clones. */
const assembleArchiveFromBuild = Effect.fn("ios-package.assembleArchive")(function* (
  productsDir: string,
  archivePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const appSrc = path.join(productsDir, "T4Code.app");
  yield* ensure(yield* fs.exists(appSrc), `增量构建产物缺失：${appSrc}`);
  yield* fs.remove(archivePath, { recursive: true, force: true });
  yield* fs.makeDirectory(path.join(archivePath, "Products/Applications"), { recursive: true });
  yield* fs.makeDirectory(path.join(archivePath, "dSYMs"), { recursive: true });
  yield* capture("cp", ["-Rc", appSrc, path.join(archivePath, "Products/Applications/T4Code.app")]);
  const entries = yield* fs.readDirectory(productsDir);
  for (const entry of entries) {
    if (entry.endsWith(".dSYM")) {
      yield* capture("cp", [
        "-Rc",
        path.join(productsDir, entry),
        path.join(archivePath, "dSYMs", entry),
      ]);
    }
  }
  const infoXml = (yield* capture("plutil", [
    "-convert",
    "xml1",
    "-o",
    "-",
    path.join(appSrc, "Info.plist"),
  ])).out;
  const info = yield* decodeAppInfo(Plist.parse(infoXml));
  const certErr = (yield* capture("codesign", ["-dv", "--verbose=4", appSrc])).err;
  const authority = /^Authority=(.+)$/m.exec(certErr)?.[1]?.trim() ?? "";
  yield* fs.writeFileString(
    path.join(archivePath, "Info.plist"),
    Plist.build({
      ApplicationProperties: {
        ApplicationPath: "Applications/T4Code.app",
        Architectures: ["arm64"],
        CFBundleIdentifier: info.CFBundleIdentifier,
        CFBundleShortVersionString: info.CFBundleShortVersionString,
        CFBundleVersion: info.CFBundleVersion,
        SigningIdentity: authority,
        Team: team,
      },
      ArchiveVersion: 2,
      CreationDate: DateTime.toDateUtc(yield* DateTime.now),
      Name: "T4Code",
      SchemeName: "T4Code",
    }),
  );
});

export const mainCheckout = Effect.fn("ios-package.mainCheckout")(function* (repo: string) {
  const listing = (yield* capture("git", ["-C", repo, "worktree", "list", "--porcelain", "-z"]))
    .out;
  for (const record of listing.split("\0\0")) {
    const fields = record.split("\0");
    if (fields.includes("branch refs/heads/main") && fields[0]?.startsWith("worktree ")) {
      return fields[0].slice("worktree ".length);
    }
  }
  return yield* new PackagingError({
    message: "此仓库没有已检出的 main，请先准备 main checkout。",
  });
});

const mainRevision = Effect.fn("ios-package.mainRevision")(function* (root: string) {
  const ref = (yield* capture("git", ["-C", root, "symbolic-ref", "--short", "HEAD"])).out;
  yield* ensure(ref === "main", "打包目录已切换分支，请重新运行。");
  return (yield* capture("git", ["-C", root, "rev-parse", "--short=10", "HEAD"])).out;
});

const developerDir = Effect.fn("ios-package.developerDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const configured = yield* Config.String("DEVELOPER_DIR").pipe(Config.withDefault(""));
  const selected = (yield* capture("xcode-select", ["-p"])).out;
  const apps = (yield* fs.readDirectory("/Applications"))
    .filter((n) => /^Xcode.*\.app$/u.test(n))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  for (const dir of [
    configured,
    selected,
    ...apps.map((a) => `/Applications/${a}/Contents/Developer`),
  ]) {
    if (dir && (yield* fs.exists(dir + "/usr/bin/devicectl"))) return dir;
  }
  return yield* new PackagingError({ message: "找不到完整的 Xcode，请设置 DEVELOPER_DIR。" });
});

const resolveIosOtaBin = Effect.fn("ios-package.iosOtaBin")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const candidates = [
    path.join(home, ".local/bin/ios-ota"),
    path.join(home, ".agents/skills/ethan-ios-ota/scripts/cli.mjs"),
    path.join(home, ".gemini/config/skills/magpie-skills/.skills/ethan-ios-ota/scripts/cli.mjs"),
  ];
  for (const bin of candidates) {
    if (yield* fs.exists(bin)) return bin;
  }
  return yield* new PackagingError({
    message:
      "找不到 ios-ota 命令，请先安装 ethan-ios-ota 技能并运行 `node <skill-dir>/scripts/cli.mjs setup`。",
  });
});

const readCurrentIosBuildNumber = Effect.fn("ios-package.readBuildNumber")(function* (
  iosDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const plist = path.join(iosDir, "T4Code/Info.plist");
  if (!(yield* fs.exists(plist))) return undefined;
  const raw = (yield* capture("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleVersion",
    plist,
  ])).out.trim();
  return BUILD_NUMBER_PATTERN.test(raw) ? raw : undefined;
});

const writeIosBuildNumber = Effect.fn("ios-package.writeBuildNumber")(function* (
  iosDir: string,
  targetBuild: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const plists = [
    path.join(iosDir, "T4Code/Info.plist"),
    path.join(iosDir, "ExpoWidgetsTarget/Info.plist"),
    path.join(iosDir, "expo-sharing-extension/Info.plist"),
  ];
  for (const plistPath of plists) {
    yield* capture("/usr/libexec/PlistBuddy", [
      "-c",
      `Set :CFBundleVersion ${targetBuild}`,
      plistPath,
    ]);
  }
  const pbxprojPath = path.join(iosDir, "T4Code.xcodeproj/project.pbxproj");
  const pbxproj = yield* fs.readFileString(pbxprojPath);
  const updated = pbxproj.replace(
    /CURRENT_PROJECT_VERSION = \d+;/gu,
    `CURRENT_PROJECT_VERSION = ${targetBuild};`,
  );
  if (updated !== pbxproj) {
    yield* fs.writeFileString(pbxprojPath, updated);
  }
});

const bumpIosBuildNumber = Effect.fn("ios-package.bumpBuildNumber")(function* (
  iosDir: string,
  requested: Option.Option<string>,
  preservedFloor?: string,
) {
  const current = (yield* readCurrentIosBuildNumber(iosDir)) ?? "0";
  const floorCandidate =
    preservedFloor && BUILD_NUMBER_PATTERN.test(preservedFloor)
      ? BigInt(preservedFloor) > BigInt(current)
        ? preservedFloor
        : current
      : current;
  const targetBuild = Option.match(requested, {
    onNone: () => nextBuildNumber(floorCandidate),
    onSome: (value) => value.trim(),
  });
  yield* ensure(
    BUILD_NUMBER_PATTERN.test(targetBuild),
    `无效的 --build-number '${targetBuild}'，必须为纯数字（例如 2026120115）。`,
  );
  yield* writeIosBuildNumber(iosDir, targetBuild);
  return targetBuild;
});

const resolveTestFlightCredentials = Effect.fn("ios-package.testflightCredentials")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const readEnv = (name: string) => Config.String(name).pipe(Config.withDefault(""));
  const appleKeyId = yield* readEnv("APPLE_API_KEY_ID");
  const notaryKeyId = yield* readEnv("NOTARY_KEY_ID");
  const appleIssuer = yield* readEnv("APPLE_API_ISSUER");
  const notaryIssuer = yield* readEnv("NOTARY_ISSUER_ID");
  const appleKey = yield* readEnv("APPLE_API_KEY");
  const keyId = (appleKeyId || notaryKeyId).trim();
  const issuerId = (appleIssuer || notaryIssuer).trim();
  const keyPath = appleKey.trim();
  const missing: string[] = [];
  if (!keyId) missing.push("APPLE_API_KEY_ID (或 NOTARY_KEY_ID)");
  if (!issuerId) missing.push("APPLE_API_ISSUER (或 NOTARY_ISSUER_ID)");
  if (!keyPath) missing.push("APPLE_API_KEY (.p8 私钥路径)");
  yield* ensure(missing.length === 0, `缺少 TestFlight 上传环境变量：${missing.join("、")}。`);
  yield* ensure(yield* fs.exists(keyPath), `找不到 TestFlight API 私钥文件：${keyPath}`);
  return { keyId, issuerId, keyPath };
});

const command = Command.make(
  "t4-ios-package",
  {
    install: Flag.Literals("install", ["iphone", "ipad"]).pipe(Flag.optional),
    ota: Flag.Boolean("ota").pipe(
      Flag.withDescription("打包校验后通过 ios-ota 发布到私有无线分发页"),
      Flag.withDefault(false),
    ),
    testflight: Flag.Boolean("testflight").pipe(
      Flag.withDescription(
        "增量构建并导出 App Store IPA 后上传至 TestFlight（完成后清理临时产物）",
      ),
      Flag.withDefault(false),
    ),
    buildNumber: Flag.String("build-number").pipe(
      Flag.withDescription(
        "可选指定 CFBundleVersion（默认在 --testflight 下自动按 YYYYMMDDNN 递增）",
      ),
      Flag.optional,
    ),
  },
  Effect.fn("ios-package.package")(function* ({ install, ota, testflight, buildNumber }) {
    const totalStart = yield* Clock.currentTimeMillis;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* Config.String("HOME");
    yield* ensure(
      !(testflight && (ota || Option.isSome(install))),
      "--testflight 与 --ota / --install 互斥（App Store IPA 不能直接用于 Ad Hoc 安装或 OTA）。",
    );
    const tfCreds = testflight ? yield* resolveTestFlightCredentials() : undefined;
    const root = yield* mainCheckout(yield* path.fromFileUrl(new URL("..", import.meta.url)));
    const mobile = path.join(root, "apps/mobile");
    const local = loadRepoEnv({ repoRoot: mobile });
    const iphone = local.T4_IOS_IPHONE_UDID ?? "";
    const ipad = local.T4_IOS_IPAD_UDID ?? "";
    if (!testflight && (!iphone || !ipad || iphone === ipad)) {
      return yield* new PackagingError({
        message:
          "请在 main 的 apps/mobile/.env.local 配置 T4_IOS_IPHONE_UDID 和 T4_IOS_IPAD_UDID。",
      });
    }
    const cache = path.join(home, "Library/Developer/Xcode/DerivedData/T4Code-ios-packaging");
    const tmpDir = path.join(cache, "tmp");
    yield* fs.makeDirectory(tmpDir, { recursive: true });
    // Keep Spotlight from indexing DerivedData/temp build files.
    const noIndex = path.join(cache, ".metadata_never_index");
    if (!(yield* fs.exists(noIndex))) yield* fs.writeFileString(noIndex, "");
    yield* acquireDevRunnerLock(cache, "t4-ios-package");

    const buildProfile = yield* Effect.sync(() => detectT4BuildProfile());
    const options: ChildProcess.CommandOptions = {
      cwd: mobile,
      extendEnv: true,
      env: {
        NODE_ENV: "production",
        APP_VARIANT: "production",
        T3CODE_MOBILE_UPDATES_ENABLED: "0",
        T3CODE_IOS_TEAM_ID: team,
        T3CODE_RELAY_URL: relay,
        T4_AUTH_DISABLE_CLERK: "1",
        T3CODE_CLERK_PUBLISHABLE_KEY: "",
        EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: "",
        T3CODE_CLERK_JWT_TEMPLATE: "",
        EXPO_PUBLIC_CLERK_JWT_TEMPLATE: "",
        DEVELOPER_DIR: yield* developerDir(),
        TMPDIR: tmpDir,
        ...buildProfileEnv(buildProfile),
      },
    };
    const revision = yield* mainRevision(root);
    const config = (yield* capture(
      "./node_modules/.bin/expo",
      ["config", "--type", "public", "--json"],
      options,
    )).out;
    yield* validateExpoConfig(config);
    yield* Console.log(
      `打包来源：${root} · main ${revision} · 模式：${testflight ? "TestFlight (App Store)" : "Ad Hoc"}\nRelay：${relay} · Auth：Google OAuth (relay-google)\n构建缓存：${cache}\n${formatBuildProfileSummary(buildProfile)}`,
    );

    const prebuildLog = path.join(cache, "expo-prebuild.log");
    const podLog = path.join(cache, "pod-install.log");
    const buildLog = path.join(cache, "xcodebuild-build.log");
    const exportLog = path.join(cache, "xcodebuild-export.log");
    const uploadLog = path.join(cache, "altool-upload.log");

    const iosDir = path.join(mobile, "ios");
    const autolinking = yield* resolveIosAutolinking(mobile, options);
    const iosPluginFiles = yield* readIosPluginFiles(mobile);
    const localModuleManifest = yield* readLocalIosModuleManifest(mobile);
    const currentPrebuildHash = computeIosPrebuildFingerprint(config, iosPluginFiles);

    const readOptionalString = (filePath: string) =>
      fs
        .exists(filePath)
        .pipe(
          Effect.andThen((exists) => (exists ? fs.readFileString(filePath) : Effect.succeed(null))),
        );

    const workspaceExists = yield* fs.exists(path.join(iosDir, "T4Code.xcworkspace"));
    const generatedDirsExist =
      (yield* fs.exists(path.join(iosDir, "build/generated"))) &&
      (yield* fs.exists(path.join(iosDir, "build/rncore-facades")));
    const syncStatePath = path.join(iosDir, IOS_SYNC_STATE_FILE);
    const savedSyncStateRaw = yield* readOptionalString(syncStatePath);
    const savedSyncState =
      savedSyncStateRaw !== null
        ? yield* decodeIosSyncState(savedSyncStateRaw).pipe(Effect.orElseSucceed(() => null))
        : null;

    const initialPodfileContent = (yield* readOptionalString(path.join(iosDir, "Podfile"))) ?? "";
    const initialPodfilePropsContent =
      (yield* readOptionalString(path.join(iosDir, "Podfile.properties.json"))) ?? "";
    const initialPodsHash = computeIosPodsFingerprint({
      autolinkingFingerprintPayload: autolinking.fingerprintPayload,
      podfileContent: initialPodfileContent,
      podfilePropertiesContent: initialPodfilePropsContent,
      localModuleManifest,
    });
    const initialAudit = findMissingIosAutolinkedPods({
      autolinking,
      podfileLockContent: yield* readOptionalString(path.join(iosDir, "Podfile.lock")),
      expoModulesProviderContent: yield* readOptionalString(
        path.join(iosDir, IOS_EXPO_MODULES_PROVIDER_RELATIVE),
      ),
    });

    const syncDecision = decideIosNativeSyncAction({
      workspaceExists,
      generatedDirsExist,
      savedPrebuildHash: savedSyncState?.prebuildHash ?? null,
      currentPrebuildHash,
      savedPodsHash: savedSyncState?.podsHash ?? null,
      currentPodsHash: initialPodsHash,
      missingPodsCount: initialAudit.missingPods.length,
      missingProviderClassesCount: initialAudit.missingProviderClasses.length,
    });

    let preservedBuildNumber: string | undefined;
    if (syncDecision.action === "prebuild") {
      if (syncDecision.clean) {
        preservedBuildNumber = yield* readCurrentIosBuildNumber(iosDir);
      }
      yield* Console.log(
        `↻ 触发 iOS 原生工程同步（prebuild${syncDecision.clean ? " --clean" : ""}）：${syncDecision.reason}`,
      );
      const prebuildArgs = syncDecision.clean
        ? ["prebuild", "--clean", "--platform", "ios"]
        : ["prebuild", "--platform", "ios"];
      const prebuildCmd = wrapCommandWithBuildProfile(
        "./node_modules/.bin/expo",
        prebuildArgs,
        buildProfile,
      );
      yield* runLogged(
        syncDecision.clean ? "expo prebuild --clean (ios)" : "expo prebuild (ios)",
        prebuildCmd.executable,
        prebuildCmd.args,
        prebuildLog,
        options,
      );
    } else if (syncDecision.action === "pod-install") {
      yield* Console.log(`↻ 触发 CocoaPods 同步（pod install）：${syncDecision.reason}`);
      const podCmd = wrapCommandWithBuildProfile("pod", ["install"], buildProfile);
      yield* runLogged("pod install", podCmd.executable, podCmd.args, podLog, {
        ...options,
        cwd: iosDir,
        env: { ...options.env, LANG: "en_US.UTF-8" },
      });
    }

    const postSyncAudit = findMissingIosAutolinkedPods({
      autolinking,
      podfileLockContent: yield* readOptionalString(path.join(iosDir, "Podfile.lock")),
      expoModulesProviderContent: yield* readOptionalString(
        path.join(iosDir, IOS_EXPO_MODULES_PROVIDER_RELATIVE),
      ),
    });
    yield* ensure(
      postSyncAudit.missingPods.length === 0 && postSyncAudit.missingProviderClasses.length === 0,
      `iOS Pods 同步后仍缺少原生依赖：Pods=[${postSyncAudit.missingPods.map((p) => `${p.packageName}:${p.podName}`).join(", ")}]，ExpoModulesProvider=[${postSyncAudit.missingProviderClasses.map((m) => `${m.packageName}:${m.className}`).join(", ")}]`,
    );

    const syncedPodsHash = computeIosPodsFingerprint({
      autolinkingFingerprintPayload: autolinking.fingerprintPayload,
      podfileContent: (yield* readOptionalString(path.join(iosDir, "Podfile"))) ?? "",
      podfilePropertiesContent:
        (yield* readOptionalString(path.join(iosDir, "Podfile.properties.json"))) ?? "",
      localModuleManifest,
    });
    if (
      syncDecision.action !== "none" ||
      savedSyncState?.prebuildHash !== currentPrebuildHash ||
      savedSyncState?.podsHash !== syncedPodsHash
    ) {
      const encodedSyncState = yield* encodeIosSyncState({
        prebuildHash: currentPrebuildHash,
        podsHash: syncedPodsHash,
      });
      yield* fs.writeFileString(syncStatePath, `${encodedSyncState}\n`);
    }

    const activeBuildNumber =
      testflight || Option.isSome(buildNumber)
        ? yield* bumpIosBuildNumber(iosDir, buildNumber, preservedBuildNumber)
        : preservedBuildNumber
          ? yield* writeIosBuildNumber(iosDir, preservedBuildNumber).pipe(
              Effect.as(preservedBuildNumber),
            )
          : undefined;
    if (activeBuildNumber) {
      yield* Console.log(
        `已同步 3 个 Target 的 CFBundleVersion / CURRENT_PROJECT_VERSION = ${activeBuildNumber}`,
      );
    }

    const derivedData = path.join(cache, "DerivedData");
    const productsDir = path.join(derivedData, "Build/Products/Release-iphoneos");
    const archive = path.join(cache, "T4Code.xcarchive");
    const tmp = yield* fs.makeTempDirectoryScoped({ directory: cache, prefix: "export-" });
    const archiveOptions = path.join(tmp, "export.plist");
    yield* fs.writeFileString(
      archiveOptions,
      buildExportOptionsPlist(testflight ? "app-store" : "ad-hoc"),
    );

    // `xcodebuild archive` wipes ArchiveIntermediates on every run, invalidating all 100+ Pods.
    // `xcodebuild build` preserves Products/Release-iphoneos for true incremental builds, then
    // we clone T4Code.app + dSYMs into a standard .xcarchive for official `-exportArchive` re-signing.
    // Remove stale debug/preview dylibs left by earlier builds before compiling with ENABLE_DEBUG_DYLIB=NO.
    if (yield* fs.exists(productsDir)) {
      const staleDylibs = (yield* capture("find", [
        productsDir,
        "-maxdepth",
        "4",
        "-type",
        "f",
        "(",
        "-name",
        "*.debug.dylib",
        "-o",
        "-name",
        "__preview.dylib",
        ")",
      ])).out;
      for (const file of staleDylibs.split("\n").filter((line) => line.length > 0)) {
        yield* fs.remove(file, { force: true }).pipe(Effect.ignore);
      }
    }
    const buildArgs = [
      "-quiet",
      "-showBuildTimingSummary",
      "-jobs",
      String(buildProfile.xcodeJobs),
      "-workspace",
      "ios/T4Code.xcworkspace",
      "-scheme",
      "T4Code",
      "-configuration",
      "Release",
      "-destination",
      "generic/platform=iOS",
      "-derivedDataPath",
      derivedData,
      "DEVELOPMENT_TEAM=" + team,
      "DEPLOYMENT_POSTPROCESSING=YES",
      "STRIP_INSTALLED_PRODUCT=YES",
      "ENABLE_DEBUG_DYLIB=NO",
      "ENABLE_PREVIEWS=NO",
      "build",
    ];
    const buildCmd = wrapCommandWithBuildProfile("xcodebuild", buildArgs, buildProfile);
    // Retry once if a transient ExpoModulesMacros 5s scan timeout interrupts the final phase.
    const buildStart = yield* Clock.currentTimeMillis;
    yield* runLogged(
      "xcodebuild build (Release)",
      buildCmd.executable,
      buildCmd.args,
      buildLog,
      options,
    ).pipe(
      Effect.catchTags({
        PackagingError: () =>
          Console.log("检测到构建中途失败，复用已有缓存自动重试一次…").pipe(
            Effect.andThen(
              runLogged(
                "xcodebuild build (Release · 重试)",
                buildCmd.executable,
                buildCmd.args,
                buildLog,
                options,
              ),
            ),
          ),
      }),
    );
    const buildElapsedMs = (yield* Clock.currentTimeMillis) - buildStart;

    const exported = path.join(tmp, "export");
    const exportStart = yield* Clock.currentTimeMillis;
    yield* Effect.gen(function* () {
      yield* assembleArchiveFromBuild(productsDir, archive);
      const exportCmd = wrapCommandWithBuildProfile(
        "xcodebuild",
        [
          "-quiet",
          "-exportArchive",
          "-archivePath",
          archive,
          "-exportOptionsPlist",
          archiveOptions,
          "-exportPath",
          exported,
          "-allowProvisioningUpdates",
        ],
        buildProfile,
      );
      yield* runLogged(
        testflight ? "xcodebuild -exportArchive (App Store)" : "xcodebuild -exportArchive (Ad Hoc)",
        exportCmd.executable,
        exportCmd.args,
        exportLog,
        options,
      );
    }).pipe(
      Effect.ensuring(fs.remove(archive, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
    const exportElapsedMs = (yield* Clock.currentTimeMillis) - exportStart;

    yield* ensure((yield* mainRevision(root)) === revision, "打包期间 main 有更新，请重新运行。");
    const ipa = path.join(exported, "T4Code.ipa");
    const verifyStart = yield* Clock.currentTimeMillis;
    const app = yield* verifyIpa(
      ipa,
      testflight
        ? {
            mode: "app-store",
            expectedBuildNumber: activeBuildNumber!,
            requiredExpoModuleClasses: autolinking.releaseExpoModuleClasses,
          }
        : {
            mode: "ad-hoc",
            devices: [iphone, ipad],
            requiredExpoModuleClasses: autolinking.releaseExpoModuleClasses,
          },
    );
    const verifyElapsedMs = (yield* Clock.currentTimeMillis) - verifyStart;

    if (testflight && tfCreds) {
      const stat = yield* fs.stat(ipa);
      const sizeMb = (Number(stat.size) / (1024 * 1024)).toFixed(1);
      const privateKeysDir = path.join(tmp, "private_keys");
      yield* fs.makeDirectory(privateKeysDir, { recursive: true });
      yield* fs.copyFile(tfCreds.keyPath, path.join(privateKeysDir, `AuthKey_${tfCreds.keyId}.p8`));
      const uploadResult = yield* runLogged(
        "xcrun altool --upload-app (TestFlight)",
        "xcrun",
        [
          "altool",
          "--upload-app",
          "--type",
          "ios",
          "--file",
          ipa,
          "--apiKey",
          tfCreds.keyId,
          "--apiIssuer",
          tfCreds.issuerId,
          "--output-format",
          "normal",
        ],
        uploadLog,
        {
          ...options,
          env: {
            ...options.env,
            API_PRIVATE_KEYS_DIR: privateKeysDir,
          },
        },
      );
      const uploadContent = yield* fs
        .readFileString(uploadLog)
        .pipe(Effect.orElseSucceed(() => ""));
      const deliveryUuid = extractDeliveryUuid(uploadContent) ?? "(未在日志中解析到 UUID)";
      const totalMs = (yield* Clock.currentTimeMillis) - totalStart;
      yield* Console.log(
        `✓ TestFlight 上传成功：build ${activeBuildNumber}（${sizeMb} MB）\n` +
          `  Delivery UUID：${deliveryUuid}\n` +
          `  分阶段耗时：build ${formatDuration(buildElapsedMs)} · export ${formatDuration(exportElapsedMs)} · verify ${formatDuration(verifyElapsedMs)} · upload ${formatDuration(uploadResult.elapsedMs)} · 总计 ${formatDuration(totalMs)}\n` +
          `  临时 IPA / archive 已自动清理，共享热缓存保留：${derivedData}`,
      );
      return;
    }

    const downloads = path.join(home, "Downloads");
    const output = path.join(downloads, `T4Code-${revision}-self-hosted.ipa`);
    const stage = yield* fs.makeTempDirectoryScoped({ directory: downloads, prefix: ".t4-ios-" });
    const verified = path.join(stage, "verified.ipa");
    yield* fs.copyFile(ipa, verified);
    yield* fs.rename(verified, output);
    for (const file of yield* fs.readDirectory(downloads)) {
      if (/^T4Code-.*-self-hosted\.ipa$/u.test(file)) {
        const candidate = path.join(downloads, file);
        if (candidate !== output) yield* fs.remove(candidate, { force: true }).pipe(Effect.ignore);
      }
    }
    const stat = yield* fs.stat(output);
    const sizeMb = (Number(stat.size) / (1024 * 1024)).toFixed(1);
    const totalMs = (yield* Clock.currentTimeMillis) - totalStart;
    yield* Console.log(
      `✓ 校验通过：${output}（${sizeMb} MB，总耗时 ${formatDuration(totalMs)}）\n` +
        `  分阶段耗时：build ${formatDuration(buildElapsedMs)} · export ${formatDuration(exportElapsedMs)} · verify ${formatDuration(verifyElapsedMs)}\n` +
        `  构建日志：${buildLog}\n  导出日志：${exportLog}`,
    );
    if (ota) {
      const otaBin = yield* resolveIosOtaBin(home);
      if (otaBin.endsWith(".mjs")) {
        yield* run(process.execPath, [otaBin, "publish", output, "--replace"]);
      } else {
        yield* run(otaBin, ["publish", output, "--replace"]);
      }
    }
    if (Option.isSome(install)) {
      const device = install.value === "iphone" ? iphone : ipad;
      yield* run(
        "./node_modules/.bin/expo",
        [
          "run:ios",
          "--configuration",
          "Release",
          "--no-bundler",
          "--no-install",
          "--device",
          device,
          "--binary",
          app,
        ],
        options,
      );
    }
  }, Effect.scoped),
);

if (import.meta.main) {
  Command.run(command, { version: "1" }).pipe(
    Effect.catchTags({
      PackagingError: (error) =>
        Console.error(error.message).pipe(
          Effect.andThen(
            Effect.sync(() => {
              process.exitCode = error.exitCode && error.exitCode > 0 ? error.exitCode : 1;
            }),
          ),
        ),
    }),
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
