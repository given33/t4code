import { describe, expect, it, vi } from "vite-plus/test";

const flushQueue = async () => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
};

import { createCloudAccountService } from "../../relay/cloudAccountService.ts";
import { probeRelayAuthConfig, readRelayPushSupport, resolveRelayAuthMode } from "./discovery.ts";
import {
  type PersistedT4RelaySession,
  T4RelayAuthClient,
  type T4RelayAuthStorage,
} from "./relayAuthClient.ts";
import { relaySessions } from "./sessions.ts";
import { createRelayClerk } from "./relayClerk.ts";

function createMemoryStorage(initial?: PersistedT4RelaySession | null): {
  storage: T4RelayAuthStorage;
  sessions: Map<string, PersistedT4RelaySession>;
} {
  const sessions = new Map<string, PersistedT4RelaySession>();
  if (initial) {
    sessions.set(initial.relayOrigin, initial);
  }
  return {
    sessions,
    storage: {
      readSession: async (origin) => sessions.get(origin) ?? null,
      writeSession: async (origin, session) => {
        if (session === null) {
          sessions.delete(origin);
        } else {
          sessions.set(origin, session);
        }
      },
    },
  };
}

describe("T4 relay auth discovery", () => {
  it("resolves official relay directly to clerk without probing", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const result = await probeRelayAuthConfig("https://relay.t3.codes", { fetchImpl: fetchMock });
    expect(result).toEqual({ ok: true, mode: "clerk" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("discovers relay-google when issuer matches origin and fails closed on mismatch", async () => {
    const validFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            version: 1,
            mode: "relay-google",
            issuer: "https://relay.example.com",
            providers: ["google"],
            authorization_endpoint: "https://relay.example.com/v1/t4/auth/authorize",
            token_endpoint: "https://relay.example.com/v1/t4/auth/token",
            revocation_endpoint: "https://relay.example.com/v1/t4/auth/revoke",
            userinfo_endpoint: "https://relay.example.com/v1/t4/auth/userinfo",
            sessions_endpoint: "https://relay.example.com/v1/t4/auth/sessions",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const okResult = await probeRelayAuthConfig("https://relay.example.com", {
      fetchImpl: validFetch,
    });
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.mode).toBe("relay-google");
    }

    const mismatchFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            version: 1,
            mode: "relay-google",
            issuer: "https://evil.example.com",
            providers: ["google"],
            authorization_endpoint: "https://evil.example.com/v1/t4/auth/authorize",
            token_endpoint: "https://evil.example.com/v1/t4/auth/token",
            revocation_endpoint: "https://evil.example.com/v1/t4/auth/revoke",
            userinfo_endpoint: "https://evil.example.com/v1/t4/auth/userinfo",
            sessions_endpoint: "https://evil.example.com/v1/t4/auth/sessions",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const mismatchResult = await probeRelayAuthConfig("https://relay.example.com", {
      fetchImpl: mismatchFetch,
    });
    expect(mismatchResult).toMatchObject({ ok: false, reason: "issuer-mismatch" });
  });

  it("picks mode safely across official, custom google, and custom clerk relays", () => {
    expect(resolveRelayAuthMode({ relayUrl: "https://relay.t3.codes" })).toBe("clerk");
    expect(
      resolveRelayAuthMode({
        relayUrl: "https://relay.example.com",
        cachedMode: "relay-google",
        clerkPublishableKey: "pk_live_custom",
      }),
    ).toBe("relay-google");
    expect(
      resolveRelayAuthMode({
        relayUrl: "https://relay.example.com",
        clerkPublishableKey: null,
      }),
    ).toBe("relay-google");
    expect(
      resolveRelayAuthMode({
        relayUrl: "https://relay.example.com",
        cachedMode: "clerk",
        clerkPublishableKey: null,
      }),
    ).toBeNull();
  });
});

describe("T4RelayAuthClient + RelayClerk + cloudAccountService", () => {
  it("coalesces concurrent refreshes, distinguishes passive expiry from explicit sign-out, and preserves environments offline", async () => {
    const relayOrigin = "https://relay.example.com";
    const { storage, sessions } = createMemoryStorage({
      relayOrigin,
      refreshToken: "t4rt_initial",
      accessToken: "expired_access",
      accessTokenExpiresAtMs: 1,
      sessionId: "t4s_1",
      user: { id: "t4u_1", email: "user@example.com", name: "User", picture: null },
    });

    let mode: "offline" | "ok" | "invalid_grant" = "offline";
    let refreshCount = 0;
    let revokeCount = 0;
    const fetchMock = vi.fn<typeof fetch>(async (url: string | URL | Request) => {
      const target = String(url);
      if (target.endsWith("/v1/t4/auth/revoke")) {
        revokeCount += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      refreshCount += 1;
      if (mode === "offline") {
        throw new Error("Network offline");
      }
      if (mode === "invalid_grant") {
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          access_token: `access_${refreshCount}`,
          token_type: "Bearer",
          expires_in: 900,
          refresh_token: `t4rt_rotated_${refreshCount}`,
          session_id: "t4s_1",
          user: { id: "t4u_1", email: "user@example.com", name: "User", picture: null },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const authClient = new T4RelayAuthClient({
      relayUrl: relayOrigin,
      clientId: "t4-desktop",
      storage,
      fetchImpl: fetchMock,
    });
    const relayClerk = createRelayClerk({ authClient });

    const activated: Array<string> = [];
    const expired: Array<string | null> = [];
    const cleanedUp: Array<string | null> = [];
    const accountService = createCloudAccountService({
      deactivate: () => undefined,
      detach: () => undefined,
      cleanUp: async ({ accountId }) => {
        cleanedUp.push(accountId);
      },
      onSessionExpired: async ({ accountId }) => {
        expired.push(accountId);
      },
      activate: ({ accountId }) => {
        activated.push(accountId);
      },
    });
    const detach = accountService.attach(relayClerk);

    // 1. Offline cold start: stays unconfirmed (client === null), so NO cleanup or expiry wipes environments!
    await relayClerk.load();
    expect(relayClerk.status).toBe("error");
    expect(relayClerk.client).toBeNull();
    expect(cleanedUp).toEqual([]);
    expect(expired).toEqual([]);

    // 2. Network returns: concurrent bootstrap / getToken coalesce cleanly and activate account.
    mode = "ok";
    await relayClerk.__internal_reloadInitialResources();
    await Promise.resolve();
    expect(relayClerk.status).toBe("ready");
    expect(relayClerk.client?.id).toBe("t4_relay_client");
    expect(relayClerk.user?.primaryEmailAddress?.emailAddress).toBe("user@example.com");
    expect(activated).toEqual(["t4u_1"]);

    // Force expiry in memory and trigger two concurrent refreshes -> only ONE network call.
    const current = sessions.get(relayOrigin)!;
    sessions.set(relayOrigin, { ...current, accessTokenExpiresAtMs: 1 });
    await authClient.syncFromStorage();
    const beforeRefresh = refreshCount;
    const [t1, t2] = await Promise.all([
      relayClerk.session!.getToken({ template: "t3-relay" }),
      relayClerk.session!.getToken({ template: "t3-relay" }),
    ]);
    expect(t1).toBe(t2);
    expect(refreshCount - beforeRefresh).toBe(1);

    // 3. Explicit signOut calls /revoke and triggers full cleanup (not passive expiry).
    await relayClerk.signOut();
    await flushQueue();
    expect(revokeCount).toBe(1);
    expect(cleanedUp).toContain("t4u_1");
    expect(expired).toEqual([]);

    // 4. Sign back in, then hit invalid_grant -> triggers passive expiry without cleanup!
    await authClient.applySession({
      relayOrigin,
      refreshToken: "t4rt_reauth",
      accessToken: "stale",
      accessTokenExpiresAtMs: 1,
      sessionId: "t4s_2",
      user: { id: "t4u_1", email: "user@example.com", name: "User", picture: null },
    });
    await flushQueue();
    mode = "invalid_grant";
    const tokenAfterRevoke = await relayClerk.session!.getToken();
    await flushQueue();
    expect(tokenAfterRevoke).toBeNull();
    expect(expired).toContain("t4u_1");

    detach();
    relayClerk.dispose();
  });

  it("stays unconfirmed on locked storage read errors and recovers without false signed-out", async () => {
    const relayOrigin = "https://relay.example.com";
    const storedSession: PersistedT4RelaySession = {
      relayOrigin,
      refreshToken: "t4rt_locked_device",
      accessToken: "valid_access",
      accessTokenExpiresAtMs: 9_999_999_999_999,
      sessionId: "t4s_locked",
      user: { id: "t4u_1", email: "user@example.com", name: "User", picture: null },
    };
    let locked = true;
    const storage: T4RelayAuthStorage = {
      readSession: async () => {
        if (locked) {
          throw new Error("Keychain interaction not allowed while device is locked");
        }
        return storedSession;
      },
      writeSession: async () => undefined,
    };

    const authClient = new T4RelayAuthClient({
      relayUrl: relayOrigin,
      clientId: "t4-mobile",
      storage,
      fetchImpl: vi.fn<typeof fetch>(),
    });
    const relayClerk = createRelayClerk({ authClient });

    const activated: Array<string> = [];
    const expired: Array<string | null> = [];
    const cleanedUp: Array<string | null> = [];
    const accountService = createCloudAccountService({
      deactivate: () => undefined,
      detach: () => undefined,
      cleanUp: async ({ accountId }) => {
        cleanedUp.push(accountId);
      },
      onSessionExpired: async ({ accountId }) => {
        expired.push(accountId);
      },
      activate: ({ accountId }) => {
        activated.push(accountId);
      },
    });
    const detach = accountService.attach(relayClerk);

    await relayClerk.load();
    await flushQueue();
    expect(relayClerk.status).toBe("error");
    expect(relayClerk.client).toBeNull();
    expect(expired).toEqual([]);
    expect(cleanedUp).toEqual([]);

    locked = false;
    await relayClerk.__internal_reloadInitialResources();
    await flushQueue();
    expect(relayClerk.status).toBe("ready");
    expect(relayClerk.client?.id).toBe("t4_relay_client");
    expect(activated).toEqual(["t4u_1"]);
    expect(expired).toEqual([]);
    expect(cleanedUp).toEqual([]);

    detach();
    relayClerk.dispose();
  });

  it("rethrows transient refresh failures from getToken instead of returning null", async () => {
    const relayOrigin = "https://relay.example.com";
    const { storage, sessions } = createMemoryStorage({
      relayOrigin,
      refreshToken: "t4rt_transient",
      accessToken: "valid_access",
      accessTokenExpiresAtMs: 9_999_999_999_999,
      sessionId: "t4s_transient",
      user: { id: "t4u_1", email: "user@example.com", name: "User", picture: null },
    });

    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("Network temporarily unreachable");
    });

    const authClient = new T4RelayAuthClient({
      relayUrl: relayOrigin,
      clientId: "t4-mobile",
      storage,
      fetchImpl: fetchMock,
    });
    const relayClerk = createRelayClerk({ authClient });

    await relayClerk.load();
    expect(relayClerk.status).toBe("ready");

    // Expire access token so getToken must refresh over the network.
    const current = sessions.get(relayOrigin)!;
    sessions.set(relayOrigin, { ...current, accessTokenExpiresAtMs: 1_000 });
    await authClient.syncFromStorage();

    await expect(relayClerk.session!.getToken({ template: "t3-relay" })).rejects.toThrow(
      "Network temporarily unreachable",
    );
    // Session must remain intact locally for automatic retry once network recovers.
    expect(sessions.get(relayOrigin)?.refreshToken).toBe("t4rt_transient");
    expect(relayClerk.user?.id).toBe("t4u_1");

    relayClerk.dispose();
  });
});

it("keeps devices on proxy failures and only removes a session after a confirmed revoke and re-read", async () => {
  const relayOrigin = "https://relay.test";
  const { storage } = createMemoryStorage({
    relayOrigin,
    refreshToken: "test-refresh",
    accessToken: "test-access",
    accessTokenExpiresAtMs: Date.UTC(2099, 0, 1),
    sessionId: "current",
    user: { id: "account", email: "user@example.test", name: "User", picture: null },
  });
  const date = "2026-01-01T00:00:00.000Z";
  const sessions = [
    {
      id: "other",
      clientId: "t4-mobile",
      deviceLabel: null,
      createdAt: date,
      lastUsedAt: date,
      idleExpiresAt: date,
      absoluteExpiresAt: date,
      current: false,
    },
  ];
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ sessions }))
    .mockResolvedValueOnce(new Response("<html/>"))
    .mockResolvedValueOnce(Response.json({ ok: true, revoked: false }))
    .mockResolvedValueOnce(new Response("<html/>"))
    .mockResolvedValueOnce(Response.json({ ok: true, revoked: true }))
    .mockResolvedValueOnce(Response.json({ sessions: [] }));
  const client = new T4RelayAuthClient({
    relayUrl: relayOrigin,
    clientId: "t4-desktop",
    storage,
    fetchImpl,
  });
  await client.bootstrap();
  const store = relaySessions(client);
  await store.refresh("current");
  expect(fetchImpl).not.toHaveBeenCalled();
  await store.refresh();
  expect(store.snapshot()).toMatchObject({ items: sessions, error: null });
  await store.refresh();
  expect(store.snapshot()).toMatchObject({ items: sessions, error: "load" });
  for (let attempt = 0; attempt < 2; attempt++) {
    await store.refresh("other");
    expect(store.snapshot()).toMatchObject({ items: sessions, error: "revoke" });
  }
  await store.refresh("other");
  expect(store.snapshot()).toMatchObject({ items: [], error: null });
});

it("distinguishes an explicit lack of remote push from a legacy health check", async () => {
  const probe = (body: unknown) =>
    readRelayPushSupport("https://relay.example.test", new AbortController().signal, async () =>
      Response.json(body),
    );
  const health = { ok: true, service: "relay" };
  expect(await probe(health)).toBeUndefined();
  expect(
    await probe({ ...health, capabilities: { offlineWebhooks: false, remotePush: false } }),
  ).toBe(false);
});
