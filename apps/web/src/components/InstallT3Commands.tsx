import { T } from "gt-react";
import { cn } from "~/lib/utils";

import { CommandBlock } from "./CommandBlock";

import { CLI_RELEASES_PAGE_URL } from "@t3tools/shared/cliRelease";
export function InstallT3Commands({
  command,
  className,
}: {
  readonly command: string;
  readonly className?: string;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <a
        className="text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
        href={CLI_RELEASES_PAGE_URL}
        target="_blank"
        rel="noreferrer noopener"
      >
        <T>Download T4 Code</T>
      </a>
      <p className="text-xs text-muted-foreground">
        <T>
          For Linux, extract the matching archive and put the t3 executable on your PATH. Then run
        </T>
      </p>
      <CommandBlock command={command} />
    </div>
  );
}
