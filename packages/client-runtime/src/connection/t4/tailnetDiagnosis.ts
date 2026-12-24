import type { DesktopTailscalePeer } from "@t3tools/contracts/ipc";
import { formatRoughDuration, type ServerTailscaleIssueCause, type ServerTailscaleStatus, tailscaleIssueHeadline } from "@t3tools/contracts/server";
import type { TailscaleState } from "@t3tools/contracts/tailnet";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { ConnectionDiagnosisInput } from "../diagnosis.ts";
import {
  type ConnectionRouteOutcome,
  routeDidNotAnswer,
  type SupervisorConnectionState,
} from "../model.ts";

export const TAILSCALE_TROUBLESHOOTING_URL =
  "https://github.com/pingdotgg/t3code/blob/main/docs/user/remote-access.md#tailscale-troubleshooting";

const OFF_TAILNET_HINT = msg("Check that Tailscale is on for this device.");

/** Tailscale routes when every one of them failed to reach the host, else none. */
export function failedTailnetRoutes(
  routes: ReadonlyArray<ConnectionRouteOutcome>,
): ReadonlyArray<ConnectionRouteOutcome> {
  const tailnet = routes.filter((route) => route.kind === "tailnet");
  return tailnet.every(routeDidNotAnswer) ? tailnet : [];
}

/** True when every Tailscale route failed, so this device's own Tailscale is worth reading. */
export function everyTailnetRouteFailed(state: SupervisorConnectionState): boolean {
  return failedTailnetRoutes(state.routes).length > 0;
}

/** The latest outcome on one route, for a route list. */
export function routeOutcomeText(outcome: ConnectionRouteOutcome, resolve: M = mSource): string {
  if (outcome.result === "answered") {
    return resolve(msg({ context: "connection route check result" })`Answered`);
  }
  return routeDidNotAnswer(outcome)
    ? resolve(msg("Did not answer"))
    : resolve(msg({ context: "connection route check result" })`Failed`);
}

/**
 * A hint, not a verdict: every Tailscale route failed while another route
 * answered, so Tailscale may be off on this device. A host that is off fails
 * every route, so it gets no hint.
 */
export function offTailnetHint(
  state: SupervisorConnectionState,
  resolve: M = mSource,
): string | null {
  if (!everyTailnetRouteFailed(state)) return null;
  const otherAnswered = state.routes.some(
    (route) => route.kind !== "tailnet" && route.result === "answered",
  );
  return otherAnswered ? resolve(OFF_TAILNET_HINT) : null;
}

/** Local states that rule out every Tailscale route from this device. */
export function localTailscaleDown(
  state: TailscaleState | undefined,
): state is Exclude<TailscaleState, "running" | "unreadable"> {
  return state !== undefined && state !== "running" && state !== "unreadable";
}

/** Host issues that stop its Tailscale address from answering. */
const HOST_TAILSCALE_DOWN: ReadonlySet<ServerTailscaleIssueCause> = new Set([
  "not_running",
  "needs_login",
  "needs_machine_approval",
  "stopped",
  "key_expired",
]);

/** Also shown on a host's row; the rest only matter while setting up the host. */
const HOST_TAILSCALE_NOTICE: ReadonlySet<ServerTailscaleIssueCause> = new Set([
  ...HOST_TAILSCALE_DOWN,
  "key_expiring",
  "health_warning",
  "outdated",
  "no_ipv4",
  "userspace_networking",
]);

/** " (as of 2h ago)" for facts a minute old or more. */
export function asOf(checkedAt: string, now: number, resolve: M = mSource): string {
  const age = now - Date.parse(checkedAt);
  return age >= 60_000 ? resolve(msg` (as of ${{ duration: formatRoughDuration(age) }} ago)`) : "";
}

/** The host's Tailscale problem as one headline and its fix, from the facts it last reported. */
export function hostTailscaleNotice(
  hostLabel: string,
  status: ServerTailscaleStatus | null | undefined,
  now: number,
  causes: ReadonlySet<ServerTailscaleIssueCause> = HOST_TAILSCALE_NOTICE,
  resolve: M = mSource,
): { readonly headline: string; readonly fix: string } | null {
  const issue = status?.issues.find((candidate) => causes.has(candidate.cause));
  if (status == null || issue === undefined) return null;
  return {
    headline: `${tailscaleIssueHeadline(hostLabel, issue, status.keyExpiry, now)}${asOf(status.checkedAt, now, resolve)}`,
    fix: resolve(msg`On ${{ hostLabel }}: ${{ fix: issue.fix }}`),
  };
}

/**
 * The path to a peer, only while it is active. `relay` is the peer's home DERP
 * region even on a direct path, so it means DERP only without the others.
 */
function tailscalePeerPath(peer: DesktopTailscalePeer): string | null {
  if (!peer.active) return null;
  if (peer.curAddr !== null) return "direct";
  if (peer.peerRelay !== null) return "peer relay";
  return peer.relay !== null ? `DERP (${peer.relay})` : null;
}

