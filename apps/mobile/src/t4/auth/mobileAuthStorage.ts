import { getMessages, msg } from "gt-react-native";
import type {
  PersistedT4RelaySession,
  T4RelayAuthClient,
  T4RelayAuthStorage,
} from "@t3tools/client-runtime/t4/auth";
import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";

import {
  readMobileCachedRelayAuthMode,
  readMobileCustomRelayUrlOverride,
  secureStoreSlug,
  writeMobileCachedRelayAuthMode,
  writeMobileCustomRelayUrlOverride,
} from "./mobileRelayOverride";

export {
  readMobileCachedRelayAuthMode,
  readMobileCustomRelayUrlOverride,
  writeMobileCachedRelayAuthMode,
  writeMobileCustomRelayUrlOverride,
};

const SESSION_KEY_PREFIX = "t4_relay_session_v1_";

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]! +
      BASE64URL_ALPHABET[n & 63]!;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i]! << 16;
    out += BASE64URL_ALPHABET[(n >>> 18) & 63]! + BASE64URL_ALPHABET[(n >>> 12) & 63]!;
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]!;
  }
  return out;
}

function parseCallbackQueryParams(rawUrl: string): Record<string, string> | null {
  const qIndex = rawUrl.indexOf("?");
  if (qIndex < 0) return {};
  const hashIndex = rawUrl.indexOf("#", qIndex);
  const query = hashIndex >= 0 ? rawUrl.slice(qIndex + 1, hashIndex) : rawUrl.slice(qIndex + 1);
  const params: Record<string, string> = {};
  for (const part of query.split("&")) {
    if (!part) continue;
    const eqIndex = part.indexOf("=");
    const rawKey = eqIndex >= 0 ? part.slice(0, eqIndex) : part;
    const rawValue = eqIndex >= 0 ? part.slice(eqIndex + 1) : "";
    try {
      const key = decodeURIComponent(rawKey.replace(/\+/gu, " "));
      const value = decodeURIComponent(rawValue.replace(/\+/gu, " "));
      params[key] = value;
    } catch {
      return null;
    }
  }
  return params;
}

function getMobileCallbackScheme(): string {
  const raw = Constants.expoConfig?.scheme;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  if (Array.isArray(raw) && typeof raw[0] === "string" && raw[0].trim().length > 0) {
    return raw[0].trim();
  }
  return "t4code";
}

export function getMobileAuthRedirectUri(): string {
  return `${getMobileCallbackScheme()}://auth/callback`;
}

const SESSION_STORAGE_OPTIONS: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
};

export function createMobileRelayAuthStorage(): T4RelayAuthStorage {
  const migratedSessionKeys = new Set<string>();
  return {
    async readSession(relayOrigin) {
      const key = `${SESSION_KEY_PREFIX}${secureStoreSlug(relayOrigin)}`;
      // Let iOS Keychain access errors (e.g. locked-device background wakeup) propagate
      // so T4RelayAuthClient enters retryable "error" instead of confirming "signed-out".
      const raw = await SecureStore.getItemAsync(key, SESSION_STORAGE_OPTIONS);
      if (!raw) return null;
      let parsed: PersistedT4RelaySession;
      try {
        parsed = JSON.parse(raw) as PersistedT4RelaySession;
      } catch {
        return null;
      }
      if (!parsed || typeof parsed.refreshToken !== "string") return null;
      if (!migratedSessionKeys.has(key)) {
        migratedSessionKeys.add(key);
        // Await migration before returning so a subsequent refresh rotation cannot race with it.
        await SecureStore.setItemAsync(key, raw, SESSION_STORAGE_OPTIONS).catch(() => {
          migratedSessionKeys.delete(key);
        });
      }
      return parsed;
    },
    async writeSession(relayOrigin, session) {
      const key = `${SESSION_KEY_PREFIX}${secureStoreSlug(relayOrigin)}`;
      if (session === null) {
        migratedSessionKeys.delete(key);
        await SecureStore.deleteItemAsync(key, SESSION_STORAGE_OPTIONS).catch(() => undefined);
        return;
      }
      migratedSessionKeys.add(key);
      await SecureStore.setItemAsync(key, JSON.stringify(session), SESSION_STORAGE_OPTIONS);
    },
  };
}

function getMobileDeviceLabel(): string {
  const model = Device.deviceName?.trim() || Device.modelName?.trim();
  const os = Platform.OS === "ios" ? "iOS" : Platform.OS === "android" ? "Android" : "Mobile";
  return model ? `${model} (${os})` : `T4 Code ${os}`;
}

export async function startMobileGoogleSignInFlow(
  authClient: T4RelayAuthClient,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
  // Hermes on iOS/Android does not expose `globalThis.crypto.getRandomValues`, `TextEncoder`,
  // or `URL.searchParams` reliably; use `expo-crypto` and pure-JS encoding/parsing instead.
  const codeVerifier = bytesToBase64Url(Crypto.getRandomBytes(32));
  const challengeBase64 = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    codeVerifier,
    { encoding: Crypto.CryptoEncoding.BASE64 },
  );
  const codeChallenge = challengeBase64
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/gu, "");
  const state = bytesToBase64Url(Crypto.getRandomBytes(16));
  const redirectUri = getMobileAuthRedirectUri();
  const deviceLabel = getMobileDeviceLabel();
  const authorizeUrl = authClient.buildAuthorizeUrl({
    redirectUri,
    state,
    codeChallenge,
    deviceLabel,
  });

  const result = await WebBrowser.openAuthSessionAsync(authorizeUrl, redirectUri, {
    preferEphemeralSession: false,
  });

  if (result.type !== "success" || !result.url) {
    return { ok: false, message: (await getMessages())(msg("Sign-in was cancelled.")) };
  }

  const params = parseCallbackQueryParams(result.url);
  if (!params) {
    return {
      ok: false,
      message: (await getMessages())(msg("Invalid authorization callback URL.")),
    };
  }
  const returnedState = params.state ?? null;
  const errorParam = params.error ?? null;
  const errorDesc = params.error_description ?? null;
  const code = params.code ?? null;

  if (returnedState !== state) {
    return {
      ok: false,
      message: (await getMessages())(msg("Sign-in state mismatch. Please try again.")),
    };
  }
  if (errorParam || !code) {
    return {
      ok: false,
      message: errorDesc || errorParam || (await getMessages())(msg("Google sign-in failed.")),
    };
  }

  await authClient.exchangeAuthorizationCode({
    code,
    redirectUri,
    codeVerifier,
    deviceLabel,
  });
  return { ok: true };
}
