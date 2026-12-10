import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import { normalizeRelayOrigin, type RelayAuthMode } from "@t3tools/shared/t4RelayAuth";

const CUSTOM_RELAY_URL_KEY = "t4_custom_relay_url_v1";
const AUTH_MODE_KEY_PREFIX = "t4_relay_auth_mode_v1_";

interface SyncSecureStore {
  readonly AFTER_FIRST_UNLOCK?: number;
  readonly getItem?: (
    key: string,
    options?: { readonly keychainAccessible?: number },
  ) => string | null;
  readonly setItem?: (
    key: string,
    value: string,
    options?: { readonly keychainAccessible?: number },
  ) => void;
  readonly setItemAsync?: (
    key: string,
    value: string,
    options?: { readonly keychainAccessible?: number },
  ) => Promise<void>;
  readonly deleteItemAsync?: (
    key: string,
    options?: { readonly keychainAccessible?: number },
  ) => Promise<void>;
}

const migratedKeys = new Set<string>();

function keychainOptions(
  store: SyncSecureStore,
): { readonly keychainAccessible: number } | undefined {
  return typeof store.AFTER_FIRST_UNLOCK === "number"
    ? { keychainAccessible: store.AFTER_FIRST_UNLOCK }
    : undefined;
}

// Re-saves legacy WHEN_UNLOCKED entries once per process so background/lock-screen wakeups can read them.
function migrateKeyToAfterFirstUnlock(store: SyncSecureStore, key: string, value: string): void {
  if (migratedKeys.has(key)) return;
  const opts = keychainOptions(store);
  if (!opts) return;
  if (typeof store.setItem === "function") {
    try {
      store.setItem(key, value, opts);
      migratedKeys.add(key);
    } catch {
      // Leave unmigrated so a later unlocked read retries.
    }
    return;
  }
  if (typeof store.setItemAsync !== "function") return;
  migratedKeys.add(key);
  void store.setItemAsync(key, value, opts).catch(() => {
    migratedKeys.delete(key);
  });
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
    const raw = store.getItem(CUSTOM_RELAY_URL_KEY, keychainOptions(store));
    if (raw) migrateKeyToAfterFirstUnlock(store, CUSTOM_RELAY_URL_KEY, raw);
    return raw ? normalizeSecureRelayUrl(raw) : null;
  } catch {
    return null;
  }
}

export async function writeMobileCustomRelayUrlOverride(relayUrl: string | null): Promise<void> {
  const store = getSecureStore();
  if (!store) return;
  const opts = keychainOptions(store);
  const normalized = relayUrl ? normalizeSecureRelayUrl(relayUrl) : null;
  if (normalized === null) {
    migratedKeys.delete(CUSTOM_RELAY_URL_KEY);
    await store.deleteItemAsync?.(CUSTOM_RELAY_URL_KEY, opts).catch(() => undefined);
    return;
  }
  migratedKeys.add(CUSTOM_RELAY_URL_KEY);
  await store.setItemAsync?.(CUSTOM_RELAY_URL_KEY, normalized, opts);
}

export function readMobileCachedRelayAuthMode(
  relayUrl: string | null | undefined,
): RelayAuthMode | null {
  if (!relayUrl) return null;
  const origin = normalizeRelayOrigin(relayUrl);
  if (!origin) return null;
  const key = `${AUTH_MODE_KEY_PREFIX}${secureStoreSlug(origin)}`;
  try {
    const store = getSecureStore();
    if (typeof store?.getItem !== "function") return null;
    const raw = store.getItem(key, keychainOptions(store));
    if (raw === "relay-google" || raw === "clerk") {
      migrateKeyToAfterFirstUnlock(store, key, raw);
      return raw;
    }
    return null;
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
  const opts = keychainOptions(store);
  if (mode === null) {
    migratedKeys.delete(key);
    await store.deleteItemAsync?.(key, opts).catch(() => undefined);
    return;
  }
  migratedKeys.add(key);
  await store.setItemAsync?.(key, mode, opts);
}
