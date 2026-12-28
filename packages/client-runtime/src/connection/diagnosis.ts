import type { DesktopTailscaleStatus } from "@t3tools/contracts/ipc";
import {
  t3ConnectTroubleshootingUrl,
  type T3ConnectTroubleshootingSection,
} from "@t3tools/contracts/environmentHttp";
import type { ServerTailscaleStatus } from "@t3tools/contracts/server";
import type { RelayEnvironmentStatusResponse } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";

import {
  type ConnectionAttemptError,
  type ConnectionFailureCause,
  type ConnectionHop,
  failureDidNotAnswer,
  type SupervisorConnectionState,
} from "./model.ts";
import { presentConnectionState } from "./presentation.ts";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import { tailnetRefusalVerdict } from "./tailnet.ts";
import {
  asOf,
  failedTailnetRoutes,
  localTailscaleDown,
  peerFact,
  routePeer,
  TAILSCALE_TROUBLESHOOTING_URL,
  tailnetVerdict,
} from "./t4/tailnetDiagnosis.ts";

export {
  everyTailnetRouteFailed,
  hostTailscaleNotice,
  offTailnetHint,
  routeOutcomeText,
} from "./t4/tailnetDiagnosis.ts";

export type ConnectionHopResult = "ok" | "failed" | "unchecked";

export interface ConnectionDiagnosisHop {
  readonly hop: ConnectionHop;
  readonly label: string;
  readonly result: ConnectionHopResult;
}

export interface ConnectionDiagnosis {
  /** Names the part that failed, e.g. "Mac mini's tunnel is offline". */
  readonly headline: string;
  readonly retryAttempt: number | null;
  readonly hops: ReadonlyArray<ConnectionDiagnosisHop>;
  readonly steps: ReadonlyArray<string>;
  readonly facts: ReadonlyArray<readonly [label: string, value: string]>;
  /** The troubleshooting guide section for this failure. Null for direct routes, except a missing T4 Connect sign-in. */
  readonly moreInfoUrl: string | null;
  /** A tailnet policy grant the host says would let this device in, to paste. */
  readonly policySnippet: string | null;
}

/** This device's own Tailscale, when the platform can read it (desktop). */
export type LocalTailscaleStatus = Pick<DesktopTailscaleStatus, "state" | "peers">;

export interface ConnectionDiagnosisInput {
  readonly hostLabel: string;
  readonly state: SupervisorConnectionState;
  /** The environment's usual route, used when the failure does not name one. */
  readonly via: "relay" | "direct";
  /**
   * The relay's last health check. For a relay-only environment it can name a
   * cause before any connect attempt; with other routes it is one more fact.
   */
  readonly relayStatus?: Pick<
    RelayEnvironmentStatusResponse,
    "status" | "endpointFailure" | "endpointStatus" | "offlineReason"
  > | null;
  readonly clientVersion?: string | undefined;
  /** From the last connection; the host may have been updated since. */
  readonly serverVersion?: string | null | undefined;
  /** Turns the Tailscale hint into a verdict on platforms that can read it. */
  readonly localTailscale?: LocalTailscaleStatus | null;
  /** The host's own Tailscale, as it last reported in its server config. */
  readonly hostTailscale?: ServerTailscaleStatus | null | undefined;
  readonly now?: number;
}

interface Located {
  readonly hop: ConnectionHop;
  readonly cause:
    | ConnectionFailureCause
    | "offline"
    | "outdated"
    | "released"
    | "session_pending"
    | "session_load_failed"
    | null;
  /** The failure named no hop, so the hops before this one were never probed. */
  readonly guessed?: true;
}

const NOT_ANSWERING: ReadonlySet<ConnectionFailureCause> = new Set([
  "origin_unreachable",
  "invalid_response",
]);

