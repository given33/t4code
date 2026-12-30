// oxlint-disable effecttsgo/global-date -- Promise-based OAuth token TTL checks at browser/mobile boundary.
import {
  normalizeRelayOrigin,
  T4_RELAY_AUTH_AUTHORIZE_PATH,
  T4_RELAY_AUTH_REVOKE_PATH,
  T4_RELAY_AUTH_SESSIONS_PATH,
  T4_RELAY_AUTH_TOKEN_PATH,
  T4_RELAY_AUTH_USERINFO_PATH,
  T4RelayAuthSessionsResponse,
  T4RelayAuthTokenResponse,
  T4RelayAuthUser,
  type T4RelayAuthClientId,
  type T4RelayAuthSessionRecord,
} from "@t3tools/shared/t4RelayAuth";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

const decodeTokenResponse = Schema.decodeUnknownOption(T4RelayAuthTokenResponse);
const isConfirmedRevocation = Schema.is(
  Schema.Struct({ ok: Schema.Literal(true), revoked: Schema.Literal(true) }),
);
const decodeSessionsResponse = Schema.decodeUnknownOption(T4RelayAuthSessionsResponse);
const decodeUser = Schema.decodeUnknownOption(T4RelayAuthUser);

const ACCESS_TOKEN_REFRESH_BUFFER_MS = 120_000;

export interface PersistedT4RelaySession {
  readonly relayOrigin: string;
  readonly refreshToken: string;
  readonly accessToken: string | null;
  readonly accessTokenExpiresAtMs: number;
  readonly sessionId: string | null;
  readonly user: T4RelayAuthUser | null;
}

export interface T4RelayAuthStorage {
  readonly readSession: (relayOrigin: string) => Promise<PersistedT4RelaySession | null>;
  readonly writeSession: (
    relayOrigin: string,
    session: PersistedT4RelaySession | null,
  ) => Promise<void>;
}

export type T4RelayAuthSnapshot =
  | {
      readonly status: "loading";
      readonly confirmedByRelay: false;
      readonly user: T4RelayAuthUser | null;
      readonly sessionId: string | null;
      readonly error: string | null;
    }
  | {
      readonly status: "signed-out";
      readonly confirmedByRelay: boolean;
      readonly user: null;
      readonly sessionId: null;
      readonly error: string | null;
    }
  | {
      readonly status: "signed-in";
      readonly confirmedByRelay: boolean;
      readonly user: T4RelayAuthUser;
      readonly sessionId: string | null;
      readonly error: null;
    }
  | {
      readonly status: "error";
      readonly confirmedByRelay: false;
      readonly user: T4RelayAuthUser | null;
      readonly sessionId: string | null;
      readonly error: string;
    };

export interface T4RelayAuthClientOptions {
  readonly relayUrl: string;
  readonly clientId: T4RelayAuthClientId;
  readonly storage: T4RelayAuthStorage;
  readonly fetchImpl?: typeof fetch;
  /** Optional external access-token refresh override (e.g. Electron main process IPC). */
  readonly refreshViaHost?: () => Promise<PersistedT4RelaySession | null>;
  /** Optional external sign-out hook (e.g. Electron main process safeStorage clear + revoke). */
  readonly signOutViaHost?: () => Promise<void>;
  /** Optional Web Lock wrapper to coordinate multi-tab refresh in browsers. */
  readonly withCrossTabLock?: <T>(key: string, fn: () => Promise<T>) => Promise<T>;
  /** Optional cross-tab broadcast hook. */
  readonly onSessionMutated?: (event: "updated" | "signed-out") => void;
}

