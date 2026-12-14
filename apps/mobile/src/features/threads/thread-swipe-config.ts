import * as Schema from "effect/Schema";

export const THREAD_SWIPE_ACTIONS = [
  "settle",
  "pin",
  "copy-thread",
  "mark-unread",
  "snooze",
] as const;

export const ThreadSwipePreferences = Schema.Struct({
  full: Schema.Literals(THREAD_SWIPE_ACTIONS),
  secondary: Schema.Literals(THREAD_SWIPE_ACTIONS),
}).check(Schema.makeFilter(({ full, secondary }) => full !== secondary));

export type ThreadSwipePreferences = typeof ThreadSwipePreferences.Type;

export const DEFAULT_THREAD_SWIPES: ThreadSwipePreferences = {
  full: "settle",
  secondary: "snooze",
};

export function hasDefaultThreadSwipes(preferences: ThreadSwipePreferences): boolean {
  return (
    preferences.full === DEFAULT_THREAD_SWIPES.full &&
    preferences.secondary === DEFAULT_THREAD_SWIPES.secondary
  );
}

export function changeThreadSwipe(
  current: ThreadSwipePreferences,
  slot: keyof ThreadSwipePreferences,
  id: string,
): ThreadSwipePreferences {
  const action = THREAD_SWIPE_ACTIONS.find((choice) => choice === id);
  if (!action || current[slot] === action) return current;
  if (slot === "secondary") {
    return action === current.full ? current : { ...current, secondary: action };
  }
  return {
    full: action,
    secondary: action === current.secondary ? current.full : current.secondary,
  };
}
