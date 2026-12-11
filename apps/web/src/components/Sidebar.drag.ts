import { closestCenter, type CollisionDetection, type Modifier } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  isNestedSidebarListItem,
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
const hidden = { ...stationary, scaleY: 0 };
// A row re-renders when its transform is a new object. Most rows keep their offset when the drop
// slot changes, so each offset has one object.
const offsets = new Map<number, typeof stationary>([[0, stationary]]);
function offsetBy(y: number) {
  let offset = offsets.get(y);
  if (!offset) {
    if (offsets.size > 2000) offsets.clear();
    offsets.set(y, (offset = { ...stationary, y }));
  }
  return offset;
}
type Row = Exclude<SidebarListItem, { kind: "marker" }>;
type ThreadItem = Extract<SidebarListItem, { kind: "thread" }>;
type Layout = Parameters<SortingStrategy>[0];
const isCardSection = (section: SidebarSection) =>
  section === "pinned" || section === "active" || section === "working";
const isShelfHeader = (item: SidebarListItem | undefined) =>
  item?.kind === "marker" &&
  (item.marker === "completed-header" ||
    item.marker === "working-header" ||
    item.marker === "snoozed-header" ||
    item.marker === "settled-header");

const hasTopWorkingShelf = (items: readonly SidebarListItem[] | undefined) => {
  if (!items) return false;
  const workingIndex = items.findIndex(
    (item) => item.kind === "marker" && item.marker === "working-header",
  );
  const activeIndex = items.findIndex(
    (item) => item.kind === "marker" && item.marker === "active-placeholder",
  );
  return workingIndex >= 0 && activeIndex >= 0 && workingIndex < activeIndex;
};

const isBottomShelfHeader = (item: SidebarListItem | undefined, topWorkingShelf: boolean) =>
  item?.kind === "marker" &&
  (item.marker === "snoozed-header" ||
    item.marker === "settled-header" ||
    (!topWorkingShelf && item.marker === "working-header"));

const endsSection = (item: SidebarListItem) =>
  item.kind === "marker" && (item.marker === "pinned-divider" || isShelfHeader(item));

/**
 * The row a dragged group is over. A heading and its member rows move as one block, which can be
 * taller than the room it has to travel. So its leading edge picks the slot: the top edge on the
 * way up, the bottom edge on the way down. Crossing the middle of a row moves the block past it.
 * The block stays in its section, and its own members are not targets.
 */
function groupDragOver(
  items: readonly SidebarListItem[],
  heading: Extract<Row, { kind: "group" }>,
  { droppableRects: rects, collisionRect }: Parameters<CollisionDetection>[0],
  valid: (id: string) => boolean,
) {
  const home = rects.get(heading.key);
  if (!home) return heading.key;
  const start = items.indexOf(heading);
  let end = start + 1;
  let height = home.height;
  for (let item = items[end]; item?.kind === "thread" && item.group === heading.group;) {
    height = Math.max(height, (rects.get(item.key)?.bottom ?? home.bottom) - home.top);
    item = items[++end];
  }
  const up = collisionRect.top < home.top;
  const edge = collisionRect.top + (up ? 0 : height);
  // The rows whose middle the edge crossed, nearest first.
  const crossed: string[] = [];
  for (let index = up ? start - 1 : end; index >= 0 && index < items.length; index += up ? -1 : 1) {
    const item = items[index]!;
    if (endsSection(item)) break;
    const id = sidebarListItemId(item);
    const rect = rects.get(id);
    if (!rect) continue;
    const middle = rect.top + rect.height / 2;
    if (up ? middle < edge : middle > edge) break;
    crossed.push(id);
    if (up && item.kind === "marker" && item.marker === "active-placeholder") break;
  }
  return crossed.findLast(valid) ?? heading.key;
}

export function restrictBelowSidebarLabel(
  { transform, containerNodeRect, draggingNodeRect }: Parameters<Modifier>[0],
  offset: number,
) {
  if (!containerNodeRect || !draggingNodeRect) return transform;
  const minimumY = containerNodeRect.top + offset - draggingNodeRect.top;
  return transform.y < minimumY ? { ...transform, y: minimumY } : transform;
}

/**
 * Keeps the rows a lifted group heading carries above the end of the scroll content, measured at
 * pickup. Carried rows past it grow the scroll range, and autoscroll then chases them without end.
 */