export class T4RelayAuthClientError extends Schema.TaggedError<T4RelayAuthClientError>()(
  "T4RelayAuthClientError",
  {
    code: Schema.String,
    detail: Schema.String,
    isPermanentGrantFailure: Schema.Boolean,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

const isT4RelayAuthClientError = Schema.is(T4RelayAuthClientError);

function parseOAuthErrorCode(body: unknown): { code: string; description: string } {
  if (typeof body === "object" && body !== null) {
    const err = (body as { readonly error?: unknown }).error;
    const desc = (body as { readonly error_description?: unknown }).error_description;
    return {
      code: typeof err === "string" && err ? err : "oauth_error",
      description:
        typeof desc === "string" && desc
          ? desc
          : typeof err === "string" && err
            ? err
            : msg("Authentication request failed."),
    };
  }
  return { code: "oauth_error", description: msg("Authentication request failed.") };
}

function isPermanentGrantCode(code: string): boolean {
  return (
    code === "invalid_grant" ||
    code === "invalid_client" ||
    code === "unauthorized_client" ||
    code === "access_denied"
  );
}

function encodeFormUrlEncoded(entries: ReadonlyArray<readonly [string, string]>): string {
  return entries
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
}

export class T4RelayAuthClient {
  readonly relayOrigin: string;
  readonly clientId: T4RelayAuthClientId;
  private readonly storage: T4RelayAuthStorage;
  private readonly fetchImpl: typeof fetch;
  private readonly refreshViaHost: T4RelayAuthClientOptions["refreshViaHost"];
  private readonly signOutViaHost: T4RelayAuthClientOptions["signOutViaHost"];
  private readonly withCrossTabLock: T4RelayAuthClientOptions["withCrossTabLock"];
  private readonly onSessionMutated: T4RelayAuthClientOptions["onSessionMutated"];

  private currentSession: PersistedT4RelaySession | null = null;
  private snapshot: T4RelayAuthSnapshot = {
    status: "loading",
    confirmedByRelay: false,
    user: null,
    sessionId: null,
    error: null,
  };
  private readonly listeners = new Set<(snapshot: T4RelayAuthSnapshot) => void>();
  private inFlightRefresh: Promise<string | null> | null = null;
  private inFlightBootstrap: Promise<T4RelayAuthSnapshot> | null = null;

  constructor(options: T4RelayAuthClientOptions) {
    const normalized = normalizeRelayOrigin(options.relayUrl);
    if (!normalized) {
      throw new Error(`Invalid relay URL: ${options.relayUrl}`);
    }
    this.relayOrigin = normalized;
    this.clientId = options.clientId;
    this.storage = options.storage;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.refreshViaHost = options.refreshViaHost;
    this.signOutViaHost = options.signOutViaHost;
    this.withCrossTabLock = options.withCrossTabLock;
    this.onSessionMutated = options.onSessionMutated;
  }

  getSnapshot(): T4RelayAuthSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snapshot: T4RelayAuthSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(next: T4RelayAuthSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch {
        // Isolate subscriber exceptions.
      }
    }
  }

  buildAuthorizeUrl(input: {
    readonly redirectUri: string;
    readonly state: string;
    readonly codeChallenge: string;
    readonly deviceLabel?: string | null;
  }): string {
    const entries: Array<readonly [string, string]> = [
      ["client_id", this.clientId],
      ["redirect_uri", input.redirectUri],
      ["state", input.state],
      ["code_challenge", input.codeChallenge],
      ["code_challenge_method", "S256"],
    ];
    if (input.deviceLabel?.trim()) {
      entries.push(["device_label", input.deviceLabel.trim()]);
    }
    return `${this.relayOrigin}${T4_RELAY_AUTH_AUTHORIZE_PATH}?${encodeFormUrlEncoded(entries)}`;
  }

  /**
   * Loads persisted session from storage and validates/refreshes against the Relay.
   * When offline with a persisted refresh token, stays in unconfirmed state so
   * `cloudAccountService` preserves saved relay environments instead of wiping them.
   */
  async bootstrap(): Promise<T4RelayAuthSnapshot> {
    if (this.inFlightBootstrap) {
      return this.inFlightBootstrap;
    }
    const run = (async (): Promise<T4RelayAuthSnapshot> => {
      let stored: PersistedT4RelaySession | null;
      try {
        stored = await this.storage.readSession(this.relayOrigin);
      } catch (error) {
        // Storage/Keychain read error (e.g. locked iOS device during background wakeup):
        // stay unconfirmed so recovery retries instead of falsely declaring signed-out.
        this.emit({
          status: "error",
          confirmedByRelay: false,
          user: this.currentSession?.user ?? null,
          sessionId: this.currentSession?.sessionId ?? null,
          error: error instanceof Error ? error.message : String(error),
        });
        return this.snapshot;
      }
      if (!stored || !stored.refreshToken) {
        this.currentSession = null;
        this.emit({
          status: "signed-out",
          confirmedByRelay: true,
          user: null,
          sessionId: null,
          error: null,
        });
        return this.snapshot;
      }

      this.currentSession = stored;
      const now = Date.now();
      if (
        stored.accessToken &&
        stored.user &&
        stored.accessTokenExpiresAtMs > now + ACCESS_TOKEN_REFRESH_BUFFER_MS
      ) {
        this.emit({
          status: "signed-in",
          confirmedByRelay: true,
          user: stored.user,
          sessionId: stored.sessionId,
          error: null,
        });
        return this.snapshot;
      }

      try {
        const token = await this.refreshAccessToken();
        if (token && this.currentSession?.user) {
          this.emit({
            status: "signed-in",
            confirmedByRelay: true,
            user: this.currentSession.user,
            sessionId: this.currentSession.sessionId,
            error: null,
          });
          return this.snapshot;
        }
        return this.snapshot;
      } catch (error) {
        if (isT4RelayAuthClientError(error) && error.isPermanentGrantFailure) {
          await this.clearLocalSession({ confirmedByRelay: true, broadcast: false });
          return this.snapshot;
        }
        // Transient network / offline error: keep stored refresh token and stay unconfirmed
        // so saved relay environments are preserved until connectivity returns.
        this.emit({
          status: "error",
          confirmedByRelay: false,
          user: stored.user,
          sessionId: stored.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        return this.snapshot;
      }
    })();

    const promise = run.finally(() => {
      if (this.inFlightBootstrap === promise) {
        this.inFlightBootstrap = null;
      }
    });
    this.inFlightBootstrap = promise;
    return promise;
  }

  async exchangeAuthorizationCode(input: {
    readonly code: string;
    readonly redirectUri: string;
    readonly codeVerifier: string;
    readonly deviceLabel?: string | null;
  }): Promise<PersistedT4RelaySession> {
    const entries: Array<readonly [string, string]> = [
      ["grant_type", "authorization_code"],
      ["client_id", this.clientId],
      ["code", input.code],
      ["redirect_uri", input.redirectUri],
      ["code_verifier", input.codeVerifier],
    ];
    if (input.deviceLabel?.trim()) {
      entries.push(["device_label", input.deviceLabel.trim()]);
    }
    const response = await this.fetchImpl(`${this.relayOrigin}${T4_RELAY_AUTH_TOKEN_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      credentials: "omit",
      body: encodeFormUrlEncoded(entries),
    });
    const raw: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const parsed = parseOAuthErrorCode(raw);
      throw new T4RelayAuthClientError({
        code: parsed.code,
        detail: parsed.description,
        isPermanentGrantFailure: isPermanentGrantCode(parsed.code),
      });
    }
    const decoded = decodeTokenResponse(raw);
    if (decoded._tag !== "Some" || !decoded.value.refresh_token) {
      throw new T4RelayAuthClientError({
        code: "invalid_response",
        detail: "Relay returned invalid token payload.",
        isPermanentGrantFailure: false,
      });
    }
    const tokenData = decoded.value;
    const user =
      tokenData.user ??
      (await this.fetchUserInfoWithToken(tokenData.access_token).catch(() => null));
    if (!user) {
      throw new T4RelayAuthClientError({
        code: "invalid_response",
        detail: "Relay did not return user profile.",
        isPermanentGrantFailure: false,
      });
    }
    const session: PersistedT4RelaySession = {
      relayOrigin: this.relayOrigin,
      refreshToken: tokenData.refresh_token!,
      accessToken: tokenData.access_token,
      accessTokenExpiresAtMs: Date.now() + tokenData.expires_in * 1_000,
      sessionId: tokenData.session_id ?? null,
      user,
    };
    await this.applySession(session, { broadcast: true });
    return session;
  }

  async applySession(
    session: PersistedT4RelaySession,
    options?: { readonly broadcast?: boolean },
  ): Promise<void> {
    this.currentSession = session;
    await this.storage.writeSession(this.relayOrigin, session);
    if (session.user) {
      this.emit({
        status: "signed-in",
        confirmedByRelay: true,
        user: session.user,
        sessionId: session.sessionId,
        error: null,
      });
    }
    if (options?.broadcast) {
      this.onSessionMutated?.("updated");
    }
  }

  async syncFromStorage(): Promise<void> {
    const stored = await this.storage.readSession(this.relayOrigin).catch(() => null);
    if (!stored || !stored.refreshToken) {
      this.currentSession = null;
      this.emit({
        status: "signed-out",
        confirmedByRelay: true,
        user: null,
        sessionId: null,
        error: null,
      });
      return;
    }
    this.currentSession = stored;
    if (stored.user) {
      this.emit({
        status: "signed-in",
        confirmedByRelay: true,
        user: stored.user,
        sessionId: stored.sessionId,
        error: null,
      });
    }
  }

  async getAccessToken(): Promise<string | null> {
    const session = this.currentSession ?? (await this.storage.readSession(this.relayOrigin));
    if (!session || !session.refreshToken) {
      return null;
    }
    this.currentSession = session;
    const now = Date.now();
    if (
      session.accessToken &&
      session.accessTokenExpiresAtMs > now + ACCESS_TOKEN_REFRESH_BUFFER_MS
    ) {
      return session.accessToken;
    }
    try {
      return await this.refreshAccessToken();
    } catch (error) {
      if (isT4RelayAuthClientError(error) && error.isPermanentGrantFailure) {
        await this.clearLocalSession({ confirmedByRelay: true, broadcast: true });
        return null;
      }
      // If we still have an unexpired access token during a transient hiccup, return it.
      if (session.accessToken && session.accessTokenExpiresAtMs > now + 5_000) {
        return session.accessToken;
      }
      // Rethrow transient refresh failures so connection authorization treats them as
      // retryable network errors instead of permanently blocking with an auth failure.
      throw error;
    }
  }

  async refreshAccessToken(): Promise<string | null> {
    if (this.inFlightRefresh) {
      return this.inFlightRefresh;
    }
    const run = async (): Promise<string | null> => {
      if (this.refreshViaHost) {
        const refreshed = await this.refreshViaHost();
        if (!refreshed) {
          await this.clearLocalSession({ confirmedByRelay: true, broadcast: false });
          return null;
        }
        this.currentSession = refreshed;
        if (refreshed.user) {
          this.emit({
            status: "signed-in",
            confirmedByRelay: true,
            user: refreshed.user,
            sessionId: refreshed.sessionId,
            error: null,
          });
        }
        return refreshed.accessToken;
      }

      const executeRefresh = async (): Promise<string | null> => {
        const latest = await this.storage
          .readSession(this.relayOrigin)
          .catch(() => this.currentSession);
        const session = latest ?? this.currentSession;
        if (!session || !session.refreshToken) {
          return null;
        }
        this.currentSession = session;
        // Another tab may have already refreshed while waiting on the lock.
        if (
          session.accessToken &&
          session.accessTokenExpiresAtMs > Date.now() + ACCESS_TOKEN_REFRESH_BUFFER_MS
        ) {
          if (session.user && this.snapshot.status !== "signed-in") {
            this.emit({
              status: "signed-in",
              confirmedByRelay: true,
              user: session.user,
              sessionId: session.sessionId,
              error: null,
            });
          }
          return session.accessToken;
        }

        const body = encodeFormUrlEncoded([
          ["grant_type", "refresh_token"],
          ["client_id", this.clientId],
          ["refresh_token", session.refreshToken],
        ]);
        const response = await this.fetchImpl(`${this.relayOrigin}${T4_RELAY_AUTH_TOKEN_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
          },
          credentials: "omit",
          body,
        });
        const raw: unknown = await response.json().catch(() => null);
        if (!response.ok) {
          const parsed = parseOAuthErrorCode(raw);
          throw new T4RelayAuthClientError({
            code: parsed.code,
            detail: parsed.description,
            isPermanentGrantFailure: isPermanentGrantCode(parsed.code),
          });
        }
        const decoded = decodeTokenResponse(raw);
        if (decoded._tag !== "Some") {
          throw new T4RelayAuthClientError({
            code: "invalid_response",
            detail: "Invalid refresh response payload.",
            isPermanentGrantFailure: false,
          });
        }
        const tokenData = decoded.value;
        const user =
          tokenData.user ??
          session.user ??
          (await this.fetchUserInfoWithToken(tokenData.access_token).catch(() => null));
        const nextSession: PersistedT4RelaySession = {
          relayOrigin: this.relayOrigin,
          refreshToken: tokenData.refresh_token ?? session.refreshToken,
          accessToken: tokenData.access_token,
          accessTokenExpiresAtMs: Date.now() + tokenData.expires_in * 1_000,
          sessionId: tokenData.session_id ?? session.sessionId,
          user,
        };
        await this.applySession(nextSession, { broadcast: true });
        return nextSession.accessToken;
      };

      if (this.withCrossTabLock) {
        return this.withCrossTabLock(`t4-relay-refresh:${this.relayOrigin}`, executeRefresh);
      }
      return executeRefresh();
    };

    const promise = run().finally(() => {
      if (this.inFlightRefresh === promise) {
        this.inFlightRefresh = null;
      }
    });
    this.inFlightRefresh = promise;
    return promise;
  }

  async signOut(): Promise<void> {
    if (this.signOutViaHost) {
      await this.signOutViaHost().catch(() => undefined);
    } else {
      const refreshToken = this.currentSession?.refreshToken;
      if (refreshToken) {
        await this.fetchImpl(`${this.relayOrigin}${T4_RELAY_AUTH_REVOKE_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          credentials: "omit",
          body: encodeFormUrlEncoded([["token", refreshToken]]),
        }).catch(() => undefined);
      }
    }
    await this.clearLocalSession({ confirmedByRelay: true, broadcast: true });
  }

  private async clearLocalSession(options: {
    readonly confirmedByRelay: boolean;
    readonly broadcast: boolean;
  }): Promise<void> {
    this.currentSession = null;
    await this.storage.writeSession(this.relayOrigin, null).catch(() => undefined);
    this.emit({
      status: "signed-out",
      confirmedByRelay: options.confirmedByRelay,
      user: null,
      sessionId: null,
      error: null,
    });
    if (options.broadcast) {
      this.onSessionMutated?.("signed-out");
    }
  }

  private async fetchUserInfoWithToken(accessToken: string): Promise<T4RelayAuthUser | null> {
    const response = await this.fetchImpl(`${this.relayOrigin}${T4_RELAY_AUTH_USERINFO_PATH}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
      },
      credentials: "omit",
    });
    if (!response.ok) return null;
    const raw: unknown = await response.json().catch(() => null);
    const decoded = decodeUser(raw);
    return decoded._tag === "Some" ? decoded.value : null;
  }

  async listSessions(): Promise<ReadonlyArray<T4RelayAuthSessionRecord>> {
    const accessToken = await this.getAccessToken();
    if (!accessToken)
      throw new T4RelayAuthClientError({
        code: "sessions_error",
        detail: "No active session",
        isPermanentGrantFailure: false,
      });
    const response = await this.fetchImpl(`${this.relayOrigin}${T4_RELAY_AUTH_SESSIONS_PATH}`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: "application/json",
      },
      credentials: "omit",
    });
    if (!response.ok) {
      throw new T4RelayAuthClientError({
        code: "sessions_error",
        detail: `HTTP ${response.status}`,
        isPermanentGrantFailure: false,
      });
    }
    const raw: unknown = await response.json().catch(() => null);
    const decoded = decodeSessionsResponse(raw);
    if (decoded._tag === "None") {
      throw new T4RelayAuthClientError({
        code: "sessions_error",
        detail: "Invalid session list",
        isPermanentGrantFailure: false,
      });
    }
    return decoded.value.sessions;
  }

  async revokeSession(sessionId: string): Promise<boolean> {
    const accessToken = await this.getAccessToken();
    if (!accessToken) return false;
    const response = await this.fetchImpl(
      `${this.relayOrigin}${T4_RELAY_AUTH_SESSIONS_PATH}/${encodeURIComponent(sessionId)}`,
      {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${accessToken}`,
          accept: "application/json",
        },
        credentials: "omit",
      },
    );
    if (!response.ok || !isConfirmedRevocation(await response.json().catch(() => null)))
      return false;
    if (sessionId === this.currentSession?.sessionId) {
      await this.clearLocalSession({ confirmedByRelay: true, broadcast: true });
    }
    return true;
  }
}
