import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import type { ReactNode } from "react";

import { ProjectFavicon, ProjectIconGlyph } from "~/components/ProjectFavicon";
import { cn } from "~/lib/utils";
import { useProject } from "~/state/entities";

export function BotProjectAvatarContent(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sizeClassName: string;
  readonly imageRadiusClassName: string;
  readonly isInline: boolean;
  readonly className?: string | undefined;
  readonly workingDot: ReactNode;
  readonly fallback: ReactNode;
}) {
  const linkedProject = useProject({
    environmentId: props.environmentId,
    projectId: props.projectId,
  });
  if (linkedProject === null) {
    return props.fallback;
  }
  const usesGlyphSurface =
    linkedProject.projectIcon?.kind === "lucide" || linkedProject.projectIcon?.kind === "emoji";
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center select-none",
        props.sizeClassName,
        usesGlyphSurface && "border border-border/70 bg-secondary/70",
        props.className,
      )}
    >
      <ProjectFavicon
        project={linkedProject}
        className={cn(
          usesGlyphSurface
            ? props.isInline
              ? "size-3"
              : "size-[68%]"
            : cn(
                "size-full",
                props.imageRadiusClassName,
                "ring-1 ring-inset ring-black/6 dark:ring-white/10",
              ),
        )}
      />
      {props.workingDot}
    </span>
  );
}

export function BotIconAvatarContent(props: {
  readonly icon: ProjectIconOverride;
  readonly sizeClassName: string;
  readonly imageRadiusClassName: string;
  readonly isInline: boolean;
  readonly className?: string | undefined;
  readonly workingDot: ReactNode;
}) {
  const usesGlyphSurface = props.icon.kind === "lucide" || props.icon.kind === "emoji";
  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center select-none",
        props.sizeClassName,
        usesGlyphSurface && "border border-border/70 bg-secondary/70",
        props.className,
      )}
    >
      <ProjectIconGlyph
        icon={props.icon}
        className={cn(
          usesGlyphSurface
            ? props.isInline
              ? "size-3"
              : "size-[64%]"
            : cn(
                "size-full",
                props.imageRadiusClassName,
                "ring-1 ring-inset ring-black/6 dark:ring-white/10",
              ),
        )}
      />
      {props.workingDot}
    </span>
  );
}
