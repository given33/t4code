import "../../index.css";

import { T4RelayAuthClient, type PersistedT4RelaySession } from "@t3tools/client-runtime/t4/auth";
import type { T4RelayAuthSessionRecord } from "@t3tools/shared/t4RelayAuth";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { T4RelayAccountModal } from "./T4RelayAccountModal";
import { T4UserButtonBadge } from "./T4RelayManagedAuthShell";

function createTestAuthClient(sessions: ReadonlyArray<T4RelayAuthSessionRecord>) {
  const relayOrigin = "https://relay.example.test";
  let stored: PersistedT4RelaySession | null = {
    relayOrigin,
    refreshToken: "t4rt_modal_test",
    accessToken: "t4_jwt_modal_test",
    accessTokenExpiresAtMs: Date.UTC(2099, 0, 1),
    sessionId: "t4s_current",
    user: {
      id: "t4u_modal",
      email: "ethan@example.com",
      name: "Ethan Zhao",
      picture: null,
    },
  };
  let activeSessions = [...sessions];

  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/auth/sessions") && (!init?.method || init.method === "GET")) {
      return new Response(JSON.stringify({ sessions: activeSessions }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/auth/sessions/") && init?.method === "DELETE") {
      const revokedId = url.split("/auth/sessions/")[1] ?? "";
      activeSessions = activeSessions.filter((item) => item.id !== revokedId);
      return new Response(JSON.stringify({ ok: true, revoked: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });

  const authClient = new T4RelayAuthClient({
    relayUrl: relayOrigin,
    clientId: "t4-desktop",
    storage: {
      readSession: async () => stored,
      writeSession: async (_origin, next) => {
        stored = next;
      },
    },
    fetchImpl: fetchMock,
  });

  return { authClient, user: stored.user };
}

describe("T4RelayAccountModal and T4UserButtonBadge layout", () => {
  it("aligns the sidebar account avatar center to x=18px and renders name without exposing email", async () => {
    await page.viewport(1280, 800);
    const onClick = vi.fn();

    await using screen = await render(
      <div className="w-60 p-2">
        <T4UserButtonBadge
          user={{
            id: "t4u_modal",
            email: "ethan@example.com",
            name: "Ethan Zhao",
            picture: null,
          }}
          onClick={onClick}
        />
      </div>,
    );

    const button = screen.getByTestId("t4-sidebar-account-button");
    await expect.element(button).toBeVisible();
    await expect.element(screen.getByText("Ethan Zhao")).toBeVisible();
    await expect.element(screen.getByText("ethan@example.com")).not.toBeInTheDocument();

    const buttonEl = button.element();
    const avatarEl = buttonEl.querySelector("span");
    expect(avatarEl).not.toBeNull();
    const buttonRect = buttonEl.getBoundingClientRect();
    const avatarRect = avatarEl!.getBoundingClientRect();
    const avatarCenterFromButtonLeft = avatarRect.left - buttonRect.left + avatarRect.width / 2;
    expect(Math.abs(buttonRect.height - 32)).toBeLessThanOrEqual(1);
    expect(Math.abs(avatarRect.width - 16)).toBeLessThanOrEqual(1);
    expect(Math.abs(avatarCenterFromButtonLeft - 18)).toBeLessThanOrEqual(1);

    await button.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps Close and Sign out separated and aligns Refresh flush with row action buttons", async () => {
    await page.viewport(1280, 800);
    const { authClient, user } = createTestAuthClient([
      {
        id: "t4s_current",
        clientId: "t4-desktop",
        deviceLabel: "MacBook Pro (Work)",
        createdAt: "2026-12-01T10:00:00.000Z",
        lastUsedAt: "2026-12-07T08:00:00.000Z",
        idleExpiresAt: "2027-01-07T08:00:00.000Z",
        absoluteExpiresAt: "2027-03-07T08:00:00.000Z",
        current: true,
      },
      {
        id: "t4s_phone",
        clientId: "t4-mobile",
        deviceLabel: "iPhone (iOS)",
        createdAt: "2026-12-02T10:00:00.000Z",
        lastUsedAt: "2026-12-07T07:30:00.000Z",
        idleExpiresAt: "2027-01-07T07:30:00.000Z",
        absoluteExpiresAt: "2027-03-07T07:30:00.000Z",
        current: false,
      },
    ]);
    await authClient.syncFromStorage();

    const onOpenChange = vi.fn();
    const onSignOut = vi.fn(async () => undefined);

    await using _screen = await render(
      <T4RelayAccountModal
        open
        onOpenChange={onOpenChange}
        initialTab="sessions"
        authClient={authClient}
        user={user}
        onSignOut={onSignOut}
      />,
    );

    await expect.element(page.getByText("MacBook Pro (Work)")).toBeVisible();
    await expect.element(page.getByText("This device")).toBeVisible();
    await expect.element(page.getByText("iPhone (iOS)")).toBeVisible();

    const refreshButton = page.getByRole("button", { name: "Refresh" }).element();
    const revokeButtons = Array.from(document.querySelectorAll("button")).filter(
      (el) => el.textContent?.trim() === "Revoke",
    );
    expect(revokeButtons.length).toBe(1);

    const refreshRect = refreshButton.getBoundingClientRect();
    const firstRevokeRect = revokeButtons[0]!.getBoundingClientRect();
    expect(Math.abs(refreshRect.right - firstRevokeRect.right)).toBeLessThanOrEqual(1);

    const visibleCloseButton = Array.from(
      document.querySelectorAll<HTMLButtonElement>('button[aria-label="Close"]'),
    ).find((el) => el.getBoundingClientRect().width > 0);
    const visibleSignOutButton = Array.from(
      document.querySelectorAll<HTMLButtonElement>("button"),
    ).find((el) => el.textContent?.includes("Sign out") && el.getBoundingClientRect().width > 0);
    expect(visibleCloseButton).toBeDefined();
    expect(visibleSignOutButton).toBeDefined();

    const closeRect = visibleCloseButton!.getBoundingClientRect();
    const signOutRect = visibleSignOutButton!.getBoundingClientRect();
    const overlaps =
      closeRect.left < signOutRect.right &&
      closeRect.right > signOutRect.left &&
      closeRect.top < signOutRect.bottom &&
      closeRect.bottom > signOutRect.top;
    expect(overlaps).toBe(false);
    expect(signOutRect.right).toBeLessThan(closeRect.left);

    await page.getByRole("button", { name: "Revoke" }).click();
    await expect.element(page.getByText("iPhone (iOS)")).not.toBeInTheDocument();
    await expect.element(page.getByText("MacBook Pro (Work)")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Revoke" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect.poll(() => onSignOut.mock.calls.length).toBe(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
