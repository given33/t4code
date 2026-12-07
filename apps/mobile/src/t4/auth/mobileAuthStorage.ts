import {
  generatePkcePair,
  generateRandomBase64Url,
  type PersistedT4RelaySession,
  type T4RelayAuthClient,
  type T4RelayAuthStorage,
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

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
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

export function createMobileRelayAuthStorage(): T4RelayAuthStorage {
  return {
    async readSession(relayOrigin) {
      const key = `${SESSION_KEY_PREFIX}${secureStoreSlug(relayOrigin)}`;
      try {
        const raw = await SecureStore.getItemAsync(key);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as PersistedT4RelaySession;
        return parsed && typeof parsed.refreshToken === "string" ? parsed : null;
      } catch {
        return null;
      }
    },
    async writeSession(relayOrigin, session) {
      const key = `${SESSION_KEY_PREFIX}${secureStoreSlug(relayOrigin)}`;
      if (session === null) {
        await SecureStore.deleteItemAsync(key).catch(() => undefined);
        return;
      }
      await SecureStore.setItemAsync(key, JSON.stringify(session));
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
  const pkce = await generatePkcePair(async (verifier) => {
    const digest = await Crypto.digest(
      Crypto.CryptoDigestAlgorithm.SHA256,
      new TextEncoder().encode(verifier),
    );
    return bytesToBase64Url(new Uint8Array(digest));
  });
  const state = generateRandomBase64Url(16);
  const redirectUri = getMobileAuthRedirectUri();
  const deviceLabel = getMobileDeviceLabel();
  const authorizeUrl = authClient.buildAuthorizeUrl({
    redirectUri,
    state,
    codeChallenge: pkce.challenge,
    deviceLabel,
  });

  const result = await WebBrowser.openAuthSessionAsync(authorizeUrl, redirectUri, {
    preferEphemeralSession: false,
  });

  if (result.type !== "success" || !result.url) {
    return { ok: false, message: "Sign-in was cancelled." };
  }

  let parsed: URL;
  try {
    parsed = new URL(result.url);
  } catch {
    return { ok: false, message: "Invalid authorization callback URL." };
  }
  const returnedState = parsed.searchParams.get("state");
  const errorParam = parsed.searchParams.get("error");
  const errorDesc = parsed.searchParams.get("error_description");
  const code = parsed.searchParams.get("code");

  if (returnedState !== state) {
    return { ok: false, message: "Sign-in state mismatch. Please try again." };
  }
  if (errorParam || !code) {
    return { ok: false, message: errorDesc || errorParam || "Google sign-in failed." };
  }

  await authClient.exchangeAuthorizationCode({
    code,
    redirectUri,
    codeVerifier: pkce.verifier,
    deviceLabel,
  });
  return { ok: true };
}
