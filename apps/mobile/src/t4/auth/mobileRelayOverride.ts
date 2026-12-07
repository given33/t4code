import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import { normalizeRelayOrigin, type RelayAuthMode } from "@t3tools/shared/t4RelayAuth";

const CUSTOM_RELAY_URL_KEY = "t4_custom_relay_url_v1";
const AUTH_MODE_KEY_PREFIX = "t4_relay_auth_mode_v1_";

interface SyncSecureStore {
  readonly getItem?: (key: string) => string | null;
  readonly setItemAsync?: (key: string, value: string) => Promise<void>;
  readonly deleteItemAsync?: (key: string) => Promise<void>;
}

function getSecureStore(): SyncSecureStore | null {
  // React Native / Expo always defines global `__DEV__`; Node unit tests do not,
  // avoiding `expo` runtime side-effects when `publicConfig.ts` is imported in unit tests.
  if (typeof globalThis === "undefined" || !("__DEV__" in globalThis)) {
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- guarded native-only lazy import
    return require("expo-secure-store") as SyncSecureStore;
  } catch {
    return null;
  }
}

export function secureStoreSlug(origin: string): string {
  // SecureStore keys allow [A-Za-z0-9._-]; sanitize origin deterministically.
  return origin.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 120);
}

export function readMobileCustomRelayUrlOverride(): string | null {
  try {
    const store = getSecureStore();
    if (typeof store?.getItem !== "function") return null;
    const raw = store.getItem(CUSTOM_RELAY_URL_KEY);
    return raw ? normalizeSecureRelayUrl(raw) : null;
  } catch {
    return null;
  }
}

export async function writeMobileCustomRelayUrlOverride(relayUrl: string | null): Promise<void> {
  const store = getSecureStore();
  if (!store) return;
  const normalized = relayUrl ? normalizeSecureRelayUrl(relayUrl) : null;
  if (normalized === null) {
    await store.deleteItemAsync?.(CUSTOM_RELAY_URL_KEY).catch(() => undefined);
    return;
  }
  await store.setItemAsync?.(CUSTOM_RELAY_URL_KEY, normalized);
}

export function readMobileCachedRelayAuthMode(
  relayUrl: string | null | undefined,
): RelayAuthMode | null {
  if (!relayUrl) return null;
  const origin = normalizeRelayOrigin(relayUrl);
  if (!origin) return null;
  try {
    const store = getSecureStore();
    if (typeof store?.getItem !== "function") return null;
    const raw = store.getItem(`${AUTH_MODE_KEY_PREFIX}${secureStoreSlug(origin)}`);
    return raw === "relay-google" || raw === "clerk" ? raw : null;
  } catch {
    return null;
  }
}

export async function writeMobileCachedRelayAuthMode(
  relayUrl: string | null | undefined,
  mode: RelayAuthMode | null,
): Promise<void> {
  if (!relayUrl) return;
  const store = getSecureStore();
  if (!store) return;
  const origin = normalizeRelayOrigin(relayUrl);
  if (!origin) return;
  const key = `${AUTH_MODE_KEY_PREFIX}${secureStoreSlug(origin)}`;
  if (mode === null) {
    await store.deleteItemAsync?.(key).catch(() => undefined);
    return;
  }
  await store.setItemAsync?.(key, mode);
}
