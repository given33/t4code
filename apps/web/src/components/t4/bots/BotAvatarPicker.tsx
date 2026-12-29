import {
  BOT_WINKFOLD_ENTRIES_BY_PACK,
  T4_BOT_WINKFOLD_PACKS,
  formatBotWinkfoldPackLabel,
  getBotWinkfoldBgSwatches,
  pickRandomBotWinkfoldAvatar,
  renderBotWinkfoldDataUri,
  resolveBotAvatarDisplay,
  type T4BotAvatar,
  type T4BotWinkfoldPack,
} from "@t3tools/client-runtime/t4/bot-avatar";
import {
  T4_BOT_AVATAR_COLORS,
  type T4BotAvatarColor,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import { T, useGT, useMessages } from "gt-react";
import { RotateCcwIcon, ShuffleIcon } from "lucide-react";
import { lazy, Suspense, useState } from "react";

import { ProjectFavicon } from "~/components/ProjectFavicon";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { cn } from "~/lib/utils";
import { useProjects } from "~/state/entities";
import { BotAvatarBadge } from "./BotAvatarBadge";

const BotProjectIconPickerLazy = lazy(() =>
  import("~/components/settings/ProjectIconPickerDialog").then((mod) => ({
    default: function BotProjectIconSubPicker(props: {
      readonly current: ProjectIconOverride | null;
      readonly fallbackName: string;
      readonly onSelect: (icon: ProjectIconOverride) => void;
    }) {
      const [draft, setDraft] = useState(() =>
        mod.initialProjectIconDraft(props.current, props.fallbackName),
      );
      return (
        <mod.ProjectIconPicker
          draft={draft}
          savedIcon={props.current?.kind === "lucide" ? props.current.name : null}
          preview={null}
          onDraftChange={(next) => {
            setDraft(next);
            const resolved = mod.projectIconFromDraft(next);
            if (resolved) props.onSelect(resolved);
          }}
        />
      );
    },
  })),
);

type PickerSection = "winkfold" | "project" | "icon";
type WinkfoldSubTab = T4BotWinkfoldPack | "monogram";

const MONOGRAM_SWATCH_DOT_CLASSES: Record<T4BotAvatarColor, string> = {
  blue: "bg-primary",
  amber: "bg-warning",
  rose: "bg-destructive",
  emerald: "bg-success",
  violet: "bg-accent-foreground",
  cyan: "bg-info",
  slate: "bg-muted-foreground",
};

export function BotAvatarPicker(props: {
  readonly name: string;
  readonly seed?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly assignedProjectIds?: ReadonlyArray<ProjectId> | undefined;
  readonly supportsRichAvatars?: boolean | undefined;
  readonly avatar: T4BotAvatar | null | undefined;
  readonly avatarText: string;
  readonly avatarColor: T4BotAvatarColor;
  readonly disabled?: boolean | undefined;
  readonly hideHeader?: boolean | undefined;
  readonly onChangeAvatar: (next: T4BotAvatar) => void;
  readonly onChangeAvatarText: (next: string) => void;
  readonly onChangeAvatarColor: (next: T4BotAvatarColor) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const allProjects = useProjects();
  const resolved = resolveBotAvatarDisplay({
    name: props.name,
    seed: props.seed,
    avatar: props.avatar,
    avatarText: props.avatarText || null,
  });

  const supportsRich = props.supportsRichAvatars === true;
  const derivedSection: PickerSection =
    supportsRich && resolved.kind === "project"
      ? "project"
      : supportsRich && resolved.kind === "icon"
        ? "icon"
        : "winkfold";
  const [explicitSection, setExplicitSection] = useState<PickerSection | null>(null);
  const activeSection: PickerSection = supportsRich
    ? (explicitSection ?? derivedSection)
    : "winkfold";

  const assignedSet = new Set(props.assignedProjectIds ?? []);
  const envProjects = props.environmentId
    ? allProjects
        .filter(
          (project) =>
            project.environmentId === props.environmentId &&
            !project.isScratch &&
            project.archivedAt === null,
        )
        .toSorted((left, right) => {
          const leftAssigned = assignedSet.has(left.id) ? 0 : 1;
          const rightAssigned = assignedSet.has(right.id) ? 0 : 1;
          if (leftAssigned !== rightAssigned) return leftAssigned - rightAssigned;
          return left.title.localeCompare(right.title);
        })
    : [];

  const selectedWinkfoldTab: WinkfoldSubTab =
    resolved.kind === "monogram"
      ? "monogram"
      : resolved.kind === "winkfold"
        ? resolved.pack
        : "bloom";
  const activePack: T4BotWinkfoldPack | null =
    activeSection === "winkfold" && selectedWinkfoldTab !== "monogram" ? selectedWinkfoldTab : null;
  const activeBgColor =
    resolved.kind === "winkfold" && activePack === resolved.pack ? resolved.bgColor : null;
  const activeAvatarId = resolved.kind === "winkfold" ? resolved.avatarId : null;
  const selectedProjectId = resolved.kind === "project" ? resolved.projectId : null;
  const selectedProject =
    selectedProjectId !== null
      ? (envProjects.find((project) => project.id === selectedProjectId) ?? null)
      : null;

  const handleSelectSection = (nextSection: PickerSection) => {
    setExplicitSection(nextSection);
    if (nextSection === "project") {
      if (resolved.kind !== "project") {
        const defaultProject = envProjects[0];
        if (defaultProject) {
          props.onChangeAvatar({ kind: "project", projectId: defaultProject.id });
        }
      }
      return;
    }
    if (
      nextSection === "winkfold" &&
      resolved.kind !== "winkfold" &&
      resolved.kind !== "monogram"
    ) {
      const firstEntry = BOT_WINKFOLD_ENTRIES_BY_PACK.bloom[0];
      if (firstEntry) {
        props.onChangeAvatar({ kind: "winkfold", avatarId: firstEntry.id, bgColor: null });
      }
    }
  };

  const handleSelectWinkfoldTab = (tab: WinkfoldSubTab) => {
    setExplicitSection("winkfold");
    if (tab === "monogram") {
      props.onChangeAvatar({ kind: "monogram" });
      return;
    }
    if (resolved.kind !== "winkfold" || resolved.pack !== tab) {
      const firstEntry = BOT_WINKFOLD_ENTRIES_BY_PACK[tab][0];
      if (firstEntry) {
        props.onChangeAvatar({
          kind: "winkfold",
          avatarId: firstEntry.id,
          bgColor: null,
        });
      }
    }
  };

  const handleShuffle = () => {
    setExplicitSection("winkfold");
    const next = pickRandomBotWinkfoldAvatar({
      pack: activePack ?? undefined,
      excludeAvatarId: activeAvatarId,
    });
    props.onChangeAvatar(next);
  };

  const handleSelectAvatar = (avatarId: string) => {
    setExplicitSection("winkfold");
    props.onChangeAvatar({
      kind: "winkfold",
      avatarId,
      bgColor: activeBgColor,
    });
  };

  const handleSelectBgSwatch = (bgColor: string | null) => {
    if (!activePack) return;
    const targetId =
      resolved.kind === "winkfold" && resolved.pack === activePack
        ? resolved.avatarId
        : (BOT_WINKFOLD_ENTRIES_BY_PACK[activePack][0]?.id ?? "bloom/wink");
    props.onChangeAvatar({
      kind: "winkfold",
      avatarId: targetId,
      bgColor,
    });
  };

  const entries = activePack ? BOT_WINKFOLD_ENTRIES_BY_PACK[activePack] : [];
  const bgSwatches = activePack ? getBotWinkfoldBgSwatches(activePack) : [];

  const headerTitle =
    resolved.kind === "project"
      ? (selectedProject?.title ?? gt`Project avatar`)
      : resolved.kind === "icon"
        ? gt`Custom icon`
        : resolved.kind === "monogram"
          ? gt`Monogram`
          : formatBotWinkfoldPackLabel(resolved.pack, m);

  const headerSubtitle =
    resolved.kind === "project"
      ? gt`Follows this project's icon automatically`
      : resolved.kind === "icon"
        ? gt`Shared with project and group icons`
        : activePack
          ? gt`${{ count: entries.length }} avatars`
          : gt`Text or emoji`;

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-card/60 p-3">
      {!props.hideHeader ? (
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BotAvatarBadge
              name={props.name || gt`New Bot`}
              seed={props.seed}
              environmentId={props.environmentId}
              avatar={props.avatar}
              avatarText={props.avatarText || null}
              avatarColor={props.avatarColor}
              size="md"
            />
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-xs font-medium text-foreground">{headerTitle}</span>
              <span className="truncate text-2xs text-muted-foreground">{headerSubtitle}</span>
            </div>
          </div>
          {activeSection === "winkfold" ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={props.disabled}
              onClick={handleShuffle}
            >
              <ShuffleIcon className="size-3" />
              <span>
                <T>Random</T>
              </span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {supportsRich ? (
        <ToggleGroup
          aria-label={gt`Avatar source`}
          variant="segmented"
          className="w-full *:flex-1"
          value={[activeSection]}
          onValueChange={(next) => {
            const picked = next[0];
            if (picked === "winkfold" || picked === "project" || picked === "icon") {
              handleSelectSection(picked);
            }
          }}
        >
          <Toggle value="winkfold" disabled={props.disabled}>
            <T>Avatars</T>
          </Toggle>
          <Toggle value="project" disabled={props.disabled}>
            <T>Project</T>
          </Toggle>
          <Toggle value="icon" disabled={props.disabled}>
            <T>Icons</T>
          </Toggle>
        </ToggleGroup>
      ) : null}

      {activeSection === "project" ? (
        envProjects.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">
            <T>No projects available on this device yet.</T>
          </p>
        ) : (
          <div className="grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto pr-0.5">
            {envProjects.map((project) => {
              const selected = selectedProjectId === project.id;
              return (
                <button
                  key={project.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={props.disabled}
                  onClick={() => props.onChangeAvatar({ kind: "project", projectId: project.id })}
                  className={cn(
                    "flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors outline-none",
                    selected
                      ? "border-primary bg-primary/10 text-foreground"
                      : "border-border/70 bg-background/60 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  <ProjectFavicon project={project} className="size-5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                    {project.title}
                  </span>
                </button>
              );
            })}
          </div>
        )
      ) : activeSection === "icon" ? (
        <Suspense
          fallback={
            <div className="py-4 text-center text-xs text-muted-foreground">
              <T>Loading icons...</T>
            </div>
          }
        >
          <BotProjectIconPickerLazy
            key={props.seed ?? "new-bot-icon"}
            current={resolved.kind === "icon" ? resolved.icon : null}
            fallbackName={props.name || gt`New Bot`}
            onSelect={(icon) => props.onChangeAvatar({ kind: "icon", icon })}
          />
        </Suspense>
      ) : (
        <>
          <div className="flex flex-wrap gap-1">
            {T4_BOT_WINKFOLD_PACKS.map((pack) => (
              <button
                key={pack}
                type="button"
                disabled={props.disabled}
                onClick={() => handleSelectWinkfoldTab(pack)}
                className={cn(
                  "cursor-pointer rounded-md px-1.5 py-0.5 text-2xs font-medium transition-colors",
                  selectedWinkfoldTab === pack
                    ? "bg-primary text-primary-foreground shadow-2xs"
                    : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {formatBotWinkfoldPackLabel(pack, m)}
              </button>
            ))}
            <button
              type="button"
              disabled={props.disabled}
              onClick={() => handleSelectWinkfoldTab("monogram")}
              className={cn(
                "cursor-pointer rounded-md px-1.5 py-0.5 text-2xs font-medium transition-colors",
                selectedWinkfoldTab === "monogram"
                  ? "bg-primary text-primary-foreground shadow-2xs"
                  : "bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <T>Monogram</T>
            </button>
          </div>

          {activePack ? (
            <>
              <div className="grid max-h-40 grid-cols-6 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-8">
                {entries.map((entry) => {
                  const selected = activeAvatarId === entry.id;
                  const uri = renderBotWinkfoldDataUri({
                    avatarId: entry.id,
                    bgColor: activeBgColor,
                    size: 40,
                  });
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-label={entry.name}
                      aria-pressed={selected}
                      disabled={props.disabled}
                      onClick={() => handleSelectAvatar(entry.id)}
                      className={cn(
                        "group relative flex aspect-square cursor-pointer items-center justify-center rounded-lg p-0.5 transition-all outline-none",
                        selected
                          ? "bg-primary/10 ring-2 ring-inset ring-primary"
                          : "hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      )}
                    >
                      <img
                        src={uri}
                        alt=""
                        draggable={false}
                        className={cn(
                          "size-full object-cover",
                          activePack === "stamps"
                            ? "rounded-none"
                            : "rounded-md ring-1 ring-inset ring-black/6 dark:ring-white/10",
                        )}
                      />
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {bgSwatches.map((swatch) => {
                  const isSelected = (activeBgColor ?? null) === swatch.value;
                  return (
                    <button
                      key={swatch.value ?? "auto"}
                      type="button"
                      disabled={props.disabled}
                      aria-label={swatch.value ?? gt`Default color`}
                      onClick={() => handleSelectBgSwatch(swatch.value)}
                      className={cn(
                        "inline-flex size-6 cursor-pointer items-center justify-center rounded-full border transition-transform",
                        isSelected
                          ? "scale-110 border-foreground ring-2 ring-ring/40"
                          : "border-border opacity-80 hover:opacity-100",
                      )}
                    >
                      {swatch.value === null ? (
                        <RotateCcwIcon className="size-3 text-muted-foreground" />
                      ) : (
                        <span
                          className="size-4 rounded-full ring-1 ring-inset ring-black/10"
                          style={{ backgroundColor: swatch.previewHex }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="flex flex-wrap items-center gap-3 pt-0.5">
              <Input
                maxLength={4}
                value={props.avatarText}
                disabled={props.disabled}
                onChange={(event) => {
                  props.onChangeAvatar({ kind: "monogram" });
                  props.onChangeAvatarText(event.currentTarget.value);
                }}
                placeholder="AI"
                className="w-20 text-center"
              />
              <div className="flex flex-wrap items-center gap-1.5">
                {T4_BOT_AVATAR_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={color}
                    disabled={props.disabled}
                    onClick={() => {
                      props.onChangeAvatar({ kind: "monogram" });
                      props.onChangeAvatarColor(color);
                    }}
                    className={cn(
                      "inline-flex size-6 cursor-pointer items-center justify-center rounded-full border transition-transform",
                      props.avatarColor === color
                        ? "scale-110 border-foreground ring-2 ring-ring/40"
                        : "border-border opacity-75 hover:opacity-100",
                    )}
                  >
                    <span
                      className={cn("size-3.5 rounded-full", MONOGRAM_SWATCH_DOT_CLASSES[color])}
                    />
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