// Peers list only IPv4 tailnet addresses, so an IPv6 route cannot be matched.
function routeHostname(address: string | null): string | null {
  if (address === null || !URL.canParse(address)) return null;
  const hostname = new URL(address).hostname.toLowerCase();
  return hostname.startsWith("[") ? null : hostname;
}

/**
 * The peer behind any of the failed routes, by tailnet address or MagicDNS
 * name. Undefined when no route has an address a peer could match.
 */
export function routePeer(
  peers: ReadonlyArray<DesktopTailscalePeer>,
  routes: ReadonlyArray<ConnectionRouteOutcome>,
): DesktopTailscalePeer | null | undefined {
  const hostnames = new Set(routes.flatMap((route) => routeHostname(route.address) ?? []));
  if (hostnames.size === 0) return undefined;
  return (
    peers.find((peer) => {
      const dnsName = peer.magicDnsName?.toLowerCase();
      return (
        peer.tailnetAddresses.some((address) => hostnames.has(address)) ||
        (dnsName !== undefined &&
          (hostnames.has(dnsName) || hostnames.has(dnsName.split(".")[0] ?? "")))
      );
    }) ?? null
  );
}

function lastSeen(peer: DesktopTailscalePeer, now: number, resolve: M = mSource): string | null {
  return peer.lastSeen === null
    ? null
    : resolve(
        msg`last seen ${{ duration: formatRoughDuration(now - Date.parse(peer.lastSeen)) }} ago`,
      );
}

export function peerFact(
  peer: DesktopTailscalePeer | null | undefined,
  now: number,
  resolve: M = mSource,
): string | null {
  if (peer === undefined) return null;
  if (peer === null) return resolve(msg("not on this device's tailnet"));
  const detail = peer.online ? tailscalePeerPath(peer) : lastSeen(peer, now, resolve);
  return [peer.online ? resolve(msg("online")) : resolve(msg("offline")), detail]
    .filter(Boolean)
    .join(", ");
}

interface TailnetVerdict {
  readonly headline: string;
  readonly steps: ReadonlyArray<string>;
}

/** Why every Tailscale route failed: this device, then the host's report, then the peer list. */
export function tailnetVerdict(
  input: ConnectionDiagnosisInput,
  routes: ReadonlyArray<ConnectionRouteOutcome>,
  now: number,
  resolve: M = mSource,
): TailnetVerdict {
  const host = input.hostLabel;
  const local = input.localTailscale;
  const awake = resolve(msg`Make sure ${{ host }} is awake and T4 Code is running on it.`);
  if (localTailscaleDown(local?.state)) {
    return {
      headline: tailscaleIssueHeadline("this device", { cause: local.state, fix: "" }, null, now),
      steps: [
        local.state === "needs_machine_approval"
          ? resolve(
              msg(
                "Approve this device at https://login.tailscale.com/admin/machines. T4 Code reconnects on its own.",
              ),
            )
          : resolve(
              msg("Turn on Tailscale on this device and sign in. T4 Code reconnects on its own."),
            ),
      ],
    };
  }
  const hostNotice = hostTailscaleNotice(
    host,
    input.hostTailscale,
    now,
    HOST_TAILSCALE_DOWN,
    resolve,
  );
  if (hostNotice !== null) return { headline: hostNotice.headline, steps: [hostNotice.fix] };

  const generic =
    input.relayStatus?.status === "online"
      ? resolve(msg`${{ host }} is online on T4 Connect, but its Tailscale address did not answer`)
      : resolve(msg`${{ host }} did not answer over Tailscale`);
  const peer = local?.state === "running" ? routePeer(local.peers, routes) : undefined;
  if (peer === undefined) {
    return {
      headline: generic,
      steps: [
        resolve(msg`Check that Tailscale is on and signed in on this device and on ${{ host }}.`),
        awake,
      ],
    };
  }
  if (peer === null) {
    return {
      headline: resolve(msg`${{ host }} is not on this device's tailnet`),
      steps: [resolve(msg`Sign in to the same tailnet on this device and on ${{ host }}.`), awake],
    };
  }
  // Online means connected to Tailscale's control plane, not reachable from here.
  if (!peer.online) {
    const seen = lastSeen(peer, now, resolve);
    return {
      headline:
        seen === null
          ? resolve(msg`${{ host }} is offline on your tailnet`)
          : resolve(msg`${{ host }} is offline on your tailnet (${{ seen }})`),
      steps: [resolve(msg`Make sure ${{ host }} is awake and Tailscale is on.`)],
    };
  }
  // A direct or peer-relay path means a handshake worked, so Tailscale reaches the host.
  const reached = peer.active && (peer.curAddr !== null || peer.peerRelay !== null);
  return {
    headline: reached ? resolve(msg`T4 Code on ${{ host }} did not answer`) : generic,
    steps: [awake, resolve(msg`Check that no firewall on ${{ host }} blocks its port.`)],
  };
}
