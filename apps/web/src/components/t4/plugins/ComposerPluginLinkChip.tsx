import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { CopyIcon, ExternalLinkIcon, GlobeIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { ContextChip, ContextChipLabel } from "~/components/ContextChip";
import { RelativeTime } from "~/components/RelativeTime";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { PreviewCard, PreviewCardPopup, PreviewCardTrigger } from "~/components/ui/preview-card";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { usePluginLinkPresentation } from "~/state/plugins";

const BADGE_VARIANT_BY_TONE = {
  default: "secondary",
  info: "info",
  warning: "warning",
  danger: "error",
  success: "success",
} as const;

function fallbackComposerLinkLabel(url: string): string {
  return url.replace(/^https?:\/\//iu, "");
}

export function ComposerPluginLinkChip({
  environmentId,
  url,
  source,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly url: string;
  readonly source: string;
}) {
  const gt = useGT();
  const [refreshing, setRefreshing] = useState(false);
  const { matched, resolved, iconDataUri, isLoading, refresh } = usePluginLinkPresentation(
    environmentId,
    url,
  );

  const resolvedTitle = resolved?.status === "ok" && resolved.title ? resolved.title : null;
  const displayLabel = resolvedTitle ?? fallbackComposerLinkLabel(url);
  const kindLabel = (resolved?.kind || matched?.match.kind || "LINK").toUpperCase();
  const statusNotice =
    resolved?.status === "forbidden"
      ? gt`No permission to view this document title.`
      : resolved?.status === "not_found"
        ? gt`Document not found or deleted.`
        : resolved?.status === "unsupported"
          ? gt`Document metadata is not supported for this link type.`
          : resolved?.status === "error"
            ? (resolved.errorMessage ?? gt`Unable to load document title.`)
            : null;

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void refresh().finally(() => setRefreshing(false));
  };

  const chip = (
    <ContextChip
      kind="mention"
      dir="ltr"
      render={<a href={url} target="_blank" rel="noopener noreferrer" />}
      contentEditable={false}
      spellCheck={false}
      data-markdown-copy={source}
      data-composer-plugin-link-chip="true"
      aria-label={resolvedTitle ?? url}
    >
      {iconDataUri ? (
        <img
          src={iconDataUri}
          alt=""
          aria-hidden
          draggable={false}
          className="size-[1em] shrink-0 rounded-sm"
        />
      ) : (
        <GlobeIcon aria-hidden />
      )}
      <ContextChipLabel className="max-w-72">
        {isLoading && !resolvedTitle ? gt`Loading document title…` : displayLabel}
      </ContextChipLabel>
    </ContextChip>
  );

  if (!matched) {
    return chip;
  }

  return (
    <PreviewCard>
      <PreviewCardTrigger delay={350} closeDelay={120} render={chip} />
      <PreviewCardPopup className="w-80">
        <div className="flex flex-col gap-2 p-3 text-xs">
          <div className="flex items-start gap-2">
            {iconDataUri ? (
              <img
                src={iconDataUri}
                alt=""
                aria-hidden
                draggable={false}
                className="mt-0.5 size-4 shrink-0 rounded-sm"
              />
            ) : null}
            <div className="min-w-0 flex-1">
              <div className="font-medium text-foreground leading-snug break-words">
                {resolvedTitle ?? (isLoading ? gt`Loading document title…` : matched.plugin.name)}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                <Badge size="sm" variant="outline">
                  {kindLabel}
                </Badge>
                {resolved?.badges.map((badge) => (
                  <Badge
                    key={`${badge.label}:${badge.tone ?? "default"}`}
                    size="sm"
                    variant={BADGE_VARIANT_BY_TONE[badge.tone ?? "default"]}
                  >
                    {badge.label}
                  </Badge>
                ))}
                {resolved?.modifiedAt ? (
                  <span>
                    {gt`Updated`} <RelativeTime timestamp={resolved.modifiedAt} />
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {statusNotice ? (
            <div className="rounded-md bg-muted/60 px-2 py-1.5 text-2xs text-muted-foreground">
              {statusNotice}
            </div>
          ) : null}

          <div className="truncate font-mono text-2xs text-muted-foreground/85">{url}</div>

          <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
            <span className="truncate text-2xs text-muted-foreground">{matched.plugin.name}</span>
            <div className="flex items-center gap-1">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  void writeTextToClipboard(url, {
                    target: "link",
                    unavailableMessage: gt`Clipboard API is unavailable while copying link.`,
                    failureMessage: gt`Failed to copy link to the clipboard.`,
                  });
                }}
              >
                <CopyIcon className="size-3" />
                {gt`Copy`}
              </Button>
              {matched.match.resolve ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={refreshing || isLoading}
                  onClick={handleRefresh}
                >
                  <RefreshCwIcon className="size-3" />
                  {refreshing ? gt`Refreshing…` : gt`Refresh`}
                </Button>
              ) : null}
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <ExternalLinkIcon className="size-3" />
                {gt`Open`}
              </a>
            </div>
          </div>
        </div>
      </PreviewCardPopup>
    </PreviewCard>
  );
}
