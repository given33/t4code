import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { dashboardIconUrl } from "@t3tools/shared/dashboardIcons";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { type DashboardIcon, dashboardIconsAtom, findDashboardIcons } from "~/dashboardIcons";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { ScrollArea } from "../../ui/scroll-area";

export function ProjectIconLogosPane({
  projectName,
  selected,
  optionClassName,
  onSelect,
}: {
  readonly projectName: string;
  readonly selected: DashboardIcon | null;
  readonly optionClassName: string;
  readonly onSelect: (icon: DashboardIcon) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  return (
    <div className="space-y-2">
      <Input
        role="searchbox"
        aria-label={gt`Search dashboardicons.com`}
        placeholder={gt`Search dashboardicons.com`}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
      <DashboardIconGrid
        query={query}
        projectName={projectName}
        selected={selected}
        optionClassName={optionClassName}
        onSelect={onSelect}
      />
    </div>
  );
}

// Its own component so the catalog loads only once the Logos tab opens.
function DashboardIconGrid({
  query,
  projectName,
  selected,
  optionClassName,
  onSelect,
}: {
  readonly query: string;
  readonly projectName: string;
  readonly selected: DashboardIcon | null;
  readonly optionClassName: string;
  readonly onSelect: (icon: DashboardIcon) => void;
}) {
  const appearance = useRenderedAppearance();
  const result = useAtomValue(dashboardIconsAtom);
  const retry = useAtomRefresh(dashboardIconsAtom);
  const found = AsyncResult.isSuccess(result)
    ? findDashboardIcons(result.value, query, projectName)
    : [];
  const icons =
    selected && !query.trim() && !found.some((icon) => icon.name === selected.name)
      ? [selected, ...found]
      : found;

  return (
    <>
      {AsyncResult.isFailure(result) ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center text-sm text-muted-foreground">
          <p>
            <T>Could not load dashboardicons.com.</T>
          </p>
          <Button size="sm" variant="outline" onClick={retry}>
            <T>Try again</T>
          </Button>
        </div>
      ) : !AsyncResult.isSuccess(result) ? (
        <p className="py-8 text-center text-sm text-muted-foreground" role="status">
          <T>Loading icons…</T>
        </p>
      ) : icons.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {query.trim() ? (
            <T>No icons found.</T>
          ) : (
            <T>No suggestions for this project. Search for an app or service.</T>
          )}
        </p>
      ) : (
        <>
          {query.trim() ? null : (
            <div className="text-xs font-medium text-muted-foreground">
              <T context="heading for icons matched to the project name">Suggested</T>
            </div>
          )}
          <ScrollArea scrollFade className="max-h-64">
            <div className="grid grid-cols-8 gap-1 p-0.5 sm:grid-cols-10">
              {icons.map((icon) => (
                <button
                  key={icon.name}
                  type="button"
                  aria-label={icon.name}
                  aria-pressed={icon.name === selected?.name}
                  className={cn(
                    optionClassName,
                    icon.name === selected?.name && "border-border bg-accent",
                  )}
                  onClick={() => onSelect(icon)}
                >
                  <img
                    src={dashboardIconUrl(icon, appearance)}
                    alt=""
                    loading="lazy"
                    className="size-6 object-contain"
                  />
                </button>
              ))}
            </div>
          </ScrollArea>
        </>
      )}
      <p className="text-xs text-muted-foreground">
        <T>
          Icons from{" "}
          <a
            className="text-foreground underline underline-offset-2 hover:text-primary"
            href="https://dashboardicons.com"
            rel="noreferrer"
            target="_blank"
          >
            dashboardicons.com
          </a>
          . Brands belong to their owners.
        </T>
      </p>
    </>
  );
}
