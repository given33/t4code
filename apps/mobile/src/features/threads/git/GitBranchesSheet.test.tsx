import type { VcsListRefsInput, VcsListRefsResult, VcsRef } from "@t3tools/contracts/git";
import { RegistryContext } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useLayoutEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type InputProps = {
  accessibilityLabel: string;
  value: string;
  onChangeText: (value: string) => void;
};
type ActionProps = { label: string; disabled?: boolean; onPress: () => void };
const state = vi.hoisted(() => ({
  rows: new Map<string, ActionProps>(),
  checkouts: [] as string[],
  pages: new Map<string, unknown>(),
  footer: undefined as string | undefined,
  // Requests this returns true for stay unanswered until the test sets their atom.
  holds: (_input: VcsListRefsInput): boolean => false,
  failures: (_input: VcsListRefsInput): Error | null => null,
  refName: null as string | null,
  branch: null as string | null,
  inputs: new Map<string, InputProps>(),
  actions: new Map<string, ActionProps>(),
  worktrees: [] as Array<{ baseBranch: string; newBranch: string }>,
  focused: true,
  goBackCalls: 0,
  gitResult: Promise.resolve<object | null>(null),
}));

// Holds a row or button for as long as it is mounted, with its latest props: React skips a child
// whose props did not change, so recording on each call would miss what is still on screen.
function useMounted(mounted: Map<string, ActionProps>, props: ActionProps) {
  useLayoutEffect(() => {
    mounted.set(props.label, props);
    return () => {
      if (mounted.get(props.label) === props) mounted.delete(props.label);
    };
  });
}

vi.mock("@react-navigation/native", () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({
    goBack: () => state.goBackCalls++,
    isFocused: () => state.focused,
  }),
}));
vi.mock("../../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../../../components/ui/FitSheet", () => ({
  FitSheet: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../../components/ui/FormSection", () => ({
  FormSection: ({ children }: { children: ReactNode }) => children,
  FormField: (props: InputProps) => {
    state.inputs.set(props.accessibilityLabel, props);
    return null;
  },
}));
vi.mock("../../../components/ui/ListSection", () => ({
  ListSection: (props: { children: ReactNode; footer?: string }) => {
    state.footer = props.footer;
    return props.children;
  },
}));
vi.mock("../../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: ActionProps) => {
    useMounted(state.rows, props);
    return null;
  },
}));
vi.mock("../../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: state.refName === null ? undefined : { isRepo: true, refName: state.refName },
  }),
}));
vi.mock("../../../state/use-thread-selection", () => ({
  useThreadSelection: () => ({
    selectedThread: { environmentId: "environment", branch: state.branch },
  }),
}));
vi.mock("../../../state/use-selected-thread-worktree", () => ({
  useSelectedThreadWorktree: () => ({
    selectedThreadCwd: "/repo",
    selectedThreadWorktreePath: null,
  }),
}));
vi.mock("../../../state/use-selected-thread-git-state", () => ({
  useSelectedThreadGitState: () => ({
    selectedThreadBranches: [{ name: "release/stable", worktreePath: null }],
    gitOperationLabel: null,
  }),
}));
vi.mock("../../../state/use-selected-thread-git-actions", () => ({
  useSelectedThreadGitActions: () => ({
    canChangeThreadBranch: true,
    onCreateSelectedThreadBranch: () => state.gitResult,
    onCheckoutSelectedThreadBranch: (name: string) => {
      state.checkouts.push(name);
      return state.gitResult;
    },
    onCreateSelectedThreadWorktree: (input: { baseBranch: string; newBranch: string }) => {
      state.worktrees.push(input);
      return state.gitResult;
    },
  }),
}));
vi.mock("../../../state/atom-registry", () => ({ appAtomRegistry: { refresh: () => {} } }));
vi.mock("../../../state/session", () => ({ environmentSession: {} }));
vi.mock("../../../state/presentation", () => ({ useEnvironmentPresentation: () => ({}) }));
vi.mock("../../../state/pull-requests", () => ({ composerPullRequests: {} }));
vi.mock("../../../state/projects", () => ({ projectEnvironment: {} }));
vi.mock("../../../state/orchestration", () => ({ orchestrationEnvironment: {} }));
vi.mock("../../../state/threads", () => ({ olderSettledThreads: {}, threadFamilies: {} }));
vi.mock("../../../state/vcs", () => ({
  vcsEnvironment: {
    branch: () => null,
    listRefs: ({ input }: { input: VcsListRefsInput }) => {
      const key = JSON.stringify(input);
      if (!state.pages.has(key)) {
        const failure = state.failures(input);
        state.pages.set(
          key,
          Atom.make(
            failure !== null
              ? AsyncResult.failure<VcsListRefsResult, Error>(Cause.fail(failure))
              : state.holds(input)
                ? AsyncResult.initial(true)
                : answer(input),
          ),
        );
      }
      return state.pages.get(key);
    },
  },
}));

