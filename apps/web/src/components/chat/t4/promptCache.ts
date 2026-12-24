import type { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";

// Only a provider-reported expiry or TTL can say the cache is gone; without one it may hold.
export function isPromptCacheExpired(
  usage:
    | Pick<
        OrchestrationV2ProviderTurnTokenUsage,
        "promptCacheExpiresAt" | "promptCacheTtlMs" | "updatedAt"
      >
    | null
    | undefined,
  nowMinute: string,
): boolean {
  if (!usage) return false;
  const expiresAt = usage.promptCacheExpiresAt
    ? Date.parse(usage.promptCacheExpiresAt)
    : usage.promptCacheTtlMs
      ? Date.parse(usage.updatedAt) + usage.promptCacheTtlMs
      : null;
  return (
    expiresAt !== null &&
    Number.isFinite(expiresAt) &&
    Date.parse(`${nowMinute}:00.000Z`) >= expiresAt
  );
}
