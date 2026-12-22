// oxlint-disable-next-line effecttsgo/node-builtin-import -- Used from plain Node build helpers as well as Effect scripts.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Used from plain Node build helpers as well as Effect scripts.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as DateTime from "effect/DateTime";

export type T4BuildProfileMode = "full" | "balanced" | "quiet";
export type MacOsQosClamp = "utility" | "background";

export interface LocalClockParts {
  /** 0 = Sunday, 1 = Monday ... 5 = Friday, 6 = Saturday. */
  readonly weekDay: number;
  /** 0–23 local hour. */
  readonly hour: number;
}

export interface T4BuildHostSignals {
  readonly localTime: LocalClockParts;
  readonly platform: NodeJS.Platform;
  readonly logicalCpus: number;
  readonly efficiencyCpus: number | null;
  readonly load1m: number;
  readonly memoryFreePercent: number | null;
  readonly idleSeconds: number | null;
  readonly hasTaskpolicy?: boolean;
  readonly hasNice?: boolean;
}

export interface T4BuildProfile {
  readonly mode: T4BuildProfileMode;
  readonly reason: string;
  readonly nice: number;
  readonly qos: MacOsQosClamp | null;
  readonly diskThrottle: boolean;
  readonly xcodeJobs: number;
  readonly metroMaxWorkers: number | null;
  readonly signals: T4BuildHostSignals;
}

export interface WrappedCommand {
  readonly executable: string;
  readonly args: string[];
}

const WORK_HOUR_START = 10;
const WORK_HOUR_END = 20;
const IDLE_AWAY_SECONDS = 600;
const IDLE_ACTIVE_SECONDS = 120;
const TIGHT_MEMORY_FREE_PERCENT = 18;
const HIGH_LOAD_RATIO = 0.75;
const MODERATE_LOAD_RATIO = 0.45;
const MODERATE_MEMORY_FREE_PERCENT = 30;

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export function currentLocalClockParts(): LocalClockParts {
  const parts = DateTime.toParts(DateTime.setZone(DateTime.nowUnsafe(), DateTime.zoneMakeLocal()));
  return { weekDay: parts.weekDay, hour: parts.hour };
}

export function isWeekdayWorkHours(localTime: LocalClockParts): boolean {
  return (
    localTime.weekDay >= 1 &&
    localTime.weekDay <= 5 &&
    localTime.hour >= WORK_HOUR_START &&
    localTime.hour < WORK_HOUR_END
  );
}

export function parseMemoryFreePercent(output: string): number | null {
  const match = /System-wide memory free percentage:\s*(\d+)%/iu.exec(output);
  if (!match) return null;
  const value = Number.parseInt(match[1]!, 10);
  return Number.isFinite(value) ? clamp(value, 0, 100) : null;
}

export function parseHidIdleSeconds(output: string): number | null {
  const match = /"HIDIdleTime"\s*=\s*(\d+)/u.exec(output);
  if (!match) return null;
  const nanos = Number(match[1]);
  if (!Number.isFinite(nanos) || nanos < 0) return null;
  return Math.floor(nanos / 1_000_000_000);
}

function parseProfileOverride(raw: string | undefined): T4BuildProfileMode | null {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === "full" || normalized === "balanced" || normalized === "quiet") {
    return normalized;
  }
  return null;
}

function parsePositiveInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number.parseInt(raw.trim(), 10);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function safeExec(command: string, args: readonly string[]): string | null {
  try {
    return NodeChildProcess.execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1_500,
    });
  } catch {
    return null;
  }
}

