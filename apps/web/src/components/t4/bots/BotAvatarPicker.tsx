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
import { T, useGT, useMessages } from "gt-react";
import { RotateCcwIcon, ShuffleIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { BotAvatarBadge } from "./BotAvatarBadge";

type PickerTab = T4BotWinkfoldPack | "monogram";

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
  const resolved = resolveBotAvatarDisplay({
    name: props.name,
    seed: props.seed,
    avatar: props.avatar,
    avatarText: props.avatarText || null,
  });

  const selectedTab: PickerTab = resolved.kind === "winkfold" ? resolved.pack : "monogram";
  const activePack: T4BotWinkfoldPack | null = selectedTab === "monogram" ? null : selectedTab;
  const activeBgColor =
    resolved.kind === "winkfold" && activePack === resolved.pack ? resolved.bgColor : null;
  const activeAvatarId = resolved.kind === "winkfold" ? resolved.avatarId : null;

  const handleSelectTab = (tab: PickerTab) => {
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
    const next = pickRandomBotWinkfoldAvatar({
      pack: activePack ?? undefined,
      excludeAvatarId: activeAvatarId,
    });
    props.onChangeAvatar(next);
  };

  const handleSelectAvatar = (avatarId: string) => {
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

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-card/60 p-3">
      {!props.hideHeader ? (
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <BotAvatarBadge
              name={props.name || gt`New Bot`}
              seed={props.seed}
              avatar={props.avatar}
              avatarText={props.avatarText || null}
              avatarColor={props.avatarColor}
              size="xl"
            />
            <div className="flex flex-col gap-0.5">
              <span className="text-xs font-medium text-foreground">
                {selectedTab === "monogram"
                  ? gt`Monogram`
                  : formatBotWinkfoldPackLabel(selectedTab, m)}
              </span>
              <span className="text-2xs text-muted-foreground">
                {activePack ? gt`${{ count: entries.length }} avatars` : gt`Text or emoji`}
              </span>
            </div>
          </div>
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
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1">
        {T4_BOT_WINKFOLD_PACKS.map((pack) => (
          <button
            key={pack}
            type="button"
            disabled={props.disabled}
            onClick={() => handleSelectTab(pack)}
            className={cn(
              "cursor-pointer rounded-md px-1.5 py-0.5 text-2xs font-medium transition-colors",
              selectedTab === pack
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
          onClick={() => handleSelectTab("monogram")}
          className={cn(
            "cursor-pointer rounded-md px-1.5 py-0.5 text-2xs font-medium transition-colors",
            selectedTab === "monogram"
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
                <span className={cn("size-3.5 rounded-full", MONOGRAM_SWATCH_DOT_CLASSES[color])} />
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
