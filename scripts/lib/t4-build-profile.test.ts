import { assert, describe, it } from "@effect/vitest";

import {
  buildProfileEnv,
  formatBuildProfileSummary,
  isWeekdayWorkHours,
  parseHidIdleSeconds,
  parseMemoryFreePercent,
  resolveT4BuildProfile,
  wrapCommandWithBuildProfile,
  type T4BuildHostSignals,
} from "./t4-build-profile.ts";

const makeSignals = (overrides: Partial<T4BuildHostSignals> = {}): T4BuildHostSignals => ({
  localTime: { weekDay: 2, hour: 12 }, // Tue 12:xx
  platform: "darwin",
  logicalCpus: 18,
  efficiencyCpus: 12,
  load1m: 2.4,
  memoryFreePercent: 60,
  idleSeconds: 5,
  hasTaskpolicy: true,
  hasNice: true,
  ...overrides,
});

describe("t4-build-profile", () => {
  it("identifies weekday 10:00–20:00 work hours vs evenings and weekends", () => {
    assert.isFalse(isWeekdayWorkHours({ weekDay: 2, hour: 9 }));
    assert.isTrue(isWeekdayWorkHours({ weekDay: 1, hour: 10 }));
    assert.isTrue(isWeekdayWorkHours({ weekDay: 5, hour: 19 }));
    assert.isFalse(isWeekdayWorkHours({ weekDay: 2, hour: 20 }));
    assert.isFalse(isWeekdayWorkHours({ weekDay: 6, hour: 14 }));
    assert.isFalse(isWeekdayWorkHours({ weekDay: 0, hour: 14 }));
  });

  it("parses macOS memory_pressure and IOHIDSystem HIDIdleTime outputs", () => {
    assert.strictEqual(
      parseMemoryFreePercent(
        "The system has 51539607552 pages.\nSystem-wide memory free percentage: 62%\n",
      ),
      62,
    );
    assert.isNull(parseMemoryFreePercent("unexpected output"));
    assert.strictEqual(parseHidIdleSeconds('  "HIDIdleTime" = 742123456789\n'), 742);
    assert.isNull(parseHidIdleSeconds("no idle field"));
  });

  it("uses quiet background QoS during weekday work hours when user is active", () => {
    const profile = resolveT4BuildProfile(makeSignals(), {});
    assert.strictEqual(profile.mode, "quiet");
    assert.strictEqual(profile.qos, "background");
    assert.isTrue(profile.diskThrottle);
    assert.strictEqual(profile.nice, 15);
    assert.strictEqual(profile.xcodeJobs, 6);
    assert.strictEqual(profile.metroMaxWorkers, 4);
    assert.deepStrictEqual(buildProfileEnv(profile), { T4_METRO_MAX_WORKERS: "4" });

    const wrapped = wrapCommandWithBuildProfile("xcodebuild", ["-jobs", "6"], profile);
    assert.strictEqual(wrapped.executable, "/usr/sbin/taskpolicy");
    assert.deepStrictEqual(wrapped.args, [
      "-c",
      "background",
      "-d",
      "throttle",
      "/usr/bin/nice",
      "-n",
      "15",
      "xcodebuild",
      "-jobs",
      "6",
    ]);
  });

  it("tightens quiet concurrency further when weekday load or memory is strained", () => {
    const profile = resolveT4BuildProfile(makeSignals({ load1m: 15.5, memoryFreePercent: 14 }), {});
    assert.strictEqual(profile.mode, "quiet");
    assert.strictEqual(profile.xcodeJobs, 4);
    assert.strictEqual(profile.metroMaxWorkers, 2);
  });

  it("steps up to balanced utility QoS on weekdays when user is away >= 10m and machine is idle", () => {
    const profile = resolveT4BuildProfile(
      makeSignals({ idleSeconds: 900, load1m: 2.0, memoryFreePercent: 55 }),
      {},
    );
    assert.strictEqual(profile.mode, "balanced");
    assert.strictEqual(profile.qos, "utility");
    assert.isFalse(profile.diskThrottle);
    assert.strictEqual(profile.nice, 10);
    assert.strictEqual(profile.xcodeJobs, 8);
    assert.strictEqual(profile.metroMaxWorkers, 6);
  });

  it("runs full speed outside weekday work hours (evenings & weekends) when machine is healthy", () => {
    const evening = resolveT4BuildProfile(
      makeSignals({ localTime: { weekDay: 2, hour: 21 }, idleSeconds: 0 }),
      {},
    );
    assert.strictEqual(evening.mode, "full");
    assert.isNull(evening.qos);
    assert.strictEqual(evening.nice, 0);
    assert.strictEqual(evening.xcodeJobs, 12);
    assert.isNull(evening.metroMaxWorkers);
    assert.deepStrictEqual(buildProfileEnv(evening), {});
    assert.deepStrictEqual(wrapCommandWithBuildProfile("xcodebuild", ["build"], evening), {
      executable: "xcodebuild",
      args: ["build"],
    });

    const weekend = resolveT4BuildProfile(
      makeSignals({ localTime: { weekDay: 6, hour: 15 }, idleSeconds: 10 }),
      {},
    );
    assert.strictEqual(weekend.mode, "full");
  });

  it("backs off to balanced outside work hours only when memory is tight or active high load", () => {
    const tightMem = resolveT4BuildProfile(
      makeSignals({
        localTime: { weekDay: 2, hour: 22 },
        memoryFreePercent: 12,
        idleSeconds: 1_200,
      }),
      {},
    );
    assert.strictEqual(tightMem.mode, "balanced");

    const busyActive = resolveT4BuildProfile(
      makeSignals({
        localTime: { weekDay: 6, hour: 15 },
        load1m: 16,
        idleSeconds: 15,
      }),
      {},
    );
    assert.strictEqual(busyActive.mode, "balanced");
  });

  it("honors explicit T4_BUILD_PROFILE and T4_BUILD_JOBS overrides", () => {
    const forcedFull = resolveT4BuildProfile(makeSignals(), {
      T4_BUILD_PROFILE: "full",
      T4_BUILD_JOBS: "14",
    });
    assert.strictEqual(forcedFull.mode, "full");
    assert.strictEqual(forcedFull.xcodeJobs, 14);
    assert.isTrue(formatBuildProfileSummary(forcedFull).includes("T4_BUILD_PROFILE=full"));
  });
});
