import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  buildExportOptionsPlist,
  computeIosPrebuildFingerprint,
  decideIosNativeSyncAction,
  extractDeliveryUuid,
  findMissingBinaryExpoModules,
  findMissingIosAutolinkedPods,
  formatDuration,
  nextBuildNumber,
  PackagingError,
  runLogged,
  summarizeBuildFailure,
  validateExpoConfig,
} from "./package-t4-ios.ts";

it("formatDuration formats sub-minute and multi-minute durations", () => {
  assert.strictEqual(formatDuration(0), "0.0s");
  assert.strictEqual(formatDuration(11_500), "11.5s");
  assert.strictEqual(formatDuration(110_000), "1m50s");
});

it("nextBuildNumber stays monotonic against today's YYYYMMDD01 floor", () => {
  const day = DateTime.toDate(DateTime.makeUnsafe("2026-12-01T12:00:00Z"));
  assert.strictEqual(nextBuildNumber("2026113005", day), "2026120101");
  assert.strictEqual(nextBuildNumber("2026120101", day), "2026120102");
  assert.strictEqual(nextBuildNumber("2026120114", day), "2026120115");
  assert.strictEqual(nextBuildNumber("invalid", day), "2026120101");
});

it("extractDeliveryUuid parses altool upload output", () => {
  const sample = [
    "UPLOAD SUCCEEDED with no errors",
    "Delivery UUID: ef80a346-8d23-4e88-8720-48e2d0399708",
  ].join("\n");
  assert.strictEqual(extractDeliveryUuid(sample), "ef80a346-8d23-4e88-8720-48e2d0399708");
  assert.strictEqual(extractDeliveryUuid("no uuid here"), undefined);
});

it("buildExportOptionsPlist switches between ad-hoc and app-store-connect signing", () => {
  const appStore = buildExportOptionsPlist("app-store");
  assert.isTrue(appStore.includes("<string>app-store-connect</string>"));
  assert.isTrue(appStore.includes("<string>T4Code AppStore Main</string>"));
  assert.isTrue(appStore.includes("<string>T4Code AppStore Widgets</string>"));
  assert.isTrue(appStore.includes("<string>T4Code AppStore Sharing</string>"));
  assert.isTrue(appStore.includes("<key>uploadSymbols</key>"));

  const adHoc = buildExportOptionsPlist("ad-hoc");
  assert.isTrue(adHoc.includes("<string>release-testing</string>"));
  assert.isFalse(adHoc.includes("T4Code AppStore Main"));
});

it("summarizeBuildFailure extracts key error lines plus bounded tail", () => {
  const filler = Array.from({ length: 150 }, (_, index) => `Compiling Target${index}.m`);
  const log = [
    "Build started",
    "Pods/Foo/Bar.mm:42:9: fatal error: 'MissingHeader.h' file not found",
    "ld: symbol(s) not found for architecture arm64",
    ...filler,
    "** BUILD FAILED **",
  ].join("\n");

  const summary = summarizeBuildFailure(log, { tailLines: 20, maxChars: 4_000 });

  assert.isTrue(summary.includes("关键报错摘要"));
  assert.isTrue(summary.includes("MissingHeader.h"));
  assert.isTrue(summary.includes("symbol(s) not found"));
  assert.isTrue(summary.includes("** BUILD FAILED **"));
  assert.isTrue(summary.includes("Compiling Target149.m"));
  assert.isFalse(summary.includes("Compiling Target0.m"));
  assert.isAtMost(summary.length, 4_200);
});

it("summarizeBuildFailure clips gigantic single lines and enforces maxChars", () => {
  const giantLine = `clang ${"-I/very/long/path ".repeat(200)}`;
  const log = Array.from({ length: 120 }, () => giantLine).join("\n");

  const summary = summarizeBuildFailure(log, { tailLines: 100, maxChars: 2_000 });

  assert.isTrue(summary.includes("truncated"));
  assert.isAtMost(summary.length, 2_100);
});

it("summarizeBuildFailure handles empty logs cleanly", () => {
  assert.strictEqual(summarizeBuildFailure("   \n\r\n"), "(日志为空)");
});

