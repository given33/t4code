import { useAuth, useClerk, UserButton, useUser } from "@clerk/react";
import { InternalClerkProvider } from "@clerk/react/internal";
import {
  createRelayClerk,
  T4_RELAY_SYNTHETIC_PUBLISHABLE_KEY,
  T4RelayAuthClient,
  type PersistedT4RelaySession,
} from "@t3tools/client-runtime/t4/auth";
import { useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

type ClerkProp = NonNullable<ComponentProps<typeof InternalClerkProvider>["Clerk"]>;

function ConsumerProbe(props: { readonly onToken: (token: string | null) => void }) {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const { user } = useUser();
  const clerk = useClerk();
  const [tokenState, setTokenState] = useState<string>("idle");

  return (
    <div>
      <span data-testid="loaded">{String(isLoaded)}</span>
      <span data-testid="signed-in">{String(isSignedIn)}</span>
      <span data-testid="user-id">{userId ?? "none"}</span>
      <span data-testid="email">{user?.primaryEmailAddress?.emailAddress ?? "none"}</span>
      <span data-testid="token-state">{tokenState}</span>
      <button
        type="button"
        data-testid="fetch-token"
        onClick={() => {
          void getToken({ template: "t3-relay" }).then((token) => {
            props.onToken(token);
            setTokenState(token ?? "null");
          });
        }}
      >
        Token
      </button>
      <button
        type="button"
        data-testid="sign-out"
        onClick={() => {
          void clerk.signOut();
        }}
      >
        Sign out
      </button>
      <UserButton />
    </div>
  );
}

describe("RelayClerk inside real InternalClerkProvider contract", () => {
  it("satisfies useAuth, useUser, useClerk, session.getToken, signOut, and UserButton mounting", async () => {
    const relayOrigin = "https://relay.contract.test";
    let stored: PersistedT4RelaySession | null = {
      relayOrigin,
      refreshToken: "t4rt_contract",
      accessToken: "t4_jwt_contract_123",
      accessTokenExpiresAtMs: Number.MAX_SAFE_INTEGER,
      sessionId: "t4s_contract",
      user: {
        id: "t4u_contract",
        email: "contract@example.com",
        name: "Contract User",
        picture: null,
      },
    };
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const mountedNodes: Array<HTMLElement> = [];
    const authClient = new T4RelayAuthClient({
      relayUrl: relayOrigin,
      clientId: "t4-web",
      storage: {
        readSession: async () => stored,
        writeSession: async (_origin, next) => {
          stored = next;
        },
      },
      fetchImpl: fetchMock,
    });
    const relayClerk = createRelayClerk({
      authClient,
      onMountUserButton: (node) => {
        mountedNodes.push(node);
      },
    });

    const receivedTokens: Array<string | null> = [];
    await using screen = await render(
      <InternalClerkProvider
        publishableKey={T4_RELAY_SYNTHETIC_PUBLISHABLE_KEY}
        Clerk={relayClerk as unknown as ClerkProp}
        standardBrowser={false}
        experimental={{ runtimeEnvironment: "headless" }}
      >
        <ConsumerProbe onToken={(token) => receivedTokens.push(token)} />
      </InternalClerkProvider>,
    );

    await expect.element(screen.getByTestId("loaded")).toHaveTextContent("true");
    await expect.element(screen.getByTestId("signed-in")).toHaveTextContent("true");
    await expect.element(screen.getByTestId("user-id")).toHaveTextContent("t4u_contract");
    await expect.element(screen.getByTestId("email")).toHaveTextContent("contract@example.com");
    expect(mountedNodes.length).toBeGreaterThanOrEqual(1);

    await screen.getByTestId("fetch-token").click();
    await expect
      .element(screen.getByTestId("token-state"))
      .toHaveTextContent("t4_jwt_contract_123");
    expect(receivedTokens).toEqual(["t4_jwt_contract_123"]);

    await screen.getByTestId("sign-out").click();
    await expect.element(screen.getByTestId("signed-in")).toHaveTextContent("false");
    expect(stored).toBeNull();

    relayClerk.dispose();
  });
});
