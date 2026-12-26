// oxlint-disable effecttsgo/global-date -- The Electron OAuth callback server runs on Node HTTP and also serves non-Effect IPC clients.
// oxlint-disable effecttsgo/global-fetch -- The Electron OAuth callback server runs on Node HTTP and also serves non-Effect IPC clients.
// oxlint-disable effecttsgo/global-fetch-in-effect -- The Electron OAuth callback server runs on Node HTTP and also serves non-Effect IPC clients.
// oxlint-disable effecttsgo/global-timers -- The Electron OAuth callback server runs on Node HTTP and also serves non-Effect IPC clients.
// oxlint-disable effecttsgo/node-builtin-import -- The Electron OAuth callback server runs on Node HTTP and also serves non-Effect IPC clients.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  DesktopT4RelayAuthSessionSchema,
  type DesktopT4RelayAuthSession,
  type DesktopT4RelayAuthUser,
} from "@t3tools/contracts/ipc";
import {
  normalizeRelayOrigin,
  T4_RELAY_AUTH_AUTHORIZE_PATH,
  T4_RELAY_AUTH_REVOKE_PATH,
  T4_RELAY_AUTH_TOKEN_PATH,
  T4_RELAY_AUTH_USERINFO_PATH,
  T4RelayAuthTokenResponse,
  T4RelayAuthUser,
} from "@t3tools/shared/t4RelayAuth";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { safeStorage } from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as IpcChannels from "../ipc/channels.ts";
import { makeIpcMethod } from "../ipc/DesktopIpc.ts";

class DesktopT4AuthError extends Schema.TaggedError<DesktopT4AuthError>()("DesktopT4AuthError", {
  cause: Schema.Defect(),
}) {}

const decodeTokenResponse = Schema.decodeUnknownOption(T4RelayAuthTokenResponse);
const decodeUser = Schema.decodeUnknownOption(T4RelayAuthUser);

const DESKTOP_CLIENT_ID = "t4-desktop";
const ACCESS_REFRESH_BUFFER_MS = 120_000;
const LOOPBACK_TIMEOUT_MS = 5 * 60_000;
const STORE_FILENAME = "t4-relay-auth.json";

interface StoredEntry {
  readonly relayOrigin: string;
  readonly refreshTokenEnc: string;
  readonly encrypted: boolean;
  readonly accessToken: string | null;
  readonly accessTokenExpiresAtMs: number;
  readonly sessionId: string | null;
  readonly user: DesktopT4RelayAuthUser | null;
}

type StoredFile = Record<string, StoredEntry>;

const inFlightRefreshByOrigin = new Map<string, Promise<DesktopT4RelayAuthSession | null>>();

function storePath(stateDir: string): string {
  return NodePath.join(stateDir, STORE_FILENAME);
}

function readStore(stateDir: string): StoredFile {
  const filePath = storePath(stateDir);
  if (!NodeFS.existsSync(filePath)) return {};
  try {
    const raw = NodeFS.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? (parsed as StoredFile) : {};
  } catch {
    return {};
  }
}

function writeStore(stateDir: string, data: StoredFile): void {
  NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const filePath = storePath(stateDir);
  NodeFS.writeFileSync(filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
}

function encryptSecret(secret: string): { value: string; encrypted: boolean } {
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return {
        value: safeStorage.encryptString(secret).toString("base64"),
        encrypted: true,
      };
    }
  } catch {
    // Fall back to 0600 file storage when OS keyring is unavailable.
  }
  return { value: Buffer.from(secret, "utf8").toString("base64"), encrypted: false };
}

