import type { CollisionDetection } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import { describe, expect, it } from "vite-plus/test";

import { createSidebarCollisionDetection, createSidebarSortingStrategy } from "./Sidebar.drag";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const thread = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});
const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
const pinnedHeader = marker("pinned-header");
const divider = marker("pinned-divider");
const settledHeader = marker("settled-header");
const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

function layout(
  items: readonly SidebarListItem[],
  active: string,
  over: string,
  scale = 1,
  cardHeight = 82,
) {
  let top = 100;
  const rects = items.map((item) => {
    const boundary =
      item.kind === "marker" &&
      (item.marker === "pinned-header" || item.marker === "pinned-divider");
    const height =
      item.kind === "group" || (item.kind === "thread" && item.group !== undefined)
        ? 36 * scale
        : item.kind === "thread"
          ? (item.section === "pinned" || item.section === "active" ? cardHeight : 36) * scale
          : boundary
            ? 24 * scale
            : (item.marker.endsWith("placeholder") ? 0 : 32) * scale;
    const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
    top += height + (boundary || height === 0 ? 0 : 1);
    return rect;
  });
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === active);
  return {
    activeIndex,
    overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
    activeNodeRect: rects[activeIndex]!,
    rects,
    index: 0,
  } satisfies Parameters<SortingStrategy>[0];
}

function preview(
  input: Parameters<typeof createSidebarSortingStrategy>[0],
  active: string,
  over: string,
  scale = 1,
) {
  const strategy = createSidebarSortingStrategy(input);
  const args = layout(input.items, active, over, scale);
  return new Map(
    input.items.map((item, index) => [sidebarListItemId(item), strategy({ ...args, index })]),
  );
}

describe("sidebar drag (T4)", () => {
  it("falls back to source if an unsupported target has no valid container", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("source", "active"),
      thread("blocked", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex, overIndex } = layout(items, "source", "blocked");
    const collisionRect = rects[overIndex]!;
    const args = {
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: collisionRect } },
      },
      collisionRect,
      droppableRects: new Map(items.map((item, index) => [sidebarListItemId(item), rects[index]!])),
      droppableContainers: items
        .map((item, index) => ({
          id: sidebarListItemId(item),
          key: sidebarListItemId(item),
          disabled: false,
          data: { current: {} },
          node: { current: null },
          rect: { current: rects[index]! },
        }))
        .filter((container) => container.id !== "source"),
      pointerCoordinates: null,
    } satisfies Parameters<CollisionDetection>[0];

    const detector = createSidebarCollisionDetection(() => false);
    expect(detector(args)).toEqual([{ id: "source" }]);
  });

  it("keeps a top Working shelf in place while dragging an Active row into a thread group", () => {
    const items: SidebarListItem[] = [
      pinnedHeader,
      divider,
      marker("working-header"),
      thread("w1", "working"),
      marker("active-placeholder"),
      { kind: "group", key: "heading", section: "active", group: "G" },
      { kind: "thread", key: "g1", section: "active", group: "G" },
      { kind: "thread", key: "g2", section: "active", group: "G" },
      thread("a", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const result = preview({ items, settledOrder: [], settledExpanded: true }, "a", "g1");
    expect(result.get(sidebarMarkerId("working-header"))).toEqual(stationary);
    expect(result.get("w1")).toEqual(stationary);
    expect(result.get("heading")).toEqual(stationary);
    expect(result.get("g1")?.y).toBe(83);
    expect(result.get("g2")?.y).toBe(83);

    const { rects, activeIndex } = layout(items, "a", "g1");
    const sourceRect = rects[activeIndex]!;
    const g1Rect = rects[items.findIndex((item) => sidebarListItemId(item) === "g1")]!;
    const settledRect = rects[items.findIndex((item) => item === settledHeader)]!;
    const dividerRect = rects[items.findIndex((item) => item === divider)]!;
    const detect = createSidebarCollisionDetection(
      (id) => resolveSidebarDropTarget(items, "a", id) !== null,
      { items, activationY: sourceRect.top + sourceRect.height / 2 },
    );
    const center = g1Rect.top + g1Rect.height / 2;
    const collisionRect = {
      ...sourceRect,
      top: center - sourceRect.height / 2,
      bottom: center + sourceRect.height / 2,
    };
    const hit = detect({
      active: {
        id: "a",
        data: { current: {} },
        rect: { current: { initial: sourceRect, translated: collisionRect } },
      },
      collisionRect,
      pointerCoordinates: { x: 130, y: center },
      droppableRects: new Map(items.map((item, index) => [sidebarListItemId(item), rects[index]!])),
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: {
          current:
            item === divider
              ? ({
                  querySelector: () => ({ getBoundingClientRect: () => dividerRect }),
                } as unknown as HTMLElement)
              : item === settledHeader
                ? ({ getBoundingClientRect: () => settledRect } as unknown as HTMLElement)
                : null,
        },
        rect: { current: rects[index]! },
      })),
    });
    expect(hit[0]?.id).toBe("g1");
  });
});