it("findMissingIosAutolinkedPods catches missing Expo/RN pods and ExpoModulesProvider classes", () => {
  const autolinking = {
    expoPods: [
      {
        packageName: "expo-haptics",
        packageVersion: "58.0.8",
        podName: "ExpoHaptics",
        podspecDir: "/tmp/haptics",
        debugOnly: false,
      },
      {
        packageName: "expo-store-review",
        packageVersion: "58.0.3",
        podName: "ExpoStoreReview",
        podspecDir: "/tmp/store-review",
        debugOnly: false,
      },
      {
        packageName: "expo-dev-launcher",
        packageVersion: "58.0.0",
        podName: "expo-dev-launcher",
        podspecDir: "/tmp/dev-launcher",
        debugOnly: true,
      },
    ],
    rnPods: [
      {
        packageName: "react-native-screens",
        podName: "RNScreens",
        podspecPath: "/tmp/RNScreens.podspec",
      },
    ],
    releaseExpoModuleClasses: [
      { packageName: "expo-haptics", className: "HapticsModule" },
      { packageName: "expo-store-review", className: "StoreReviewModule" },
    ],
  };

  const podfileLock = [
    "PODS:",
    "  - ExpoHaptics (58.0.8)",
    "  - RNScreens (5.0.0)",
    "SPEC CHECKSUMS:",
    "  ExpoHaptics: 0123456789abcdef0123456789abcdef01234567",
  ].join("\n");

  const providerSwift = "return [(module: HapticsModule.self, name: nil)]";

  const stale = findMissingIosAutolinkedPods({
    autolinking,
    podfileLockContent: podfileLock,
    expoModulesProviderContent: providerSwift,
  });
  assert.deepStrictEqual(stale.missingPods, [
    { packageName: "expo-store-review", podName: "ExpoStoreReview" },
  ]);
  assert.deepStrictEqual(stale.missingProviderClasses, [
    { packageName: "expo-store-review", className: "StoreReviewModule" },
  ]);

  const synced = findMissingIosAutolinkedPods({
    autolinking,
    podfileLockContent: `${podfileLock}\n  - ExpoStoreReview (58.0.3)\n`,
    expoModulesProviderContent: `${providerSwift}\n(module: StoreReviewModule.self, name: nil)`,
  });
  assert.deepStrictEqual(synced.missingPods, []);
  assert.deepStrictEqual(synced.missingProviderClasses, []);
});

it("computeIosPrebuildFingerprint ignores Android-only changes and detects iOS changes", () => {
  const baseConfig = {
    version: "2.3.0",
    ios: { supportsTablet: true, bundleIdentifier: "com.frameflowtech.t4code" },
    android: { package: "com.frameflowtech.t4code" },
    plugins: ["./plugins/withIosAlternateAppIcons.cjs", "./plugins/withAndroidGradleHeap.cjs"],
  };
  const androidChangedConfig = {
    ...baseConfig,
    android: { package: "com.frameflowtech.t4code", versionCode: 99 },
    plugins: [...baseConfig.plugins, "./plugins/withAndroidOptionalHardwareFeatures.cjs"],
  };
  const iosChangedConfig = {
    ...baseConfig,
    ios: { ...baseConfig.ios, supportsTablet: false },
  };
  const plugins = [
    { path: "withIosAlternateAppIcons.cjs", content: "v1" },
    { path: "withAndroidGradleHeap.cjs", content: "v1" },
  ];

  const baseHash = computeIosPrebuildFingerprint(JSON.stringify(baseConfig), plugins);
  const androidHash = computeIosPrebuildFingerprint(JSON.stringify(androidChangedConfig), [
    ...plugins,
    { path: "withAndroidOptionalHardwareFeatures.cjs", content: "v2" },
  ]);
  const iosHash = computeIosPrebuildFingerprint(JSON.stringify(iosChangedConfig), plugins);
  const iosPluginEditedHash = computeIosPrebuildFingerprint(JSON.stringify(baseConfig), [
    { path: "withIosAlternateAppIcons.cjs", content: "v2" },
  ]);

  assert.strictEqual(androidHash, baseHash);
  assert.notStrictEqual(iosHash, baseHash);
  assert.notStrictEqual(iosPluginEditedHash, baseHash);
});

it("decideIosNativeSyncAction selects prebuild, pod-install, or none appropriately", () => {
  const base = {
    workspaceExists: true,
    generatedDirsExist: true,
    savedPrebuildHash: "pre-1",
    currentPrebuildHash: "pre-1",
    savedPodsHash: "pod-1",
    currentPodsHash: "pod-1",
    missingPodsCount: 0,
    missingProviderClassesCount: 0,
  };

  assert.strictEqual(decideIosNativeSyncAction(base).action, "none");
  assert.deepStrictEqual(
    {
      action: decideIosNativeSyncAction({ ...base, workspaceExists: false }).action,
      clean:
        decideIosNativeSyncAction({ ...base, workspaceExists: false }).action === "prebuild"
          ? (
              decideIosNativeSyncAction({ ...base, workspaceExists: false }) as {
                clean: boolean;
              }
            ).clean
          : null,
    },
    { action: "prebuild", clean: false },
  );
  const cleanPrebuild = decideIosNativeSyncAction({
    ...base,
    currentPrebuildHash: "pre-2",
  });
  assert.strictEqual(cleanPrebuild.action, "prebuild");
  if (cleanPrebuild.action === "prebuild") assert.isTrue(cleanPrebuild.clean);

  assert.strictEqual(
    decideIosNativeSyncAction({ ...base, savedPrebuildHash: null, missingPodsCount: 1 }).action,
    "pod-install",
  );
  assert.strictEqual(
    decideIosNativeSyncAction({ ...base, currentPodsHash: "pod-2" }).action,
    "pod-install",
  );
  assert.strictEqual(
    decideIosNativeSyncAction({ ...base, generatedDirsExist: false }).action,
    "pod-install",
  );
});

