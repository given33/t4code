import Constants from "expo-constants";
import { resolveRelayAuthMode } from "@t3tools/client-runtime/t4/auth";
import { relayClerkTokenOptions } from "@t3tools/shared/relayAuth";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import type { RelayAuthMode } from "@t3tools/shared/t4RelayAuth";
import * as Schema from "effect/Schema";

import {
  readMobileCachedRelayAuthMode,
  readMobileCustomRelayUrlOverride,
} from "../../t4/auth/mobileRelayOverride";

export class CloudPublicConfigMissingError extends Schema.TaggedError<CloudPublicConfigMissingError>()(
  "CloudPublicConfigMissingError",
  {
    key: Schema.Literal("T3CODE_CLERK_JWT_TEMPLATE"),
  },
) {
  override get message(): string {
    return `${this.key} is not configured.`;
  }
}

export interface CloudPublicConfig {
  readonly clerk: {
    readonly publishableKey: string | null;
    readonly jwtTemplate: string | null;
  };
  readonly relay: {
    readonly url: string | null;
  };
  readonly observability: {
    readonly tracesUrl: string | null;
    readonly tracesDataset: string | null;
    readonly tracesToken: string | null;
  };
}

type UntrustedSection<T> = {
  readonly [Key in keyof T]?: unknown;
};

type ExpoExtra =
  | {
      readonly [Section in keyof CloudPublicConfig]?: UntrustedSection<CloudPublicConfig[Section]>;
    }
  | undefined;

function trimNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const DEFAULT_CLERK_JWT_TEMPLATE = "t3-relay";

export function resolveCloudPublicConfig(extra?: ExpoExtra) {
  const effectiveExtra = extra ?? (Constants.expoConfig?.extra as ExpoExtra);
  const customRelayUrl = extra === undefined ? readMobileCustomRelayUrlOverride() : null;
  const publishableKey = customRelayUrl
    ? null
    : trimNonEmpty(effectiveExtra?.clerk?.publishableKey);
  const relayUrl =
    customRelayUrl ?? normalizeSecureRelayUrl(trimNonEmpty(effectiveExtra?.relay?.url) ?? "");
  const jwtTemplate =
    trimNonEmpty(effectiveExtra?.clerk?.jwtTemplate) ??
    (publishableKey && relayUrl ? DEFAULT_CLERK_JWT_TEMPLATE : null);
  return {
    clerk: {
      publishableKey,
      jwtTemplate,
    },
    relay: {
      url: relayUrl,
    },
    observability: {
      tracesUrl: null,
      tracesDataset: null,
      tracesToken: null,
    },
  } satisfies CloudPublicConfig;
}

export function resolveMobileCloudAuthMode(extra?: ExpoExtra): RelayAuthMode | null {
  const config = resolveCloudPublicConfig(extra);
  const cachedMode = extra === undefined ? readMobileCachedRelayAuthMode(config.relay.url) : null;
  return resolveRelayAuthMode({
    relayUrl: config.relay.url,
    clerkPublishableKey: config.clerk.publishableKey,
    cachedMode,
  });
}

export function hasCloudPublicConfig(): boolean {
  const config = resolveCloudPublicConfig();
  if (!config.relay.url) return false;
  if (resolveMobileCloudAuthMode() === "relay-google") return true;
  return Boolean(config.clerk.publishableKey && config.clerk.jwtTemplate);
}

type Configured<T> = {
  readonly [Key in keyof T]: NonNullable<T[Key]>;
};

type TracingPublicConfig = Omit<CloudPublicConfig, "observability"> & {
  readonly observability: Configured<CloudPublicConfig["observability"]>;
};

export function hasTracingPublicConfig(
  _config: CloudPublicConfig = resolveCloudPublicConfig(),
): _config is TracingPublicConfig {
  return false;
}

export function resolveRelayClerkTokenOptions() {
  if (resolveMobileCloudAuthMode() === "relay-google") {
    return undefined;
  }
  const { jwtTemplate } = resolveCloudPublicConfig().clerk;
  if (!jwtTemplate) {
    throw new CloudPublicConfigMissingError({ key: "T3CODE_CLERK_JWT_TEMPLATE" });
  }
  return relayClerkTokenOptions(jwtTemplate);
}