function locate(input: ConnectionDiagnosisInput): Located | null {
  const failure = input.state.lastFailure;
  if (input.state.network === "offline" || input.state.phase === "offline") {
    return { hop: "device", cause: "offline" };
  }
  if (failure?._tag === "ConnectionBlockedError" && failure.serverUpdateRequired) {
    return { hop: "server", cause: "outdated" };
  }
  if (failure?.reason === "session-load-failed") {
    return { hop: "device", cause: "session_load_failed" };
  }
  if (failure?.reason === "session-pending" && failure.failureCause === undefined) {
    return { hop: "device", cause: "session_pending" };
  }
  if (failure?.hop !== undefined) {
    return { hop: failure.hop, cause: failure.failureCause ?? null };
  }
  if (failure !== null) {
    const unreachable =
      failure.reason === "network" ||
      failure.reason === "timeout" ||
      failure.reason === "transport";
    const via = failure.via ?? input.via;
    return {
      hop: unreachable && via === "relay" ? "tunnel" : "server",
      cause: null,
      guessed: true,
    };
  }
  // With other routes, the relay's health says nothing about the route in use.
  const status = input.via === "relay" ? input.relayStatus : null;
  if (status?.status !== "offline") return null;
  if (status.offlineReason === "tunnel_released") return { hop: "tunnel", cause: "released" };
  const cause = status.endpointFailure ?? null;
  return { hop: cause !== null && NOT_ANSWERING.has(cause) ? "server" : "tunnel", cause };
}

function headline(
  host: string,
  located: Located,
  failure: ConnectionAttemptError | null,
  resolve: M,
): string {
  switch (located.cause) {
    case "offline":
      return resolve(msg("This device is offline"));
    case "session_pending":
      return resolve(msg("This device is still loading its T4 Connect sign-in"));
    case "session_load_failed":
      return resolve(msg("T4 Connect sign-in failed to load on this device"));
    case "signed_out":
      return resolve(msg("T4 Connect sign-in expired on this device"));
    case "sign_in_missing":
      return resolve(msg("This device's T4 Connect sign-in did not load"));
    case "approval_pending":
      return resolve(msg`${{ host }} is waiting for someone to approve this device`);
    case "outdated":
      return resolve(msg`${{ host }} runs an older T4 Code`);
    case "clock_skew":
      return resolve(msg("This device's clock is off"));
    case "session_expired":
      return resolve(msg`This device's session on ${{ host }} expired`);
    case "session_revoked":
      return resolve(msg`This device's access to ${{ host }} was revoked`);
    case "missing_credential":
      return resolve(msg`T4 Code on ${{ host }} did not receive this device's sign-in`);
    case "dpop_proof_rejected":
      return located.hop === "relay"
        ? resolve(msg("T4 Connect rejected this device's sign-in proof"))
        : resolve(msg`T4 Code on ${{ host }} rejected this device's sign-in proof`);
    case "not_linked":
      return resolve(msg`${{ host }} is not linked to your T4 Connect account`);
    case "relay_error":
      return resolve(msg("T4 Connect returned an error"));
    case "server_error":
      return resolve(msg`T4 Code on ${{ host }} returned an error`);
    case "tunnel_pending":
      return resolve(msg`${{ host }}'s tunnel is still being set up`);
    case "tunnel_not_enabled":
      return resolve(msg`T4 Connect is not turned on for ${{ host }}`);
    case "released":
    case "tunnel_down":
      return resolve(msg`${{ host }}'s tunnel is offline`);
    case "origin_unreachable":
      return resolve(msg`Tunnel works, but T4 Code on ${{ host }} did not answer`);
    case "invalid_response":
      return resolve(msg`T4 Code on ${{ host }} sent an unexpected answer`);
    case "dns":
      return resolve(msg`${{ host }}'s tunnel address did not resolve`);
    case "tls":
      return resolve(msg`Secure connection to ${{ host }}'s tunnel failed`);
    case "refused":
      return resolve(msg`${{ host }}'s tunnel refused the connection`);
    case "timeout":
      return resolve(msg`${{ host }} did not answer in time`);
    case "unknown":
    case null:
      break;
  }
  switch (located.hop) {
    case "device":
      return resolve(msg("This device could not prepare the connection"));
    case "relay":
      if (failure?.reason === "timeout") {
        return resolve(msg`${{ host: T3_CONNECT_NAME }} did not answer in time`);
      }
      return failure?.reason === "authentication"
        ? resolve(msg("T4 Connect did not accept this device's sign-in"))
        : resolve(msg("This device can't reach T4 Connect"));
    case "tunnel":
      // The relay already reached the host when this device fails on its own.
      return failure?.reason === "network" ||
        failure?.reason === "transport" ||
        failure?.reason === "timeout"
        ? resolve(msg`This device can't reach ${{ host }}'s tunnel`)
        : resolve(msg`T4 Connect could not reach ${{ host }}'s tunnel`);
    case "server":
      if (failure?.reason === "permission") {
        return resolve(msg`This device does not have permission to access ${{ host }}`);
      }
      return failure?.reason === "authentication"
        ? resolve(msg`T4 Code on ${{ host }} did not accept this device`)
        : resolve(msg`T4 Code on ${{ host }} did not answer`);
  }
}

