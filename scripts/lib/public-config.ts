// oxlint-disable effecttsgo/node-builtin-import -- Build bootstrap reads optional root env files before an Effect runtime exists.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

export interface T3CodePublicConfig {
  readonly clerkPublishableKey: string | undefined;
  readonly clerkJwtTemplate: string | undefined;
  readonly clerkCliOAuthClientId: string | undefined;
  readonly relayUrl: string | undefined;
  readonly mobileOtlpTracesUrl: string | undefined;
  readonly mobileOtlpTracesDataset: string | undefined;
  readonly mobileOtlpTracesToken: string | undefined;
  readonly relayClientOtlpTracesUrl: string | undefined;
  readonly relayClientOtlpTracesDataset: string | undefined;
  readonly relayClientOtlpTracesToken: string | undefined;
}

type Environment = Readonly<Record<string, string | undefined>>;

const REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(import.meta.url), "../../..");

const CLERK_ENV_KEYS = [
  "T3CODE_CLERK_PUBLISHABLE_KEY",
  "VITE_CLERK_PUBLISHABLE_KEY",
  "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "T3CODE_CLERK_JWT_TEMPLATE",
  "VITE_CLERK_JWT_TEMPLATE",
  "EXPO_PUBLIC_CLERK_JWT_TEMPLATE",
  "T3CODE_CLERK_CLI_OAUTH_CLIENT_ID",
  "VITE_CLERK_CLI_OAUTH_CLIENT_ID",
] as const;

function isClerkDisabled(sources: readonly Environment[]): boolean {
  const value = firstNonEmpty(sources, "T4_AUTH_DISABLE_CLERK")?.toLowerCase();
  return value === "1" || value === "true";
}

export function loadRepoEnv({
  baseEnv = process.env,
  repoRoot = REPO_ROOT,
}: {
  readonly baseEnv?: Environment;
  readonly repoRoot?: string;
} = {}): Record<string, string | undefined> {
  const rootEnv = readEnvFile(NodePath.join(repoRoot, ".env"));
  const localEnv = readEnvFile(NodePath.join(repoRoot, ".env.local"));
  const sources = [baseEnv, localEnv, rootEnv] as const;
  const clerkDisabled = isClerkDisabled(sources);
  const config = resolvePublicConfig(sources, clerkDisabled);

  return {
    ...rootEnv,
    ...localEnv,
    ...baseEnv,
    ...(clerkDisabled ? Object.fromEntries(CLERK_ENV_KEYS.map((key) => [key, ""] as const)) : {}),
    ...(config.clerkPublishableKey
      ? {
          T3CODE_CLERK_PUBLISHABLE_KEY: config.clerkPublishableKey,
          VITE_CLERK_PUBLISHABLE_KEY: config.clerkPublishableKey,
          EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: config.clerkPublishableKey,
        }
      : {}),
    ...(config.clerkJwtTemplate
      ? {
          T3CODE_CLERK_JWT_TEMPLATE: config.clerkJwtTemplate,
          VITE_CLERK_JWT_TEMPLATE: config.clerkJwtTemplate,
          EXPO_PUBLIC_CLERK_JWT_TEMPLATE: config.clerkJwtTemplate,
        }
      : {}),
    ...(config.clerkCliOAuthClientId
      ? {
          T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: config.clerkCliOAuthClientId,
          VITE_CLERK_CLI_OAUTH_CLIENT_ID: config.clerkCliOAuthClientId,
        }
      : {}),
    ...(config.relayUrl
      ? {
          T3CODE_RELAY_URL: config.relayUrl,
          VITE_T3CODE_RELAY_URL: config.relayUrl,
        }
      : {}),
  };
}

function resolvePublicConfig(
  sources: readonly Environment[],
  clerkDisabled: boolean,
): T3CodePublicConfig {
  return {
    clerkPublishableKey: clerkDisabled
      ? undefined
      : firstNonEmpty(
          sources,
          "T3CODE_CLERK_PUBLISHABLE_KEY",
          "VITE_CLERK_PUBLISHABLE_KEY",
          "EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY",
        ),
    clerkJwtTemplate: clerkDisabled
      ? undefined
      : firstNonEmpty(
          sources,
          "T3CODE_CLERK_JWT_TEMPLATE",
          "VITE_CLERK_JWT_TEMPLATE",
          "EXPO_PUBLIC_CLERK_JWT_TEMPLATE",
        ),
    clerkCliOAuthClientId: clerkDisabled
      ? undefined
      : firstNonEmpty(
          sources,
          "T3CODE_CLERK_CLI_OAUTH_CLIENT_ID",
          "VITE_CLERK_CLI_OAUTH_CLIENT_ID",
        ),
    relayUrl: firstNonEmpty(sources, "T3CODE_RELAY_URL", "VITE_T3CODE_RELAY_URL"),
    mobileOtlpTracesUrl: undefined,
    mobileOtlpTracesDataset: undefined,
    mobileOtlpTracesToken: undefined,
    relayClientOtlpTracesUrl: undefined,
    relayClientOtlpTracesDataset: undefined,
    relayClientOtlpTracesToken: undefined,
  };
}

function firstNonEmpty(sources: readonly Environment[], ...names: readonly string[]) {
  for (const source of sources) {
    for (const name of names) {
      const value = source[name]?.trim();
      if (value) {
        return value;
      }
    }
  }
  return undefined;
}

function readEnvFile(path: string): Record<string, string | undefined> {
  return NodeFS.existsSync(path) ? NodeUtil.parseEnv(NodeFS.readFileSync(path, "utf8")) : {};
}