function decryptSecret(encoded: string, encrypted: boolean): string | null {
  try {
    const buf = Buffer.from(encoded, "base64");
    if (encrypted) {
      return safeStorage.decryptString(buf);
    }
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

function toPublicSession(entry: StoredEntry): DesktopT4RelayAuthSession | null {
  if (!entry.accessToken) return null;
  return {
    relayOrigin: entry.relayOrigin,
    accessToken: entry.accessToken,
    accessTokenExpiresAtMs: entry.accessTokenExpiresAtMs,
    sessionId: entry.sessionId,
    user: entry.user,
  };
}

function saveEntry(
  stateDir: string,
  input: {
    readonly relayOrigin: string;
    readonly refreshToken: string;
    readonly accessToken: string;
    readonly accessTokenExpiresAtMs: number;
    readonly sessionId: string | null;
    readonly user: DesktopT4RelayAuthUser | null;
  },
): DesktopT4RelayAuthSession {
  const store = readStore(stateDir);
  const encoded = encryptSecret(input.refreshToken);
  store[input.relayOrigin] = {
    relayOrigin: input.relayOrigin,
    refreshTokenEnc: encoded.value,
    encrypted: encoded.encrypted,
    accessToken: input.accessToken,
    accessTokenExpiresAtMs: input.accessTokenExpiresAtMs,
    sessionId: input.sessionId,
    user: input.user,
  };
  writeStore(stateDir, store);
  return {
    relayOrigin: input.relayOrigin,
    accessToken: input.accessToken,
    accessTokenExpiresAtMs: input.accessTokenExpiresAtMs,
    sessionId: input.sessionId,
    user: input.user,
  };
}

function deleteEntry(stateDir: string, relayOrigin: string): void {
  const store = readStore(stateDir);
  if (relayOrigin in store) {
    delete store[relayOrigin];
    writeStore(stateDir, store);
  }
}

async function fetchUserInfo(
  relayOrigin: string,
  accessToken: string,
): Promise<DesktopT4RelayAuthUser | null> {
  const res = await fetch(`${relayOrigin}${T4_RELAY_AUTH_USERINFO_PATH}`, {
    method: "GET",
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  if (!res.ok) return null;
  const raw: unknown = await res.json().catch(() => null);
  const decoded = decodeUser(raw);
  return decoded._tag === "Some" ? decoded.value : null;
}

async function refreshStoredSession(
  stateDir: string,
  relayOrigin: string,
): Promise<DesktopT4RelayAuthSession | null> {
  const existingPromise = inFlightRefreshByOrigin.get(relayOrigin);
  if (existingPromise) return existingPromise;

  const run = (async (): Promise<DesktopT4RelayAuthSession | null> => {
    const entry = readStore(stateDir)[relayOrigin];
    if (!entry) return null;
    const refreshToken = decryptSecret(entry.refreshTokenEnc, entry.encrypted);
    if (!refreshToken) {
      deleteEntry(stateDir, relayOrigin);
      return null;
    }
    const response = await fetch(`${relayOrigin}${T4_RELAY_AUTH_TOKEN_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: DESKTOP_CLIENT_ID,
        refresh_token: refreshToken,
      }).toString(),
    });
    const raw: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const code =
        typeof raw === "object" && raw !== null && "error" in raw
          ? String((raw as { error: unknown }).error)
          : "oauth_error";
      if (
        code === "invalid_grant" ||
        code === "invalid_client" ||
        code === "unauthorized_client" ||
        code === "access_denied"
      ) {
        deleteEntry(stateDir, relayOrigin);
        return null;
      }
      throw new Error(`Relay refresh failed (HTTP ${response.status}: ${code})`);
    }
    const decoded = decodeTokenResponse(raw);
    if (decoded._tag !== "Some") {
      throw new Error("Relay returned an invalid refresh payload.");
    }
    const tokenData = decoded.value;
    const user =
      tokenData.user ??
      entry.user ??
      (await fetchUserInfo(relayOrigin, tokenData.access_token).catch(() => null));
    return saveEntry(stateDir, {
      relayOrigin,
      refreshToken: tokenData.refresh_token ?? refreshToken,
      accessToken: tokenData.access_token,
      accessTokenExpiresAtMs: Date.now() + tokenData.expires_in * 1_000,
      sessionId: tokenData.session_id ?? entry.sessionId,
      user,
    });
  })();

  const tracked = run.finally(() => {
    if (inFlightRefreshByOrigin.get(relayOrigin) === tracked) {
      inFlightRefreshByOrigin.delete(relayOrigin);
    }
  });
  inFlightRefreshByOrigin.set(relayOrigin, tracked);
  return tracked;
}

function renderLoopbackDoneHtml(ok: boolean, detail: string): string {
  const title = ok ? "Signed in to T4 Connect" : "Sign-in failed";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>${title}</title><style>:root{color-scheme:light dark;font-family:-apple-system,BlinkMacSystemFont,sans-serif}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:Canvas;color:CanvasText}.card{max-width:380px;padding:24px;border-radius:16px;border:1px solid color-mix(in srgb,CanvasText 15%,transparent)}h1{margin:0 0 8px;font-size:18px}p{margin:0;font-size:14px;opacity:.8}</style></head><body><main class="card"><h1>${title}</h1><p>${detail}</p></main></body></html>`;
}

async function runDesktopLoopbackSignIn(input: {
  readonly stateDir: string;
  readonly relayOrigin: string;
  readonly openExternal: (url: string) => Promise<void>;
}): Promise<DesktopT4RelayAuthSession> {
  const verifier = NodeCrypto.randomBytes(32).toString("base64url");
  const challenge = NodeCrypto.createHash("sha256").update(verifier).digest("base64url");
  const state = NodeCrypto.randomBytes(16).toString("base64url");

  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: Error) => void;
  const codePromise = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = NodeHttp.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname !== "/callback") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const returnedState = reqUrl.searchParams.get("state");
    const errorParam = reqUrl.searchParams.get("error");
    const errorDesc = reqUrl.searchParams.get("error_description");
    const code = reqUrl.searchParams.get("code");

    res.setHeader("content-type", "text/html; charset=utf-8");
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");

    if (returnedState !== state) {
      res.writeHead(400);
      res.end(
        renderLoopbackDoneHtml(false, "Invalid sign-in state. Please try again from T4 Code."),
      );
      return;
    }
    if (errorParam || !code) {
      const msg = errorDesc || errorParam || "Sign-in was cancelled.";
      res.writeHead(400);
      res.end(renderLoopbackDoneHtml(false, msg));
      rejectCode(new Error(msg));
      return;
    }
    res.writeHead(200);
    res.end(renderLoopbackDoneHtml(true, "You can close this tab and return to T4 Code."));
    resolveCode(code);
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Could not bind loopback callback port."));
        return;
      }
      resolve(addr.port);
    });
  });

  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const timeout = setTimeout(() => {
    rejectCode(new Error("Timed out waiting for Google sign-in in browser."));
  }, LOOPBACK_TIMEOUT_MS);

  try {
    const authUrl = new URL(`${input.relayOrigin}${T4_RELAY_AUTH_AUTHORIZE_PATH}`);
    authUrl.searchParams.set("client_id", DESKTOP_CLIENT_ID);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("device_label", `${NodeOS.hostname()} (Desktop)`);

    await input.openExternal(authUrl.toString());
    const code = await codePromise;

    const response = await fetch(`${input.relayOrigin}${T4_RELAY_AUTH_TOKEN_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: DESKTOP_CLIENT_ID,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        device_label: `${NodeOS.hostname()} (Desktop)`,
      }).toString(),
    });
    const raw: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(`Token exchange failed (HTTP ${response.status}).`);
    }
    const decoded = decodeTokenResponse(raw);
    if (decoded._tag !== "Some" || !decoded.value.refresh_token) {
      throw new Error("Relay returned an invalid token payload.");
    }
    const tokenData = decoded.value;
    const refreshToken = tokenData.refresh_token;
    if (!refreshToken) {
      throw new Error("Relay did not return a refresh token.");
    }
    const user =
      tokenData.user ??
      (await fetchUserInfo(input.relayOrigin, tokenData.access_token).catch(() => null));
    return saveEntry(input.stateDir, {
      relayOrigin: input.relayOrigin,
      refreshToken,
      accessToken: tokenData.access_token,
      accessTokenExpiresAtMs: Date.now() + tokenData.expires_in * 1_000,
      sessionId: tokenData.session_id ?? null,
      user,
    });
  } finally {
    clearTimeout(timeout);
    server.close();
  }
}

export const t4AuthGetSession = makeIpcMethod({
  channel: IpcChannels.T4_AUTH_GET_SESSION_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(DesktopT4RelayAuthSessionSchema),
  handler: Effect.fn("desktop.ipc.t4Auth.getSession")(function* (rawRelayUrl) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const relayOrigin = normalizeRelayOrigin(rawRelayUrl);
    if (!relayOrigin) return null;
    const entry = readStore(env.stateDir)[relayOrigin];
    if (!entry) return null;
    if (
      entry.accessToken &&
      entry.user &&
      entry.accessTokenExpiresAtMs > (yield* Clock.currentTimeMillis) + ACCESS_REFRESH_BUFFER_MS
    ) {
      return toPublicSession(entry);
    }
    return yield* Effect.tryPromise({
      try: () => refreshStoredSession(env.stateDir, relayOrigin),
      catch: (cause) => new DesktopT4AuthError({ cause }),
    }).pipe(Effect.orDie);
  }),
});

export const t4AuthRefreshSession = makeIpcMethod({
  channel: IpcChannels.T4_AUTH_REFRESH_SESSION_CHANNEL,
  payload: Schema.String,
  result: Schema.NullOr(DesktopT4RelayAuthSessionSchema),
  handler: Effect.fn("desktop.ipc.t4Auth.refreshSession")(function* (rawRelayUrl) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const relayOrigin = normalizeRelayOrigin(rawRelayUrl);
    if (!relayOrigin) return null;
    return yield* Effect.tryPromise({
      try: () => refreshStoredSession(env.stateDir, relayOrigin),
      catch: (cause) => new DesktopT4AuthError({ cause }),
    }).pipe(Effect.orDie);
  }),
});

export const t4AuthStartSignIn = makeIpcMethod({
  channel: IpcChannels.T4_AUTH_START_SIGN_IN_CHANNEL,
  payload: Schema.String,
  result: DesktopT4RelayAuthSessionSchema,
  handler: Effect.fn("desktop.ipc.t4Auth.startSignIn")(function* (rawRelayUrl) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const shell = yield* ElectronShell.ElectronShell;
    const relayOrigin = normalizeRelayOrigin(rawRelayUrl);
    if (!relayOrigin) {
      return yield* Effect.die(new Error("Invalid Relay URL."));
    }
    const context = yield* Effect.context<never>();
    const runPromise = Effect.runPromiseWith(context);
    return yield* Effect.tryPromise({
      try: () =>
        runDesktopLoopbackSignIn({
          stateDir: env.stateDir,
          relayOrigin,
          openExternal: async (url) => {
            await runPromise(shell.openExternal(url));
          },
        }),
      catch: (cause) => new DesktopT4AuthError({ cause }),
    }).pipe(Effect.orDie);
  }),
});

export const t4AuthSignOut = makeIpcMethod({
  channel: IpcChannels.T4_AUTH_SIGN_OUT_CHANNEL,
  payload: Schema.String,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.t4Auth.signOut")(function* (rawRelayUrl) {
    const env = yield* DesktopEnvironment.DesktopEnvironment;
    const relayOrigin = normalizeRelayOrigin(rawRelayUrl);
    if (!relayOrigin) return;
    const entry = readStore(env.stateDir)[relayOrigin];
    const refreshToken = entry ? decryptSecret(entry.refreshTokenEnc, entry.encrypted) : null;
    deleteEntry(env.stateDir, relayOrigin);
    if (refreshToken) {
      yield* Effect.tryPromise({
        try: () =>
          fetch(`${relayOrigin}${T4_RELAY_AUTH_REVOKE_PATH}`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: refreshToken }).toString(),
          }),
        catch: (cause) => new DesktopT4AuthError({ cause }),
      }).pipe(Effect.ignore);
    }
  }),
});