function steps(
  host: string,
  located: Located,
  failure: ConnectionAttemptError | null,
  relayPath: boolean,
  resolve: M,
): string[] {
  const checkHost = resolve(
    msg`On ${{ host }}, check Settings > Sharing & access or run \`t3 connect status\`.`,
  );
  switch (located.cause) {
    case "offline":
      return [resolve(msg("Connect this device to the internet. T4 Code reconnects on its own."))];
    case "session_pending":
      return [
        resolve(msg("Wait a moment. T4 Code retries on its own.")),
        resolve(msg("If it keeps waiting, reload or restart T4 Code on this device.")),
      ];
    case "session_load_failed":
      return [
        resolve(
          msg(
            "Check your internet connection. T4 Code retries signing in automatically once the network is available.",
          ),
        ),
        resolve(msg("Use Retry T4 Connect, or reload T4 Code if it keeps failing.")),
      ];
    case "signed_out":
      return [
        resolve(
          msg("Sign in to T4 Connect again. Your saved environments will reconnect automatically."),
        ),
      ];
    case "sign_in_missing":
      return [
        resolve(msg("Reload or restart T4 Code on this device.")),
        resolve(msg("If it still does not load, sign in to T4 Connect again in Settings.")),
      ];
    case "approval_pending": {
      const code =
        failure?._tag === "ConnectionTransientError" ? failure.verificationCode : undefined;
      return [
        code
          ? resolve(
              msg`On a device already connected to ${{ host }}, open Settings > Sharing & access and approve the device showing ${{ code }}.`,
            )
          : resolve(
              msg`On a device already connected to ${{ host }}, open Settings > Sharing & access and approve this device.`,
            ),
        resolve(
          msg`Or run \`t3 auth connect-device approve ${{ code: code ?? "<code>" }}\` on ${{ host }}.`,
        ),
      ];
    }
    case "outdated":
      return [resolve(msg`Update T4 Code on ${{ host }}.`)];
    case "clock_skew":
      return [
        resolve(
          msg`Turn on automatic date and time on this device and on ${{ host }}, then retry.`,
        ),
      ];
    case "session_expired":
      return [
        relayPath
          ? resolve(
              msg`This device's session on ${{ host }} expired. Retry, or sign out of T4 Connect and sign in again.`,
            )
          : resolve(
              msg`This device's session on ${{ host }} expired. Pair it again with a new pairing link from ${{ host }}.`,
            ),
      ];
    case "session_revoked":
      return [
        relayPath
          ? resolve(
              msg`This device's access to ${{ host }} was revoked. Retry, or approve this device again on ${{ host }}.`,
            )
          : resolve(
              msg`This device's access to ${{ host }} was revoked. Pair it again with a new pairing link from ${{ host }}.`,
            ),
      ];
    case "missing_credential":
      return [
        relayPath
          ? resolve(msg("Retry. If it keeps failing, sign out of T4 Connect and sign in again."))
          : resolve(
              msg`Check whether a reverse proxy in front of ${{ host }} is stripping the Authorization header, or pair this device again with a new pairing link from ${{ host }}.`,
            ),
      ];
    case "dpop_proof_rejected":
      return [
        relayPath
          ? resolve(msg("Retry. If it keeps failing, sign out of T4 Connect and sign in again."))
          : resolve(
              msg`Retry. If it keeps failing, check any proxy between this device and ${{ host }}, or pair this device again.`,
            ),
      ];
    case "not_linked":
      return [
        resolve(
          msg("Check that this device is signed in to the same T4 Connect account as the host."),
        ),
        resolve(msg`On ${{ host }}, open Settings > Sharing & access and turn T4 Connect on.`),
      ];
    case "tunnel_pending":
      return [resolve(msg("Wait a minute. T4 Code retries on its own.")), checkHost];
    case "relay_error":
      return [
        resolve(msg("Wait a few minutes. T4 Code retries on its own.")),
        resolve(msg("If it keeps failing, copy the diagnostics and report it.")),
      ];
    case "server_error":
      return [
        resolve(msg`Retry. If it keeps failing, restart T4 Code on ${{ host }}.`),
        resolve(
          msg`If that doesn't help, copy the diagnostics and check T4 Code's log on ${{ host }} for the trace ID.`,
        ),
      ];
    case "tunnel_not_enabled":
      return [
        resolve(msg`On ${{ host }}, open Settings > Sharing & access and turn T4 Connect on.`),
      ];
    case "released":
    case "tunnel_down":
      return [
        resolve(msg`Make sure ${{ host }} is awake and T4 Code is running on it.`),
        checkHost,
        resolve(
          msg`A VPN or Tailscale exit node on ${{ host }} can block the tunnel (port 7844). Turn it off or allow the tunnel.`,
        ),
      ];
    case "origin_unreachable":
    case "invalid_response":
      return [resolve(msg`Open or restart T4 Code on ${{ host }}.`), checkHost];
    // The relay saw these on its way to the host, so the fix is on the host.
    case "dns":
    case "tls":
    case "refused":
    case "timeout":
    case "unknown":
      return [resolve(msg`Make sure ${{ host }} is awake and online.`), checkHost];
    case null:
      break;
  }
  switch (located.hop) {
    case "device":
      return [
        resolve(msg("Restart T4 Code on this device.")),
        resolve(msg`If it keeps failing, remove ${{ host }} from this device and add it again.`),
      ];
    case "relay":
      if (failure?.reason === "timeout") {
        return [
          resolve(msg("Wait a few minutes. T4 Code retries on its own.")),
          resolve(msg("A VPN, firewall, or ad blocker on this device can block T4 Connect.")),
          resolve(msg("Try another network, or add a direct route such as a Tailscale address.")),
        ];
      }
      return failure?.reason === "authentication"
        ? [resolve(msg("Sign out of T4 Connect and sign in again."))]
        : [
            resolve(msg("Check this device's internet connection.")),
            resolve(msg("A VPN, firewall, or ad blocker on this device can block T4 Connect.")),
          ];
    case "tunnel":
      return failure?.reason === "network" ||
        failure?.reason === "transport" ||
        failure?.reason === "timeout"
        ? [
            resolve(msg("A VPN, firewall, or DNS filter on this device can block the tunnel.")),
            resolve(msg("Try another network, or add a direct route such as a Tailscale address.")),
          ]
        : [resolve(msg`Make sure ${{ host }} is awake and online.`), checkHost];
    case "server":
      if (failure?.reason === "permission") {
        return [
          relayPath
            ? resolve(
                msg`This device's sign-in to ${{ host }} does not grant the required access. Retry, or sign out of T4 Connect and sign in again.`,
              )
            : resolve(
                msg`This device's sign-in to ${{ host }} does not grant the required access. Pair it again with a pairing link from ${{ host }} that grants the needed permissions.`,
              ),
        ];
      }
      return failure?.reason === "authentication"
        ? [
            relayPath
              ? resolve(
                  msg`T4 Code on ${{ host }} did not accept this device's sign-in. Retry, or sign out of T4 Connect and sign in again.`,
                )
              : resolve(
                  msg`This device's sign-in to ${{ host }} expired or was revoked. Pair it again with a new pairing link from ${{ host }}.`,
                ),
          ]
        : [
            resolve(msg`Make sure T4 Code is running on ${{ host }}.`),
            resolve(msg("Retry. If it keeps failing, copy the diagnostics.")),
          ];
  }
}

