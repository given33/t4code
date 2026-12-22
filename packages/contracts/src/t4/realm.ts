import * as Schema from "effect/Schema";
import { repositoryIdentityKeysOf, type RepositoryIdentityMatchable } from "../environment.ts";
import type { PeerLinkTransport } from "../peerLink.ts";

export const T4ProjectRealm = Schema.Literals(["personal", "company", "local-only"]);
export type T4ProjectRealm = typeof T4ProjectRealm.Type;

export const DEFAULT_COMPANY_GIT_HOST_SUFFIXES = [
  "code.byted.org",
  "byted.org",
  "bytedance.com",
  "bytedance.net",
  "feishu.cn",
  "larksuite.com",
  "volces.com",
] as const;

export const PUBLIC_PERSONAL_GIT_HOST_SUFFIXES = [
  "github.com",
  "gitlab.com",
  "bitbucket.org",
  "codeberg.org",
  "sr.ht",
  "dev.azure.com",
  "visualstudio.com",
] as const;

export type RepositoryRealmInspectable = RepositoryIdentityMatchable & {
  readonly locator?: { readonly remoteUrl?: string | undefined } | undefined;
  readonly origin?:
    | { readonly canonicalKey: string; readonly remoteUrl?: string | undefined }
    | undefined;
};

function stripPortAndNormalizeHost(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  // Bracketed IPv6 host `[::1]:3000` or `[::1]`
  if (trimmed.startsWith("[")) {
    const closeIndex = trimmed.indexOf("]");
    return closeIndex > 1 ? trimmed.slice(1, closeIndex) : null;
  }
  const colonIndex = trimmed.indexOf(":");
  const hostname = (colonIndex === -1 ? trimmed : trimmed.slice(0, colonIndex)).replace(/\.+$/, "");
  return hostname.length > 0 ? hostname : null;
}

function parseRemoteUrlHostname(remoteUrl: string | undefined): string | null {
  if (!remoteUrl) return null;
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    const parsed = URL.parse(trimmed);
    return parsed ? stripPortAndNormalizeHost(parsed.hostname) : null;
  }
  // SCP-style `git@code.byted.org:owner/repo.git`
  const colonIndex = trimmed.indexOf(":");
  const slashIndex = trimmed.search(/[\\/]/);
  if (colonIndex > 0 && (slashIndex === -1 || colonIndex < slashIndex)) {
    const hostPart = trimmed.slice(0, colonIndex);
    const atIndex = hostPart.lastIndexOf("@");
    return stripPortAndNormalizeHost(atIndex === -1 ? hostPart : hostPart.slice(atIndex + 1));
  }
  return null;
}

function matchesDomainSuffix(hostname: string, domain: string): boolean {
  const normalizedDomain = stripPortAndNormalizeHost(domain);
  if (!normalizedDomain) return false;
  return hostname === normalizedDomain || hostname.endsWith(`.${normalizedDomain}`);
}

export function isCompanyGitHost(
  hostOrHostname: string,
  extraCompanyHosts?: ReadonlyArray<string>,
): boolean {
  const hostname = stripPortAndNormalizeHost(hostOrHostname);
  if (!hostname) return false;
  const suffixes =
    extraCompanyHosts && extraCompanyHosts.length > 0
      ? [...DEFAULT_COMPANY_GIT_HOST_SUFFIXES, ...extraCompanyHosts]
      : DEFAULT_COMPANY_GIT_HOST_SUFFIXES;
  return suffixes.some((suffix) => matchesDomainSuffix(hostname, suffix));
}

export function isPublicPersonalGitHost(hostOrHostname: string): boolean {
  const hostname = stripPortAndNormalizeHost(hostOrHostname);
  if (!hostname) return false;
  return PUBLIC_PERSONAL_GIT_HOST_SUFFIXES.some((suffix) => matchesDomainSuffix(hostname, suffix));
}

export function extractRepositoryHosts(
  identity: RepositoryRealmInspectable | null | undefined,
): ReadonlyArray<string> {
  if (!identity) return [];
  const hosts = new Set<string>();
  for (const key of repositoryIdentityKeysOf(identity)) {
    const firstSegment = key.split("/")[0];
    const normalized = firstSegment ? stripPortAndNormalizeHost(firstSegment) : null;
    if (normalized) hosts.add(normalized);
  }
  for (const url of [identity.locator?.remoteUrl, identity.origin?.remoteUrl]) {
    const parsed = parseRemoteUrlHostname(url);
    if (parsed) hosts.add(parsed);
  }
  return [...hosts];
}

export function classifyIdentitiesRealm(
  identities: ReadonlyArray<RepositoryRealmInspectable | null | undefined>,
  options?: {
    readonly hasUnavailable?: boolean | undefined;
    readonly extraCompanyHosts?: ReadonlyArray<string> | undefined;
  },
): T4ProjectRealm {
  const hosts = new Set<string>();
  for (const identity of identities) {
    for (const host of extractRepositoryHosts(identity)) {
      hosts.add(host);
    }
  }
  for (const host of hosts) {
    if (isCompanyGitHost(host, options?.extraCompanyHosts)) {
      return "company";
    }
  }
  if (options?.hasUnavailable === true) {
    return "company";
  }
  if (hosts.size === 0) {
    return "local-only";
  }
  for (const host of hosts) {
    if (!isPublicPersonalGitHost(host)) {
      return "local-only";
    }
  }
  return "personal";
}

export function isDirectPeerTransport(
  transport: PeerLinkTransport | string | null | undefined,
): boolean {
  return (
    transport === "tailscale-direct" ||
    transport === "tailscale-relay" ||
    transport === "tailscale" ||
    transport === "lan" ||
    transport === "loopback"
  );
}