export function restrictCarriedRowsToScrollContent(
  {
    transform,
    draggingNodeRect,
    scrollableAncestors,
    scrollableAncestorRects,
  }: Parameters<Modifier>[0],
  carried: { height: number; contentHeight: number } | null,
) {
  const scroller = scrollableAncestors[0];
  const bounds = scrollableAncestorRects[0];
  if (!carried || !scroller || !bounds || !draggingNodeRect) return transform;
  // Modifiers see the on-screen offset; dnd-kit adds the scroll delta afterwards.
  const contentBottom = bounds.top + carried.contentHeight - scroller.scrollTop;
  const maximumY = contentBottom - carried.height - draggingNodeRect.bottom;
  return transform.y > maximumY ? { ...transform, y: maximumY } : transform;
}

export function createSidebarCollisionDetection(
  isValidTarget: (id: string) => boolean,
  options: {
    items?: readonly SidebarListItem[];
    activationY?: number | null;
  } = {},
): CollisionDetection {
  const validity = new Map<string, boolean>();
  const { items, activationY } = options;
  const topWorkingShelf = hasTopWorkingShelf(items);
  const dividerId = sidebarMarkerId("pinned-divider");
  const divider = items?.findIndex((item) => sidebarListItemId(item) === dividerId) ?? -1;
  const activePlaceholder =
    items?.findIndex((item) => item.kind === "marker" && item.marker === "active-placeholder") ??
    -1;
  const shelf = items?.findIndex((item) => isBottomShelfHeader(item, topWorkingShelf)) ?? -1;
  const shelfId = items && shelf >= 0 ? sidebarListItemId(items[shelf]!) : null;
  let previousY = activationY;
  let previousTop: number | undefined;
  let section: "pinned" | "active" | undefined;
  return (args) => {
    const { active, pointerCoordinates: pointer, droppableRects: rects, collisionRect } = args;
    const source = items?.find(
      (item): item is Row => item.kind !== "marker" && item.key === active.id,
    );
    // A lifted launch group moves past whole launch groups, so only rows that lead a block
    // are targets. Its own rows ride along with it.
    const nestedTargets =
      source?.kind === "thread" &&
      source.launchGroup !== undefined &&
      !isNestedSidebarListItem(source)
        ? new Set(
            items!.flatMap((item) =>
              isNestedSidebarListItem(item) && item.kind === "thread" ? [item.key] : [],
            ),
          )
        : null;
    const boundary = args.droppableContainers
      .find((container) => container.id === dividerId)
      ?.node.current?.querySelector(".sidebar-drag-boundary-label")
      ?.getBoundingClientRect();
    let nearest: string | number | undefined;
    const valid = (id: string) => {
      const known = validity.get(id) ?? isValidTarget(id);
      validity.set(id, known);
      return known;
    };
    if (items && source?.kind === "group")
      return [{ id: groupDragOver(items, source, args, valid) }];
    if (items && pointer && boundary && source && divider >= 0) {
      section ??= source.section === "pinned" ? "pinned" : "active";
      // Scroll moves the pointer through the list too. Opening a gap moves only the label.
      const top = rects.get(sidebarMarkerId("pinned-header"))?.top ?? 0;
      const delta = pointer.y - (previousY ?? pointer.y) - (top - (previousTop ?? top));
      previousY = pointer.y;
      previousTop = top;
      if (delta < 0 && pointer.y <= boundary.bottom) section = "pinned";
      else if (delta > 0 && pointer.y >= boundary.top) section = "active";

      const shelfTop =
        shelfId === null
          ? undefined
          : args.droppableContainers
              .find((container) => container.id === shelfId)
              ?.node.current?.getBoundingClientRect().top;
      // The divider itself is a slot on the far side of the source.
      const pinnedEnd = divider + (source.section === "pinned" ? 0 : 1);
      const firstActive =
        topWorkingShelf && activePlaceholder > divider ? activePlaceholder : pinnedEnd;
      const from = section === "pinned" ? 0 : firstActive;
      const fromShelf = source.section === "settled" || source.section === "snoozed";
      const to = section === "pinned" ? pinnedEnd : shelf + (fromShelf ? 1 : 0);
      if (section === "pinned" || (shelfTop !== undefined && pointer.y < shelfTop)) {
        const y = collisionRect.top + collisionRect.height / 2;
        let distance = Infinity;
        for (let i = from; i < to; i++) {
          const id = sidebarListItemId(items[i]!);
          if (nestedTargets?.has(id)) continue;
          const rect = rects.get(id);
          if (!rect) continue;
          const next = Math.abs(rect.top + rect.height / 2 - y);
          if (next > distance) break;
          nearest = id;
          distance = next;
        }
      }
    }
    nearest ??= closestCenter(args).find((c) => !nestedTargets?.has(String(c.id)))?.id;
    if (nearest === undefined) return [];
    if (nearest === active.id) return [{ id: nearest }];
    return [{ id: valid(String(nearest)) ? nearest : active.id }];
  };
}