export function probeT4BuildHost(
  localTime: LocalClockParts = currentLocalClockParts(),
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Sync host probe shared by plain Node and Effect build scripts; callers can override platform in tests.
  platform: NodeJS.Platform = NodeOS.platform(),
): T4BuildHostSignals {
  const logicalCpus = Math.max(1, NodeOS.cpus().length || 4);
  const load1m = NodeOS.loadavg()[0] ?? 0;

  let efficiencyCpus: number | null = null;
  let memoryFreePercent: number | null = null;
  let idleSeconds: number | null = null;

  if (platform === "darwin") {
    const eCoreOut = safeExec("/usr/sbin/sysctl", ["-n", "hw.perflevel1.logicalcpu"]);
    efficiencyCpus = parsePositiveInt(eCoreOut ?? undefined);

    const memOut = safeExec("/usr/bin/memory_pressure", ["-Q"]);
    if (memOut) memoryFreePercent = parseMemoryFreePercent(memOut);

    const hidOut = safeExec("/usr/sbin/ioreg", ["-c", "IOHIDSystem"]);
    if (hidOut) idleSeconds = parseHidIdleSeconds(hidOut);
  }

  return {
    localTime,
    platform,
    logicalCpus,
    efficiencyCpus,
    load1m,
    memoryFreePercent,
    idleSeconds,
    hasTaskpolicy: platform === "darwin" && NodeFS.existsSync("/usr/sbin/taskpolicy"),
    hasNice: NodeFS.existsSync("/usr/bin/nice"),
  };
}

function buildProfileForMode(
  mode: T4BuildProfileMode,
  reason: string,
  signals: T4BuildHostSignals,
  strained: boolean,
  jobsOverride: number | null,
): T4BuildProfile {
  const cpus = Math.max(1, signals.logicalCpus);

  if (mode === "full") {
    const defaultJobs = clamp(cpus, 4, 12);
    return {
      mode,
      reason,
      nice: 0,
      qos: null,
      diskThrottle: false,
      xcodeJobs: jobsOverride ?? defaultJobs,
      metroMaxWorkers: null,
      signals,
    };
  }

  if (mode === "balanced") {
    const defaultJobs = clamp(Math.floor(cpus * (strained ? 0.4 : 0.5)), 3, 8);
    const xcodeJobs = jobsOverride ?? defaultJobs;
    return {
      mode,
      reason,
      nice: 10,
      qos: "utility",
      diskThrottle: false,
      xcodeJobs,
      metroMaxWorkers: clamp(Math.floor(cpus * 0.35), 2, 6),
      signals,
    };
  }

  // Keep P-cores & interactive disk I/O free during weekday work hours.
  const quietBaseJobs =
    signals.efficiencyCpus !== null
      ? clamp(Math.floor(signals.efficiencyCpus * (strained ? 0.35 : 0.5)), 2, 6)
      : clamp(Math.floor(cpus * (strained ? 0.25 : 0.35)), 2, 4);
  const xcodeJobs = jobsOverride ?? quietBaseJobs;
  const metroMaxWorkers = strained ? 2 : clamp(Math.floor(xcodeJobs * 0.67), 2, 4);
  return {
    mode,
    reason,
    nice: 15,
    qos: "background",
    diskThrottle: true,
    xcodeJobs,
    metroMaxWorkers,
    signals,
  };
}

