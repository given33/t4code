import { cn } from "~/lib/utils";

/** Tree connector for a full card rendered inside a thread group ("Show full cards"). */
export function SidebarOutlineCardConnector(props: {
  readonly activeGroup: boolean | undefined;
  readonly lastInGroup: boolean | undefined;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute start-3 -top-px bottom-0 w-2 text-sidebar-foreground",
        props.activeGroup ? "opacity-40" : "opacity-20",
      )}
    >
      {props.lastInGroup ? null : <span className="absolute inset-y-0 start-0 w-px bg-current" />}
      <span className="absolute start-0 top-0 h-7 w-full rounded-es border-s border-b border-current" />
    </span>
  );
}