const localRefs: VcsRef[] = [
  { name: "main", current: true, isDefault: true, isRemote: false, worktreePath: "/repo" },
  ...Array.from({ length: 104 }, (_, index) => ({
    name: `feature/branch-${String(index + 1).padStart(3, "0")}`,
    current: false,
    isDefault: false,
    isRemote: false,
    worktreePath: null,
  })),
];
const remoteRefs: VcsRef[] = Array.from({ length: 50 }, (_, index) => ({
  name: `origin/remote-${index + 1}`,
  current: false,
  isDefault: false,
  isRemote: true,
  worktreePath: null,
}));

// Pages refs the way the server's listRefs does: filtered by refKind, then sliced by cursor.
function listRefsPage(input: VcsListRefsInput): VcsListRefsResult {
  const refs =
    input.refKind === "local"
      ? localRefs
      : input.refKind === "remote"
        ? remoteRefs
        : [...localRefs, ...remoteRefs];
  const start = input.cursor ?? 0;
  const end = start + (input.limit ?? refs.length);
  return {
    refs: refs.slice(start, end),
    isRepo: true,
    hasPrimaryRemote: true,
    nextCursor: end < refs.length ? end : null,
    totalCount: refs.length,
  };
}

// Live ref lists stay waiting for later changes after their first page arrives.
function answer(input: VcsListRefsInput) {
  return AsyncResult.success(listRefsPage(input), { waiting: true });
}

vi.mock("./gitSheetComponents", () => ({
  SheetActionButton: (props: ActionProps) => {
    useMounted(state.actions, props);
    return null;
  },
}));

import { GitBranchesSheet } from "./GitBranchesSheet";

function setup(branch: string | null = null) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  state.refName = null;
  state.branch = branch;
  state.inputs.clear();
  state.rows.clear();
  state.checkouts = [];
  state.pages.clear();
  const registry = AtomRegistry.make();
  state.actions.clear();
  state.worktrees = [];
  state.gitResult = Promise.resolve(null);
  state.focused = true;
  state.goBackCalls = 0;
  const root = createRoot(document.createElement("div"));
  const render = () =>
    act(() => {
      root.render(
        <RegistryContext.Provider value={registry}>
          <GitBranchesSheet
            route={{ params: { environmentId: "environment", threadId: "thread" } }}
          />
        </RegistryContext.Provider>,
      );
    });
  render();
  return {
    registry,
    render,
    press(label: string) {
      act(() => state.actions.get(label)!.onPress());
    },
    edit(label: string, value: string) {
      act(() => state.inputs.get(label)!.onChangeText(value));
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      state.holds = () => false;
      state.failures = () => null;
    },
  };
}

it.each(["stale-branch"])(
  "uses the loaded checkout branch when thread metadata is %s",
  (branch) => {
    using screen = setup(branch);
    screen.edit("Worktree branch name", "feature/new-worktree");
    state.refName = "release/stable";
    screen.render();
    screen.press("Create worktree");
    expect(state.worktrees).toEqual([
      { baseBranch: "release/stable", newBranch: "feature/new-worktree" },
    ]);
  },
);

it.each(["custom-base"])("preserves an edited base %j when status arrives", (base) => {
  using screen = setup();
  screen.edit("Worktree base branch", base);
  screen.edit("Worktree branch name", "feature/new-worktree");
  state.refName = "release/stable";
  screen.render();
  expect(state.inputs.get("Worktree base branch")!.value).toBe(base);
  expect(state.actions.get("Create worktree")!.disabled).toBe(base === "");
  screen.press("Create worktree");
  expect(state.worktrees).toEqual(
    base === "" ? [] : [{ baseBranch: base, newBranch: "feature/new-worktree" }],
  );
});

it("reaches local branches past the first page and checks them out", async () => {
  using screen = setup();
  expect(state.rows.size).toBe(100);
  expect(state.rows.has("feature/branch-100")).toBe(false);
  expect(state.footer).toBeUndefined();

  state.holds = (input) => input.cursor === 100;
  act(() => state.actions.get("Load more")!.onPress());
  screen.render();
  expect(state.actions.get("Load more")!.disabled).toBe(true);

  const [secondPageKey, secondPage] = [...state.pages].find(
    ([key]) => (JSON.parse(key) as VcsListRefsInput).cursor === 100,
  )!;
  act(() =>
    screen.registry.set(
      secondPage as Atom.Writable<AsyncResult.AsyncResult<VcsListRefsResult>>,
      answer(JSON.parse(secondPageKey) as VcsListRefsInput),
    ),
  );
  screen.render();
  expect(state.rows.size).toBe(105);
  expect([...state.rows.keys()].some((name) => name.startsWith("origin/"))).toBe(false);
  expect(state.actions.has("Load more")).toBe(false);
  await act(async () => state.rows.get("feature/branch-104")!.onPress());
  expect(state.checkouts).toEqual(["feature/branch-104"]);
});

it("keeps the loaded branches, shows the error and stops paging when the next page fails", () => {
  state.failures = (input) => (input.cursor === 100 ? new Error("Page two failed.") : null);
  using sheet = setup();
  act(() => state.actions.get("Load more")!.onPress());
  sheet.render();
  expect(state.rows.size).toBe(100);
  expect(state.footer).toBe("Page two failed.");
  expect(state.actions.has("Load more")).toBe(false);
});
