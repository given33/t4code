import {
  ClientConnectionMethod,
  ClientDeviceType,
  ClientOs,
  ClientSurface,
} from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import { requestUrl } from "../../requestUrl.ts";

const isClientSurface = Schema.is(ClientSurface);
const isClientConnectionMethod = Schema.is(ClientConnectionMethod);
const isClientDeviceType = Schema.is(ClientDeviceType);
const isClientOs = Schema.is(ClientOs);
const MAX_HOST_HEADER_LENGTH = 255;
const MAX_SERVER_LABEL_LENGTH = 64;
const SAFE_HOST_HEADER = /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9._-]+)(?::\d{1,5})?$/;
const LOOPBACK_HOSTNAME = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
const DIRECT_REMOTE_HOSTNAME =
  /^(?:10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}|\[(?:fd[0-9a-f]{2}|fe80):[^\]]+\]|(?:[a-zA-Z0-9-]+\.)+(?:ts\.net|local))$/i;
const CLIENT_SURFACE_LABELS = {
  desktop: "T4 Code desktop",
  web: "a web browser",
  mobile: "T4 Code mobile",
  cli: "T4 Code CLI",
} as const;

export interface ClientSentFrom {
  readonly surface?: ClientSurface;
  readonly os?: Exclude<ClientOs, "unknown">;
  readonly deviceType?: Exclude<ClientDeviceType, "unknown">;
  readonly connectionMethod?: Exclude<ClientConnectionMethod, "unknown">;
  readonly host?: string;
}

/**
 * Extracts connection metadata from a WebSocket upgrade request. Uses `Host`
 * rather than peer IP because Tailscale Serve and the Vite dev proxy keep
 * `Host` while connecting on loopback.
 */
export function readClientSentFrom(
  request: HttpServerRequest.HttpServerRequest,
): ClientSentFrom | undefined {
  const url = requestUrl(request);
  const params = Option.isSome(url) ? url.value.searchParams : new URLSearchParams();
  const surface = params.get("clientSurface");
  const os = params.get("clientOs");
  const deviceType = params.get("clientDeviceType");
  const connectionMethod = params.get("connectionMethod");
  const rawHost = request.headers["host"]?.trim() ?? "";
  const host =
    rawHost !== "" && rawHost.length <= MAX_HOST_HEADER_LENGTH && SAFE_HOST_HEADER.test(rawHost)
      ? rawHost
      : undefined;
  const info: ClientSentFrom = {
    ...(isClientSurface(surface) ? { surface } : {}),
    ...(isClientOs(os) && os !== "unknown" ? { os } : {}),
    ...(isClientDeviceType(deviceType) && deviceType !== "unknown" ? { deviceType } : {}),
    ...(isClientConnectionMethod(connectionMethod) && connectionMethod !== "unknown"
      ? { connectionMethod }
      : {}),
    ...(host === undefined ? {} : { host }),
  };
  return Object.keys(info).length === 0 ? undefined : info;
}

function sanitizeServerLabel(label: string | undefined): string {
  if (label === undefined) return "";
  const cleaned = label
    .replaceAll(/[\p{Cc}\p{Zl}\p{Zp}[\]]/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
  return cleaned.length > MAX_SERVER_LABEL_LENGTH
    ? `${cleaned.slice(0, MAX_SERVER_LABEL_LENGTH - 1).trimEnd()}…`
    : cleaned;
}

export function formatClientSentFrom(
  client: ClientSentFrom,
  serverLabel?: string,
): string | undefined {
  const label = sanitizeServerLabel(serverLabel);
  if (
    client.surface === undefined &&
    client.connectionMethod === undefined &&
    client.host === undefined &&
    label === ""
  ) {
    return undefined;
  }
  const surface =
    client.surface === undefined ? "a T4 Code client" : CLIENT_SURFACE_LABELS[client.surface];
  const os = client.os === undefined || client.os === "other" ? "" : ` on ${client.os}`;
  const device =
    client.deviceType === "phone" || client.deviceType === "tablet"
      ? ` (${client.deviceType})`
      : "";
  const machine = label === "" ? "this machine" : `this machine (${label})`;
  const origin = `${surface}${os}${device}`;
  // Relay and SSH tunnels reach the server on loopback, so their route outranks `Host`.
  if (client.connectionMethod === "relay") {
    return `I'm messaging you remotely from ${origin} to ${machine} via T4 Connect, so localhost URLs won't work for me.`;
  }
  if (client.connectionMethod === "ssh") {
    return `I'm messaging you remotely from ${origin} to ${machine} via an SSH tunnel, so localhost URLs won't work for me.`;
  }
  if (client.host !== undefined) {
    const hostname = client.host.startsWith("[")
      ? client.host.slice(0, client.host.indexOf("]") + 1)
      : client.host.replace(/:\d+$/, "");
    if (LOOPBACK_HOSTNAME.test(hostname)) {
      return `I'm messaging you from ${origin} on ${machine}, so localhost URLs work fine.`;
    }
    if (DIRECT_REMOTE_HOSTNAME.test(hostname)) {
      return `I'm messaging you remotely from ${origin} to ${machine} at ${client.host}; please use ${hostname} instead of localhost in URLs for me.`;
    }
    return `I'm messaging you remotely from ${origin} to ${machine} via ${client.host}, so localhost URLs won't work for me.`;
  }
  return `I'm messaging you from ${origin} to ${machine}.`;
}