function helpSection(
  located: Located,
  failure: ConnectionAttemptError | null,
): T3ConnectTroubleshootingSection {
  switch (located.cause) {
    case "offline":
      return "this-device-cant-reach-t3-connect";
    case "outdated":
      return "the-host-runs-an-older-t3-code";
    case "clock_skew":
      return "the-clock-is-off";
    case "session_load_failed":
      return "this-device-cant-reach-t3-connect";
    case "session_pending":
    case "signed_out":
    case "sign_in_missing":
    case "approval_pending":
    case "session_expired":
    case "session_revoked":
    case "missing_credential":
    case "dpop_proof_rejected":
    case "not_linked":
    case "tunnel_not_enabled":
      return "sign-in-account-or-link-problems";
    case "relay_error":
      return "t3-connect-returned-an-error";
    case "released":
    case "tunnel_down":
    case "tunnel_pending":
      return "the-hosts-tunnel-is-offline";
    case "server_error":
      return "t3-code-on-the-host-returned-an-error";
    case "origin_unreachable":
    case "invalid_response":
      return "the-tunnel-works-but-t3-code-does-not-answer";
    case "dns":
    case "tls":
    case "refused":
    case "timeout":
    case "unknown":
      return "the-t3-connect-address-does-not-resolve-or-answer";
    case null:
      break;
  }
  const onThisDevice =
    failure?.reason === "network" ||
    failure?.reason === "transport" ||
    failure?.reason === "timeout";
  switch (located.hop) {
    case "device":
      return "this-device-cant-reach-t3-connect";
    case "relay":
      return failure?.reason === "authentication"
        ? "sign-in-account-or-link-problems"
        : "this-device-cant-reach-t3-connect";
    case "tunnel":
      return onThisDevice ? "this-device-cant-reach-t3-connect" : "the-hosts-tunnel-is-offline";
    case "server":
      return failure?.reason === "authentication" || failure?.reason === "permission"
        ? "sign-in-account-or-link-problems"
        : "the-tunnel-works-but-t3-code-does-not-answer";
  }
}

