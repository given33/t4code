import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "../baseSchemas.ts";

/**
 * Stable per-host key for a remembered secret.
 * Canonical keys (e.g. `host:sudo`) unify equivalent prompts across languages/agents;
 * other reusable single-value requests fall back to `label:<slug>`.
 */
export const RememberedSecretKey = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[a-z0-9:_-]{1,128}$/)),
  Schema.brand("RememberedSecretKey"),
);
export type RememberedSecretKey = typeof RememberedSecretKey.Type;

export const RememberedSecretSummary = Schema.Struct({
  key: RememberedSecretKey,
  label: TrimmedNonEmptyString,
  updatedAt: IsoDateTime,
});
export type RememberedSecretSummary = typeof RememberedSecretSummary.Type;

export const ListRememberedSecretsInput = Schema.Struct({});
export type ListRememberedSecretsInput = typeof ListRememberedSecretsInput.Type;

export const ListRememberedSecretsResult = Schema.Struct({
  secrets: Schema.Array(RememberedSecretSummary),
});
export type ListRememberedSecretsResult = typeof ListRememberedSecretsResult.Type;

export const ForgetRememberedSecretInput = Schema.Struct({
  key: RememberedSecretKey,
});
export type ForgetRememberedSecretInput = typeof ForgetRememberedSecretInput.Type;

export const ForgetRememberedSecretResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type ForgetRememberedSecretResult = typeof ForgetRememberedSecretResult.Type;

export const HOST_SUDO_REMEMBERED_KEY = RememberedSecretKey.make("host:sudo");

const SUDO_PROMPT_PATTERN =
  /\bsudo\b|管理员密码|root\s*密码|开机密码|锁屏密码|系统密码|admin(?:istrator)?\s+password|system\s+password|macos\s+password/iu;

const ONE_TIME_SECRET_PATTERN =
  /\botp\b|\b2fa\b|\bmfa\b|\btotp\b|验证码|动态码|一次性|配对码|pairing\s*code|verification\s*code|one[- ]time|auth(?:entication)?\s*code/iu;

export interface RememberedSecretCandidate {
  readonly key: RememberedSecretKey;
  readonly displayLabel: string;
  readonly isHostSudo: boolean;
  /** Default checkbox state: true for reusable host sudo passwords, false for one-time codes. */
  readonly defaultRemember: boolean;
}

function stableSlug(text: string): string {
  const normalized = text
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  if (normalized.length > 0) {
    return normalized.slice(0, 96);
  }
  // Non-ASCII labels (e.g. pure Chinese) fall back to deterministic hex of UTF-16 code units.
  let hash = 2166136261;
  for (const ch of text.trim().toLowerCase()) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return `u${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

/**
 * Maps a single-value secret request to a stable remembered-secret candidate on the host.
 * Returns null for multi-field forms so complex login cards stay explicit.
 */
export function resolveRememberedSecretCandidate(item: {
  readonly label: string;
  readonly reason?: string | undefined;
  readonly fields?: ReadonlyArray<unknown> | undefined;
}): RememberedSecretCandidate | null {
  if (item.fields !== undefined) return null;
  const label = item.label.trim();
  if (label.length === 0) return null;
  const combined = `${label}\n${item.reason ?? ""}`;

  if (ONE_TIME_SECRET_PATTERN.test(combined)) {
    return {
      key: RememberedSecretKey.make(`label:${stableSlug(label)}`),
      displayLabel: label,
      isHostSudo: false,
      defaultRemember: false,
    };
  }

  if (SUDO_PROMPT_PATTERN.test(combined)) {
    return {
      key: HOST_SUDO_REMEMBERED_KEY,
      displayLabel: label,
      isHostSudo: true,
      defaultRemember: true,
    };
  }

  return {
    key: RememberedSecretKey.make(`label:${stableSlug(label)}`),
    displayLabel: label,
    isHostSudo: false,
    defaultRemember: true,
  };
}