it("findMissingBinaryExpoModules reports missing native classes", () => {
  const required = [
    { packageName: "expo-haptics", className: "HapticsModule" },
    { packageName: "expo-store-review", className: "StoreReviewModule" },
  ];
  assert.deepStrictEqual(
    findMissingBinaryExpoModules(required, new Set(["HapticsModule", "ExpoModulesProvider"])),
    [{ packageName: "expo-store-review", className: "StoreReviewModule" }],
  );
  assert.deepStrictEqual(
    findMissingBinaryExpoModules(required, new Set(["HapticsModule", "StoreReviewModule"])),
    [],
  );
});

it.effect(
  "validateExpoConfig accepts pure relay-google config with or without Clerk associatedDomains",
  () =>
    Effect.gen(function* () {
      const baseConfig = {
        ios: {
          supportsTablet: true,
          bundleIdentifier: "com.frameflowtech.t4code",
          appleTeamId: "PRYY9PKKUP",
          associatedDomains: ["applinks:app.t3.codes"],
        },
        extra: {
          relay: { url: "https://relay.appstoreprice.com" },
          clerk: { publishableKey: null, jwtTemplate: null },
        },
      };

      yield* validateExpoConfig(JSON.stringify(baseConfig));
      yield* validateExpoConfig(
        JSON.stringify({
          ...baseConfig,
          extra: { ...baseConfig.extra, clerk: {} },
        }),
      );
      yield* validateExpoConfig(
        JSON.stringify({
          ...baseConfig,
          extra: { ...baseConfig.extra, clerk: { publishableKey: {}, jwtTemplate: {} } },
        }),
      );
      yield* validateExpoConfig(
        JSON.stringify({
          ...baseConfig,
          ios: {
            ...baseConfig.ios,
            associatedDomains: [
              "applinks:clerk.appstoreprice.com",
              "webcredentials:clerk.appstoreprice.com",
              "applinks:app.t3.codes",
            ],
          },
        }),
      );

      const withClerkKey = yield* validateExpoConfig(
        JSON.stringify({
          ...baseConfig,
          extra: {
            ...baseConfig.extra,
            clerk: { publishableKey: "pk_live_stale", jwtTemplate: "t3-relay" },
          },
        }),
      ).pipe(Effect.flip);
      assert.instanceOf(withClerkKey, PackagingError);

      const withWrongRelay = yield* validateExpoConfig(
        JSON.stringify({
          ...baseConfig,
          extra: {
            ...baseConfig.extra,
            relay: { url: "https://relay.t3.codes" },
          },
        }),
      ).pipe(Effect.flip);
      assert.instanceOf(withWrongRelay, PackagingError);
    }),
);

it.layer(NodeServices.layer)("runLogged", (it) => {
  it.effect("writes stdout+stderr to log file and overwrites across runs on success", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "package-t4-ios-test-" });
      const logPath = path.join(dir, "nested", "xcodebuild-build.log");

      const first = yield* runLogged(
        "step-1",
        process.execPath,
        ["-e", "console.log('first-out'); console.error('first-err');"],
        logPath,
      );
      assert.strictEqual(first.logPath, logPath);
      const firstContent = yield* fs.readFileString(logPath);
      assert.isTrue(firstContent.includes("first-out"));
      assert.isTrue(firstContent.includes("first-err"));

      // Second run must overwrite the previous log so disk usage stays bounded.
      yield* runLogged("step-2", process.execPath, ["-e", "console.log('second-only');"], logPath);
      const secondContent = yield* fs.readFileString(logPath);
      assert.isTrue(secondContent.includes("second-only"));
      assert.isFalse(secondContent.includes("first-out"));
    }),
  );

  it.effect("preserves non-zero exitCode and logPath in PackagingError on failure", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "package-t4-ios-fail-" });
      const logPath = path.join(dir, "xcodebuild-build.log");

      const error = yield* runLogged(
        "xcodebuild build",
        process.execPath,
        [
          "-e",
          "console.log('step ok'); console.error('Foo.swift:10: error: boom'); console.error('** BUILD FAILED **'); process.exit(65);",
        ],
        logPath,
      ).pipe(Effect.flip);

      assert.instanceOf(error, PackagingError);
      assert.strictEqual(error.exitCode, 65);
      assert.strictEqual(error.logPath, logPath);
      assert.isTrue(error.message.includes("65"));
      assert.isTrue(error.message.includes(logPath));
      const content = yield* fs.readFileString(logPath);
      assert.isTrue(content.includes("Foo.swift:10: error: boom"));
      assert.isTrue(content.includes("** BUILD FAILED **"));
    }),
  );
});