const T3_CONNECT_NAME = "T4 Connect";

const HOP_ORDER = {
  relay: ["device", "relay", "tunnel", "server"],
  direct: ["device", "server"],
} as const;

function hopLabel(hop: ConnectionHop, host: string, resolve: M): string {
  switch (hop) {
    case "device":
      return resolve(msg("This device"));
    case "relay":
      return T3_CONNECT_NAME;
    case "tunnel":
      return resolve(msg`${{ host }} tunnel`);
    case "server":
      return resolve(msg`T4 Code on ${{ host }}`);
  }
}

/**
 * Turns a connection state into what failed, in order, and what to try. Returns
 * null when nothing has failed. Web and mobile render this same model.
 */
export function presentConnectionDiagnosis(
  input: ConnectionDiagnosisInput,
  resolve: M = mSource,
): ConnectionDiagnosis | null {
  const located = locate(input);
  if (located === null) return null;
  const host = input.hostLabel;
  const failure = input.state.lastFailure;
  // A direct route that did not answer, where every Tailscale route also failed.
  // A refusal from an earlier attempt says nothing once this device is offline.
  const refusal = located.hop === "server" ? failure?.tailnetRefusal : undefined;
  const tailnetRoutes =
    located.hop === "server" &&
    located.cause === null &&
    failure !== null &&
    failureDidNotAnswer(failure)
      ? failedTailnetRoutes(input.state.routes)
      : [];
  const tailnet = tailnetRoutes.length > 0;
  const local = input.localTailscale;
  const tailscaleOff = tailnet && localTailscaleDown(local?.state);
  const now = input.now ?? DateTime.toEpochMillis(DateTime.nowUnsafe());
  const relayPath =
    located.hop === "relay" ||
    located.hop === "tunnel" ||
    (failure === null && input.relayStatus?.status === "offline") ||
    (failure?.via ?? input.via) === "relay";
  const order: ReadonlyArray<ConnectionHop> = HOP_ORDER[relayPath ? "relay" : "direct"];
  const failedIndex = order.indexOf(tailscaleOff ? "device" : located.hop);
  const hops = order.map((hop, index): ConnectionDiagnosisHop => ({
    hop,
    label: hopLabel(hop, host, resolve),
    result:
      index === failedIndex
        ? "failed"
        : index < failedIndex && located.guessed !== true
          ? "ok"
          : "unchecked",
  }));

  // The relay health check only explains the state when no attempt has failed yet.
  const httpStatus = failure !== null ? failure.httpStatus : input.relayStatus?.endpointStatus;
  const facts: Array<readonly [string, string]> = [];
  const add = (label: string, value: string | number | null | undefined) => {
    if (value !== null && value !== undefined && value !== "") facts.push([label, String(value)]);
  };
  add(
    resolve(msg({ context: "diagnostics field label" })`Cause`),
    refusal ?? located.cause ?? failure?.reason,
  );
  add(resolve(msg("HTTP status")), httpStatus);
  add(
    resolve(msg({ context: "diagnostics field label" })`Attempts`),
    input.state.attempt > 0 ? input.state.attempt : null,
  );
  add(
    resolve(msg("Next retry")),
    input.state.retryAt === null
      ? null
      : DateTime.formatIso(DateTime.makeUnsafe(input.state.retryAt)),
  );
  add(
    resolve(msg({ context: "diagnostics field label" })`Route`),
    relayPath ? "T4 Connect" : resolve(msg({ context: "connection route" })`Direct`),
  );
  for (const route of tailnetRoutes) {
    add(resolve(msg("Failed route")), `Tailscale ${route.address ?? ""}`.trim());
  }
  if (tailnet) {
    add(resolve(msg("Tailscale on this device")), local?.state);
    if (local?.state === "running") {
      add(
        resolve(msg("Tailscale peer")),
        peerFact(routePeer(local.peers, tailnetRoutes), now, resolve),
      );
    }
    const hostTailscale = input.hostTailscale;
    if (hostTailscale != null) {
      add(
        resolve(msg("Tailscale on host")),
        `${hostTailscale.state}${asOf(hostTailscale.checkedAt, now, resolve)}`,
      );
    }
  }
  if (input.via !== "relay") add("T4 Connect", input.relayStatus?.status);
  add(resolve(msg("App version")), input.clientVersion);
  add(resolve(msg("Last known host version")), input.serverVersion);
  add(
    resolve(msg({ context: "diagnostics field label" })`Error`),
    refusal === undefined ? failure?.detail : undefined,
  );
  add(resolve(msg("Trace ID")), failure?.traceId);

  const verdict =
    refusal !== undefined
      ? tailnetRefusalVerdict(host, refusal, resolve)
      : tailnet
        ? tailnetVerdict(input, tailnetRoutes, now, resolve)
        : null;
  return {
    headline: verdict?.headline ?? headline(host, located, failure, resolve),
    retryAttempt:
      presentConnectionState(input.state).phase === "reconnecting" ? input.state.attempt : null,
    hops,
    steps: verdict?.steps ?? steps(host, located, failure, relayPath, resolve),
    facts,
    moreInfoUrl:
      tailnet || refusal !== undefined
        ? TAILSCALE_TROUBLESHOOTING_URL
        : relayPath ||
            located.cause === "session_pending" ||
            located.cause === "session_load_failed" ||
            located.cause === "signed_out" ||
            located.cause === "sign_in_missing"
          ? t3ConnectTroubleshootingUrl(helpSection(located, failure))
          : null,
    policySnippet: refusal === undefined ? null : (failure?.suggestedGrant ?? null),
  };
}

const HOP_MARK = { ok: "ok", failed: "FAILED", unchecked: "not checked" } as const;

/** One plain-text block for bug reports. */
export function connectionDiagnosisText(hostLabel: string, diagnosis: ConnectionDiagnosis): string {
  return [
    `T4 Code connection to ${hostLabel}: ${diagnosis.headline}`,
    "",
    ...diagnosis.hops.map((hop) => `${hop.label}: ${HOP_MARK[hop.result]}`),
    "",
    ...diagnosis.facts.map(([label, value]) => `${label}: ${value}`),
    ...(diagnosis.policySnippet
      ? ["", "Grant to add to your tailnet policy:", diagnosis.policySnippet]
      : []),
    ...(diagnosis.moreInfoUrl ? ["", `More info: ${diagnosis.moreInfoUrl}`] : []),
  ].join("\n");
}
