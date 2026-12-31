import { page, userEvent } from "vite-plus/test/browser";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render, stubGlobal } from "../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  updateClientSettings,
} from "../hooks/useSettings";
import { usePanelAnimationSettings, usePanelNavigationSuppression } from "../panelAnimations";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { SidebarFooter, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("../env", () => ({ isElectron: true }));
vi.mock("./Sidebar", () => ({ default: () => null }));
vi.mock("./BackgroundThreadAnnouncer", () => ({ BackgroundThreadAnnouncer: () => null }));
vi.mock("./sidebar/SidebarChrome", () => ({ SidebarBrandWidthProbe: () => null }));
const storedSettings = vi.hoisted(() => ({ current: Promise.resolve<unknown>(null) }));

vi.mock("../localApi", () => ({
  ensureLocalApi: () => ({
    persistence: {
      getClientSettings: () => storedSettings.current,
      setClientSettings: async () => undefined,
    },
  }),
}));

function setup(historySwipeNavigation: boolean) {
  storedSettings.current = Promise.resolve(null);
  __resetClientSettingsPersistenceForTests();
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, historySwipeNavigation });
}

function wheel(deltaX: number) {
  window.dispatchEvent(new WheelEvent("wheel", { deltaX, clientY: 200 }));
}

describe("desktop history swipe navigation", () => {
  it.each(["back", "forward"] as const)(
    "disables %s swipes and can re-enable them without reloading",
    async (direction) => {
      setup(false);
      using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
      using _available = vi
        .spyOn(window.navigation, direction === "back" ? "canGoBack" : "canGoForward", "get")
        .mockReturnValue(true);
      await using screen = await render(<AppSidebarLayout>Thread</AppSidebarLayout>);
      using navigate = vi.spyOn(window.history, direction).mockImplementation(() => undefined);
      const deltaX = direction === "back" ? -140 : 140;

      await act(() => {
        wheel(deltaX);
        wheel(0);
      });
      expect(navigate).not.toHaveBeenCalled();
      await expect.element(screen.getByTestId("history-swipe-indicator")).not.toBeInTheDocument();

      await act(() => updateClientSettings({ historySwipeNavigation: true }));
      await act(() => wheel(deltaX));
      await expect.element(screen.getByTestId("history-swipe-indicator")).toBeInTheDocument();

      await act(() => updateClientSettings({ historySwipeNavigation: false }));
      await expect.element(screen.getByTestId("history-swipe-indicator")).not.toBeInTheDocument();
      await act(() => wheel(0));
      expect(navigate).not.toHaveBeenCalled();

      await act(() => updateClientSettings({ historySwipeNavigation: true }));
      await act(() => {
        wheel(deltaX);
        wheel(0);
      });
      expect(navigate).toHaveBeenCalledOnce();
    },
  );

  it("keeps swipes off until the saved settings load", async () => {
    const saved = Promise.withResolvers<unknown>();
    storedSettings.current = saved.promise;
    __resetClientSettingsPersistenceForTests();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    using _available = vi.spyOn(window.navigation, "canGoBack", "get").mockReturnValue(true);
    await using _screen = await render(<AppSidebarLayout>Thread</AppSidebarLayout>);
    using navigate = vi.spyOn(window.history, "back").mockImplementation(() => undefined);

    await act(() => {
      wheel(-140);
      wheel(0);
    });
    expect(navigate).not.toHaveBeenCalled();

    saved.resolve({ historySwipeNavigation: false });
    await act(() => saved.promise);
    await act(() => {
      wheel(-140);
      wheel(0);
    });
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });

  it("aligns the sidebar toggle icon with the sidebar icon column on Linux", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    document.documentElement.classList.add("wco");
    const previousFontSize = document.documentElement.style.fontSize;
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <div className="fixed bottom-0 left-0 w-64">
            <SidebarFooter>
              <SidebarMenu className="flex-row items-center">
                <SidebarMenuItem>
                  <SidebarMenuButton aria-label="Settings" size="icon">
                    <svg className="size-4" data-testid="footer-icon" />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarFooter>
          </div>
        </AppSidebarLayout>,
      );

      const triggerIcon = screen.container.querySelector<SVGElement>(
        '[data-sidebar="trigger"] svg',
      )!;
      const footerIcon = screen.container.querySelector<SVGElement>('[data-testid="footer-icon"]')!;

      for (const fontSize of [16, 18]) {
        document.documentElement.style.fontSize = `${fontSize}px`;
        await vi.waitFor(() => {
          const triggerRect = triggerIcon.getBoundingClientRect();
          const footerRect = footerIcon.getBoundingClientRect();
          expect(triggerRect.left + triggerRect.width / 2).toBeCloseTo(
            footerRect.left + footerRect.width / 2,
            1,
          );
        });
      }

      document.documentElement.style.fontSize = "16px";
      await page.viewport(375, 800);
      await vi.waitFor(() => {
        const mobileTriggerRect = triggerIcon.getBoundingClientRect();
        const mobileFooterRect = footerIcon.getBoundingClientRect();
        expect(mobileTriggerRect.left + mobileTriggerRect.width / 2).toBeCloseTo(
          mobileFooterRect.left + mobileFooterRect.width / 2,
          1,
        );
      });
    } finally {
      document.documentElement.classList.remove("wco");
      document.documentElement.style.fontSize = previousFontSize;
    }
  });
});