export function resolveT4BuildProfile(
  signals: T4BuildHostSignals,
  env: Readonly<Record<string, string | undefined>> = process.env,
): T4BuildProfile {
  const cpus = Math.max(1, signals.logicalCpus);
  const loadRatio = signals.load1m / cpus;
  const highLoad = loadRatio >= HIGH_LOAD_RATIO;
  const moderateLoad = loadRatio >= MODERATE_LOAD_RATIO;
  const tightMemory =
    signals.memoryFreePercent !== null && signals.memoryFreePercent < TIGHT_MEMORY_FREE_PERCENT;
  const moderateMemory =
    signals.memoryFreePercent !== null && signals.memoryFreePercent < MODERATE_MEMORY_FREE_PERCENT;
  const strained = highLoad || tightMemory;
  const jobsOverride = parsePositiveInt(env.T4_BUILD_JOBS);

  const manualMode = parseProfileOverride(env.T4_BUILD_PROFILE);
  if (manualMode) {
    return buildProfileForMode(
      manualMode,
      `手动指定 T4_BUILD_PROFILE=${manualMode}`,
      signals,
      strained,
      jobsOverride,
    );
  }

  const workHours = isWeekdayWorkHours(signals.localTime);
  const userAway = signals.idleSeconds !== null && signals.idleSeconds >= IDLE_AWAY_SECONDS;
  const userActive = signals.idleSeconds !== null && signals.idleSeconds < IDLE_ACTIVE_SECONDS;

  if (workHours) {
    if (userAway && !moderateLoad && !moderateMemory) {
      return buildProfileForMode(
        "balanced",
        `工作日 10:00–20:00 但已离座 ${Math.floor(signals.idleSeconds! / 60)}m 且本机空闲`,
        signals,
        false,
        jobsOverride,
      );
    }
    const detail = strained ? "工作日 10:00–20:00 且系统负载/内存偏紧" : "工作日 10:00–20:00";
    return buildProfileForMode("quiet", detail, signals, strained, jobsOverride);
  }

  if (tightMemory || (highLoad && userActive)) {
    const detail = tightMemory
      ? `非工作时段但空闲内存偏低 (${signals.memoryFreePercent}%)`
      : `非工作时段但系统高负载且键鼠活跃`;
    return buildProfileForMode("balanced", detail, signals, true, jobsOverride);
  }

  return buildProfileForMode("full", "非工作时段且系统宽松", signals, false, jobsOverride);
}

export function detectT4BuildProfile(
  env: Readonly<Record<string, string | undefined>> = process.env,
  localTime: LocalClockParts = currentLocalClockParts(),
): T4BuildProfile {
  return resolveT4BuildProfile(probeT4BuildHost(localTime), env);
}

export function wrapCommandWithBuildProfile(
  executable: string,
  args: readonly string[],
  profile: T4BuildProfile,
): WrappedCommand {
  const {
    platform,
    hasTaskpolicy = platform === "darwin",
    hasNice = platform !== "win32",
  } = profile.signals;

  if (profile.mode === "full" || (profile.qos === null && profile.nice <= 0)) {
    return { executable, args: [...args] };
  }

  const innerExecutable = hasNice && profile.nice > 0 ? "/usr/bin/nice" : executable;
  const innerArgs =
    hasNice && profile.nice > 0 ? ["-n", String(profile.nice), executable, ...args] : [...args];

  if (platform === "darwin" && hasTaskpolicy && profile.qos !== null) {
    const tpArgs = ["-c", profile.qos];
    if (profile.diskThrottle) tpArgs.push("-d", "throttle");
    tpArgs.push(innerExecutable, ...innerArgs);
    return { executable: "/usr/sbin/taskpolicy", args: tpArgs };
  }

  return { executable: innerExecutable, args: innerArgs };
}

export function buildProfileEnv(profile: T4BuildProfile): Readonly<Record<string, string>> {
  if (profile.metroMaxWorkers === null) return {};
  return { T4_METRO_MAX_WORKERS: String(profile.metroMaxWorkers) };
}

export function formatBuildProfileSummary(profile: T4BuildProfile): string {
  const { signals } = profile;
  const telemetry: string[] = [
    `负载 ${signals.load1m.toFixed(1)}/${signals.logicalCpus}`,
    ...(signals.memoryFreePercent !== null ? [`空闲内存 ${signals.memoryFreePercent}%`] : []),
    ...(signals.idleSeconds !== null
      ? [signals.idleSeconds >= 60 ? `离座 ${Math.floor(signals.idleSeconds / 60)}m` : `键鼠活跃`]
      : []),
  ];
  const controls: string[] = [
    ...(profile.qos ? [`QoS=${profile.qos}${profile.diskThrottle ? "+io-throttle" : ""}`] : []),
    `nice +${profile.nice}`,
    `-jobs ${profile.xcodeJobs}`,
    `Metro=${profile.metroMaxWorkers ?? "auto"}`,
  ];
  return `构建调度：${profile.mode}（${profile.reason} · ${telemetry.join(" · ")}）→ ${controls.join(" · ")}`;
}
