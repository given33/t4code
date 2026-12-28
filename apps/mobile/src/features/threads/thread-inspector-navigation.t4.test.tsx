// @vitest-environment jsdom
import * as NodeModule from "node:module";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const harness = vi.hoisted(() => ({
  dispatch: (_action: unknown) => {},
  getState: (): unknown => undefined,
  getRoute: (): unknown => undefined,
  inspectorSupported: true,
}));

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../layout/AdaptiveWorkspaceLayout", () => ({
  useWorkspacePaneState: () => ({ fileInspector: { supported: harness.inspectorSupported } }),
}));
vi.mock("@react-navigation/native", async () => {
  const { createRequire } = await import("node:module");
  const requireNavigation = createRequire(
    createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
  );
  return {
    StackActions: requireNavigation("@react-navigation/routers").StackActions,
    useNavigation: () => ({ dispatch: harness.dispatch, getState: harness.getState }),
    useRoute: () => harness.getRoute(),
  };
});

import { useOpenOrReturnToThread } from "./thread-inspector-navigation";

const requireNavigation = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@react-navigation/native/package.json"),
);
const { StackRouter, StackActions } = requireNavigation("@react-navigation/routers") as {
  StackRouter: typeof import("@react-navigation/native").StackRouter;
  StackActions: typeof import("@react-navigation/native").StackActions;
};

function setup() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const router = StackRouter({});
  const options = {
    routeNames: ["Home", "Thread", "PullRequest", "PullRequestFile", "Issue"],
    routeParamList: {},
    routeGetIdList: {},
  };
  let state = router.getInitialState(options);
  const dispatch = (action: Parameters<typeof router.getStateForAction>[1]) => {
    const next = router.getStateForAction(state, action, options);
    if (!next) throw new Error(`Rejected ${action.type}`);
    state = router.getRehydratedState(next, options);
  };
  harness.dispatch = (action) => dispatch(action as Parameters<typeof dispatch>[0]);
  harness.getState = () => state;
  harness.getRoute = () => state.routes.at(-1);
  const source = { environmentId: "remote-environment", threadId: "parent" };
  dispatch(StackActions.push("Thread", { ...source, prompt: "retained prompt" }));
  const parentKey = state.routes.at(-1)!.key;
  let openOrReturnToThread: ReturnType<typeof useOpenOrReturnToThread>;
  function Probe() {
    const openOrReturn = useOpenOrReturnToThread();
    useLayoutEffect(() => {
      openOrReturnToThread = openOrReturn;
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  return {
    source,
    parentKey,
    dispatch,
    get state() {
      return state;
    },
    openOrReturn(thread: Parameters<typeof openOrReturnToThread>[0]) {
      act(() => openOrReturnToThread(thread));
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

it("pops back to the originating thread from a pull request, nested PR stack/diff, or issue instead of pushing a duplicate", () => {
  using screen = setup();
  screen.dispatch(StackActions.push("PullRequest", { number: 1 }));
  screen.dispatch(StackActions.push("PullRequest", { number: 2 }));
  screen.dispatch(StackActions.push("PullRequestFile", { number: 2, filePath: "a.ts" }));
  screen.openOrReturn(screen.source);
  expect(screen.state.routes.map((route) => route.name)).toEqual(["Home", "Thread"]);
  expect(screen.state.routes.at(-1)).toMatchObject({
    key: screen.parentKey,
    params: { ...screen.source, prompt: "retained prompt" },
  });

  screen.dispatch(StackActions.push("Issue", { issueKey: "T4-1" }));
  screen.openOrReturn(screen.source);
  expect(screen.state.routes.map((route) => route.name)).toEqual(["Home", "Thread"]);
  expect(screen.state.routes.at(-1)?.key).toBe(screen.parentKey);
});

it("pushes a new thread screen from a pull request or issue when targeting a different thread or with no thread below", () => {
  using screen = setup();
  screen.dispatch(StackActions.push("PullRequest", { number: 1 }));
  const other = { ...screen.source, threadId: "other-thread" };
  screen.openOrReturn(other);
  expect(screen.state.routes.map((route) => route.name)).toEqual([
    "Home",
    "Thread",
    "PullRequest",
    "Thread",
  ]);
  expect(screen.state.routes.at(-1)?.params).toMatchObject(other);

  screen.dispatch(StackActions.popToTop());
  screen.dispatch(StackActions.push("PullRequest", { number: 1 }));
  screen.openOrReturn(screen.source);
  expect(screen.state.routes.map((route) => route.name)).toEqual(["Home", "PullRequest", "Thread"]);
  expect(screen.state.routes.at(-1)?.params).toMatchObject(screen.source);
});