describe("utility page Escape exit", () => {
  it.each(["/pull-requests", "/issues", "/board", "/todos"] as const)(
    "returns to the main app view when pressing Escape on %s",
    async (pathname) => {
      await using screen = await render(<AppSidebarLayout>Utility page</AppSidebarLayout>, {
        router: pathname,
      });
      const navigate = vi.spyOn(screen.router!, "navigate");

      await userEvent.keyboard("{Escape}");

      expect(navigate).toHaveBeenCalledWith({ href: expect.any(String) });
    },
  );
});

function PanelAnimationReader() {
  return (
    <output data-panel-animation-reader="">{String(usePanelAnimationSettings().active)}</output>
  );
}

function SuppressionProbe(props: { readonly navigationKey: string; readonly animated: boolean }) {
  return (
    <output>{String(usePanelNavigationSuppression(props.navigationKey, props.animated))}</output>
  );
}

function ShellRoute() {
  return (
    <AppSidebarLayout>
      <PanelAnimationReader />
      <Outlet />
    </AppSidebarLayout>
  );
}

/** Every value `read` took on after this call, in order; frames may pass between assertions. */
function recordChanges(target: Element, read: () => string | null) {
  const seen: Array<string | null> = [];
  let last = read();
  const observer = new MutationObserver(() => {
    const next = read();
    if (next !== last) seen.push(next);
    last = next;
  });
  observer.observe(target, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  return { seen, [Symbol.dispose]: () => observer.disconnect() };
}

describe("panel animations across a navigation", () => {
  it("stay on until the next route renders, then hold off until it has painted", async () => {
    await page.viewport(1280, 800);
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, panelAnimationDurationMs: 200 });
    const loaded = Promise.withResolvers<null>();
    const root = createRootRoute({ component: ShellRoute });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/", component: () => <p>First</p> }),
        createRoute({
          getParentRoute: () => root,
          path: "/next",
          loader: () => loaded.promise,
          component: () => <p>Next</p>,
        }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
      disableGlobalCatchBoundary: true,
    });
    await using screen = await render(<RouterProvider router={router} />, {
      router: false, // the routes under test are this router's
    });
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;
    const reader = screen.container.querySelector("[data-panel-animation-reader]")!;
    await vi.waitFor(() => {
      expect(wrapper.getAttribute("data-panel-animations")).toBe("true");
      expect(reader.textContent).toBe("true");
    });
    using attribute = recordChanges(wrapper, () => wrapper.getAttribute("data-panel-animations"));
    using context = recordChanges(reader, () => reader.textContent);

    let navigation = Promise.resolve();
    await act(() => {
      navigation = router.navigate({ href: "/next" });
    });
    expect(router.state.location.pathname).toBe("/next");
    await expect.element(screen.getByText("First")).toBeInTheDocument();
    expect([attribute.seen, context.seen]).toEqual([[], []]);

    await act(async () => {
      loaded.resolve(null);
      await navigation;
    });
    await expect.element(screen.getByText("Next")).toBeInTheDocument();
    await vi.waitFor(() =>
      expect([attribute.seen, context.seen]).toEqual([
        ["false", "true"],
        ["false", "true"],
      ]),
    );
  });

  it("are never held off while they are switched off", async () => {
    await using screen = await render(<SuppressionProbe navigationKey="/a" animated={false} />);
    const output = screen.container.querySelector("output")!;
    expect(output.textContent).toBe("false");
    using suppressed = recordChanges(output, () => output.textContent);
    await screen.rerender(<SuppressionProbe navigationKey="/b" animated={false} />);
    expect(suppressed.seen).toEqual([]);
  });
});

// regression: #19079
it("disables macOS window dragging in native fullscreen and restores it on exit", async () => {
  using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  let setFullscreen: (fullscreen: boolean) => void;
  using _bridge = stubGlobal("desktopBridge", {
    onTrackpadScrollBegin: () => () => {},
    onTrackpadScrollEnd: () => () => {},
    getWindowFullscreenState: () => true,
    onWindowFullscreenStateChange: (listener: (fullscreen: boolean) => void) => {
      setFullscreen = listener;
      return () => {};
    },
    onMenuAction: () => () => {},
  });
  await using screen = await render(
    <AppSidebarLayout>
      <header className="drag-region" />
    </AppSidebarLayout>,
  );
  const titlebar = screen.getByRole("banner").element();
  const region = () => getComputedStyle(titlebar).getPropertyValue("-webkit-app-region");
  expect(region()).not.toBe("drag");
  await act(() => setFullscreen(false));
  expect(region()).toBe("drag");
});

it("leaves Pull requests on plain Escape, not on Shift+Escape or a dialog's Escape", async () => {
  await page.viewport(1280, 800);
  const layout = (dialog: boolean) => (
    <AppSidebarLayout>
      <button type="button">Outside</button>
      {dialog && (
        <div role="dialog" aria-modal="true">
          <button type="button">Inside</button>
        </div>
      )}
    </AppSidebarLayout>
  );
  await using screen = await render(layout(true), { router: "/pull-requests" });
  const router = screen.router!;
  using navigate = vi.spyOn(router, "navigate");

  await userEvent.click(screen.getByRole("button", { name: "Inside" }));
  await userEvent.keyboard("{Escape}");
  expect(navigate).not.toHaveBeenCalled();

  await screen.rerender(layout(false));
  await userEvent.click(screen.getByRole("button", { name: "Outside" }));
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
  expect(navigate).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
});