export function createSidebarSortingStrategy(input: {
  items: readonly SidebarListItem[];
  enabled?: boolean;
  settledOrder: readonly string[];
  settledExpanded: boolean;
  settledVisibleCount?: number;
  routeThreadKey?: string | null;
  snoozedThreadCount?: number;
  cardHeight?: number;
  slimHeight?: number;
}): SortingStrategy {
  if (input.enabled === false) return () => stationary;
  const { items } = input;
  const indices = new Map(items.map((item, index) => [sidebarListItemId(item), index]));
  let previous: Pick<Layout, "rects" | "activeIndex" | "overIndex"> | undefined;
  let transforms: ReturnType<SortingStrategy>[] = [];

  function projectLaunch({ rects, activeIndex, overIndex }: Layout) {
    const active = items[activeIndex];
    const over = items[overIndex] ?? active;
    if (active?.kind !== "thread" || !over || !rects[0]) return [];
    const target = resolveSidebarDropTarget(items, active.key, sidebarListItemId(over));
    // Staying in its own group changes nothing, so nothing moves.
    if (!target || target.membership?.kind === "stay") return [];
    const membership = target.membership;
    // Nested rows ride along with their group's lead row: rows above the
    // lead (a group that moved to a live thread) go before it, the rest after.
    // A launched row lifted out of its group travels on its own.
    const leading = new Map<string, SidebarListItem[]>();
    const trailing = new Map<string, SidebarListItem[]>();
    const nestedKeys = new Set<string>();
    let lead: string | null = null;
    let pending: SidebarListItem[] | null = null;
    for (const item of items) {
      if (item === active && isNestedSidebarListItem(item)) continue;
      if (!isNestedSidebarListItem(item)) {
        lead = sidebarListItemId(item);
        if (pending !== null) leading.set(lead, pending);
        pending = null;
        continue;
      }
      if (item.kind === "thread") nestedKeys.add(item.key);
      if (item.kind === "thread" && item.key === item.launchGroup) pending = [item];
      else if (pending !== null) pending.push(item);
      else if (lead !== null) trailing.set(lead, [...(trailing.get(lead) ?? []), item]);
    }
    const groups: Record<SidebarSection, ThreadItem[]> = {
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [],
    };
    let cardHeight = input.cardHeight;
    let slimHeight = input.slimHeight;
    let headerScale: number | undefined;
    for (const [index, item] of items.entries()) {
      if (item.kind === "marker") {
        if (isShelfHeader(item)) {
          const height = rects[index]?.height;
          if (height) headerScale ??= height / 32;
        }
        continue;
      }
      if (item.kind !== "thread" || isNestedSidebarListItem(item)) continue;
      // A launch group's top row also holds the group header, so it is taller.
      if (item.launchGroup === undefined) {
        if (item.section === "pinned" || item.section === "active" || item.section === "working")
          cardHeight ??= rects[index]?.height;
        else slimHeight ??= rects[index]?.height;
      }
      if (item.key !== active.key) groups[item.section].push(item);
    }
    const scale =
      slimHeight !== undefined ? slimHeight / 36 : (headerScale ?? (cardHeight ?? 82) / 82);
    cardHeight ??= 82 * scale;
    slimHeight ??= 36 * scale;
    const projected: SidebarListItem[] = [];
    if (membership?.kind === "join") {
      // Joining a group changes no order: the lifted row, with any group it
      // leads, moves to the slot between the group's rows.
      const id = sidebarListItemId(active);
      const run = [...(leading.get(id) ?? []), active, ...(trailing.get(id) ?? [])];
      const rest = items.filter((item) => !run.includes(item));
      const overAt = rest.indexOf(over);
      if (overAt === -1) return [];
      const at = overAt + (overIndex > activeIndex ? 1 : 0);
      projected.push(...rest.slice(0, at), ...run, ...rest.slice(at));
    } else {
      const group = groups[target.section];
      const order =
        target.section === "pinned"
          ? target.pinnedOrder
          : target.section === "settled"
            ? input.settledOrder
            : target.activeOrder;
      const ranks = new Map(order.map((key, index) => [key, index]));
      const rank = ranks.get(active.key) ?? Number.POSITIVE_INFINITY;
      const index = group.findIndex(
        (item) => (ranks.get(item.key) ?? Number.POSITIVE_INFINITY) > rank,
      );
      group.splice(index < 0 ? group.length : index, 0, { ...active, section: target.section });
      const settledOrder = (
        input.settledOrder.length > 0 ? input.settledOrder : groups.settled.map((item) => item.key)
      ).filter(
        (key) => (key !== active.key || target.section === "settled") && !nestedKeys.has(key),
      );
      const visible = input.settledExpanded
        ? settledOrder.slice(0, input.settledVisibleCount ?? settledOrder.length)
        : [];
      const routeKey = input.routeThreadKey;
      if (routeKey && settledOrder.includes(routeKey) && !visible.includes(routeKey)) {
        visible.push(routeKey);
      }
      groups.settled = visible.map((key) => ({ kind: "thread", key, section: "settled" }));
      const emit = (item: SidebarListItem) => {
        const id = sidebarListItemId(item);
        projected.push(...(leading.get(id) ?? []), item, ...(trailing.get(id) ?? []));
      };
      const marker = (name: SidebarListMarker) => emit({ kind: "marker", marker: name });
      const section = (name: "active" | "settled") => {
        if (groups[name].length === 0) return marker(`${name}-placeholder`);
        // A group can sit right below the placeholder; it stays at the top.
        projected.push(...(trailing.get(sidebarMarkerId(`${name}-placeholder`)) ?? []));
        groups[name].forEach(emit);
      };
      const topWorking = hasTopWorkingShelf(items);
      const hasWorking = items.some(
        (item) => item.kind === "marker" && item.marker === "working-header",
      );
      marker("pinned-header");
      groups.pinned.forEach(emit);
      marker("pinned-divider");
      if (topWorking && hasWorking) {
        marker("working-header");
        groups.working.forEach(emit);
      }
      section("active");
      if (!topWorking && hasWorking) {
        marker("working-header");
        groups.working.forEach(emit);
      }
      if (
        groups.snoozed.length > 0 ||
        ((active.section !== "snoozed" || (input.snoozedThreadCount ?? 0) > 1) &&
          items.some((item) => item.kind === "marker" && item.marker === "snoozed-header"))
      ) {
        marker("snoozed-header");
        groups.snoozed.forEach(emit);
      }
      marker("settled-header");
      section("settled");
    }
    const heights = projected.map((item) => {
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      const fallback =
        item.kind === "thread" &&
        (item.section === "pinned" || item.section === "active" || item.section === "working")
          ? cardHeight
          : slimHeight;
      // The lifted row keeps its measured height while it stays a card or
      // stays a slim row.
      const moved =
        item.kind === "thread" &&
        item.key === active.key &&
        membership?.kind !== "join" &&
        isCardSection(active.section) !== isCardSection(target.section);
      if (
        item.kind === "marker" &&
        (item.marker === "pinned-header" || item.marker === "pinned-divider")
      ) {
        // Each boundary cancels the list's 1px gap with a negative margin.
        return (rect?.height ?? 0) - 1;
      }
      return item.kind === "marker" && item.marker.endsWith("placeholder")
        ? slimHeight
        : moved
          ? fallback
          : (rect?.height ?? fallback);
    });
    const topWorkingForShelfSpace = hasTopWorkingShelf(items);
    const firstShelf = items.findIndex((item) =>
      isBottomShelfHeader(item, topWorkingForShelfSpace),
    );
    const shelfRect = rects[firstShelf];
    const beforeShelf = rects[firstShelf - 1];
    const lastRect = rects.at(-1);
    let shelfSpace =
      shelfRect && beforeShelf && lastRect && shelfRect.top > beforeShelf.bottom + 1
        ? Math.max(
            0,
            lastRect.bottom - rects[0].top - heights.reduce((sum, height) => sum + height + 1, -1),
          )
        : 0;
    const result = items.map(() => hidden);
    let top = rects[0].top;
    for (const [projectedIndex, item] of projected.entries()) {
      if (isBottomShelfHeader(item, topWorkingForShelfSpace)) {
        top += shelfSpace;
        shelfSpace = 0;
      }
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      if (index !== undefined && rect) result[index] = offsetBy(top - rect.top);
      top += heights[projectedIndex]! + 1;
    }
    result[activeIndex] = stationary;
    return result;
  }

  // Without thread groups in the list, the sidebar keeps T4's launch-group projection.
  const listsThreadGroups = items.some((item) => item.kind === "group");

  function project(layout: Layout) {
    if (!listsThreadGroups) return projectLaunch(layout);
    const { rects, activeIndex, overIndex } = layout;
    const active = items[activeIndex];
    const over = items[overIndex] ?? active;
    if (!active || active.kind === "marker" || !over || !rects[0]) return [];
    const target = resolveSidebarDropTarget(items, active.key, sidebarListItemId(over));
    if (!target) return [];
    if (target.membership?.kind === "stay" || target.membership?.kind === "join") {
      return projectLaunch(layout);
    }
    // A heading drags its members with it, and a launch group's lead row its launch group.
    const launchGroup =
      active.kind === "thread" && !isNestedSidebarListItem(active) ? active.launchGroup : undefined;
    const inBlock = (item: SidebarListItem | undefined): item is Row =>
      item?.kind === "thread" &&
      (active.kind === "group"
        ? item.group === active.group
        : launchGroup !== undefined && item.launchGroup === launchGroup);
    let start = activeIndex;
    if (active.kind === "thread") while (inBlock(items[start - 1])) start -= 1;
    let end = activeIndex + 1;
    while (inBlock(items[end])) end += 1;
    const block = items.slice(start, end).filter((item): item is Row => item.kind !== "marker");
    const groups: Record<SidebarSection, Row[]> = {
      pinned: [],
      active: [],
      working: [],
      snoozed: [],
      settled: [],
    };
    let cardHeight = input.cardHeight;
    let slimHeight = input.slimHeight;
    let headerScale: number | undefined;
    for (const [index, item] of items.entries()) {
      if (item.kind === "marker") {
        if (isShelfHeader(item)) {
          const height = rects[index]?.height;
          if (height) headerScale ??= height / 32;
        }
        continue;
      }
      if (item.kind === "thread" && item.hidden) continue;
      // Rows under a group heading have their own height.
      if (item.kind === "thread" && item.group === undefined) {
        if (item.section === "pinned" || item.section === "active" || item.section === "working")
          cardHeight ??= rects[index]?.height;
        else slimHeight ??= rects[index]?.height;
      }
      // A heading whose last listed member is leaving has no row after the drop.
      const emptied =
        item.kind === "group" &&
        active.kind === "thread" &&
        active.group === item.group &&
        active.section === item.section &&
        target.group !== item.group &&
        !items.some(
          (other) =>
            other.kind === "thread" &&
            other !== active &&
            other.group === item.group &&
            other.section === item.section,
        );
      if (!block.includes(item) && !emptied) groups[item.section].push(item);
    }
    const scale =
      slimHeight !== undefined ? slimHeight / 36 : (headerScale ?? (cardHeight ?? 82) / 82);
    cardHeight ??= 82 * scale;
    slimHeight ??= 36 * scale;
    const group = groups[target.section];
    const order = target.section === "settled" ? input.settledOrder : target.rows;
    const ranks = new Map(order.map((key, index) => [key, index]));
    const rank = ranks.get(block[0]!.key) ?? Number.POSITIVE_INFINITY;
    // The settled order has no headings. There, a thread that sorts first in a group goes above it.
    let index = group.findIndex(
      (item) =>
        (ranks.get(item.key) ?? (item.kind === "group" ? -1 : Number.POSITIVE_INFINITY)) > rank,
    );
    const heading = group[index - 1];
    if (target.section === "settled" && heading?.kind === "group" && heading.group !== target.group)
      index -= 1;
    group.splice(
      index < 0 ? group.length : index,
      0,
      ...block.flatMap((item) =>
        item.kind === "thread" && item.hidden ? [] : [{ ...item, section: target.section }],
      ),
    );
    const settledOrder = (
      input.settledOrder.length > 0 ? input.settledOrder : groups.settled.map((item) => item.key)
    ).filter((key) => key !== active.key || target.section === "settled");
    const visible = input.settledExpanded
      ? settledOrder.slice(0, input.settledVisibleCount ?? settledOrder.length)
      : [];
    const routeKey = input.routeThreadKey;
    if (routeKey && settledOrder.includes(routeKey) && !visible.includes(routeKey)) {
      visible.push(routeKey);
    }
    // The settled order names threads only, so a shelf with group headings keeps its rows as listed.
    if (!groups.settled.some((item) => item.kind === "group")) {
      groups.settled = visible.map((key) => ({ kind: "thread", key, section: "settled" }));
    }
    const projected: SidebarListItem[] = [];
    const marker = (name: SidebarListMarker) => projected.push({ kind: "marker", marker: name });
    const section = (name: "active" | "settled") => {
      if (groups[name].length > 0) projected.push(...groups[name]);
      else marker(`${name}-placeholder`);
    };
    const topWorking = hasTopWorkingShelf(items);
    const hasWorking = items.some(
      (item) => item.kind === "marker" && item.marker === "working-header",
    );
    marker("pinned-header");
    projected.push(...groups.pinned);
    marker("pinned-divider");
    if (topWorking && hasWorking) {
      marker("working-header");
      projected.push(...groups.working);
    }
    section("active");
    if (!topWorking && hasWorking) {
      marker("working-header");
      projected.push(...groups.working);
    }
    if (
      groups.snoozed.length > 0 ||
      ((active.section !== "snoozed" || (input.snoozedThreadCount ?? 0) > 1) &&
        items.some((item) => item.kind === "marker" && item.marker === "snoozed-header"))
    ) {
      marker("snoozed-header");
      projected.push(...groups.snoozed);
    }
    marker("settled-header");
    section("settled");
    const heights = projected.map((item) => {
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      const fallback =
        item.kind === "thread" &&
        item.group === undefined &&
        (item.section === "pinned" || item.section === "active" || item.section === "working")
          ? cardHeight
          : slimHeight;
      const moved =
        item.kind === "thread" && item.key === active.key && active.section !== item.section;
      if (
        item.kind === "marker" &&
        (item.marker === "pinned-header" || item.marker === "pinned-divider")
      ) {
        // Each boundary cancels the list's 1px gap with a negative margin.
        return (rect?.height ?? 0) - 1;
      }
      // A group drag shows no drop hints, so its placeholders keep their empty height.
      return item.kind === "marker" && item.marker.endsWith("placeholder")
        ? active.kind === "group"
          ? (rect?.height ?? 0)
          : slimHeight
        : moved
          ? fallback
          : (rect?.height ?? fallback);
    });
    const firstShelf = items.findIndex((item) => isBottomShelfHeader(item, topWorking));
    const shelfRect = rects[firstShelf];
    // Collapsed group members mount no row, so their rects are holes.
    const beforeShelf = rects.slice(0, firstShelf).findLast(Boolean);
    const lastRect = rects.findLast(Boolean);
    let shelfSpace =
      shelfRect && beforeShelf && lastRect && shelfRect.top > beforeShelf.bottom + 1
        ? Math.max(
            0,
            lastRect.bottom - rects[0].top - heights.reduce((sum, height) => sum + height + 1, -1),
          )
        : 0;
    const result = items.map(() => hidden);
    let top = rects[0].top;
    for (const [projectedIndex, item] of projected.entries()) {
      if (isBottomShelfHeader(item, topWorking)) {
        top += shelfSpace;
        shelfSpace = 0;
      }
      const index = indices.get(sidebarListItemId(item));
      const rect = index === undefined ? undefined : rects[index];
      if (index !== undefined && rect) result[index] = offsetBy(top - rect.top);
      top += heights[projectedIndex]! + 1;
    }
    result[activeIndex] = stationary;
    return result;
  }

  return (args) => {
    if (
      previous?.rects !== args.rects ||
      previous.activeIndex !== args.activeIndex ||
      previous.overIndex !== args.overIndex
    ) {
      previous = args;
      transforms = project(args);
    }
    return transforms[args.index] ?? stationary;
  };
}
