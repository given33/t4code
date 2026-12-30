import { renderBotWinkfoldSvg } from "@t3tools/client-runtime/t4/bot-avatar";
import { groupIconSvg } from "@t3tools/client-runtime/thread-group-editor";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import Svg, { Rect, SvgXml, Text } from "react-native-svg";
import { useResolveClassNames } from "uniwind";

import { AVATAR_SURFACE_CLASSES, type BotChipIcon } from "../lib/botAvatar";
import { countGlyphs, projectIconColorClassNames, type ProjectIconGlyph } from "../lib/projectIcon";

const TILE_SIZE = 48;

type ChipGlyph = ProjectIconGlyph | Exclude<BotChipIcon, { readonly kind: "favicon" }>;

interface PendingTile {
  readonly key: string;
  readonly glyph: ChipGlyph;
  readonly promise: Promise<string>;
  readonly resolve: (uri: string) => void;
  readonly reject: () => void;
}

const tiles = new Map<string, PendingTile>();
let pendingTiles: ReadonlyArray<PendingTile> = [];
const listeners = new Set<() => void>();

export function projectGlyphKey(glyph: ChipGlyph): string {
  return JSON.stringify(glyph);
}

function rasterize(key: string): Promise<string> {
  const existing = tiles.get(key);
  if (existing) return existing.promise;
  let resolve!: (uri: string) => void;
  let reject!: () => void;
  const promise = new Promise<string>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  const tile = { key, glyph: JSON.parse(key) as ChipGlyph, promise, resolve, reject };
  tiles.set(key, tile);
  pendingTiles = [...pendingTiles, tile];
  queueMicrotask(notify);
  return promise;
}

function finish(tile: PendingTile, base64: string | undefined) {
  if (base64) {
    tile.resolve(`data:image/png;base64,${base64.replace(/\s/g, "")}`);
  } else {
    tile.reject();
  }
  pendingTiles = pendingTiles.filter((pending) => pending !== tile);
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

class ProjectGlyphRasterizeError extends Schema.TaggedError<ProjectGlyphRasterizeError>()(
  "ProjectGlyphRasterizeError",
  { key: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not rasterize the project glyph ${this.key}.`;
  }
}

export const projectGlyphImageAtom = Atom.family((key: string) =>
  Atom.make(
    Effect.tryPromise({
      try: () => rasterize(key),
      catch: (cause) => new ProjectGlyphRasterizeError({ key, cause }),
    }),
  ).pipe(Atom.keepAlive, Atom.withLabel(`mobile-project-glyph-image:${key}`)),
);

export function ProjectChipIconRasterizer() {
  const pending = useSyncExternalStore(subscribe, () => pendingTiles);
  return pending.map((tile) => <GlyphCapture key={tile.key} tile={tile} />);
}

function captureTile(svg: Svg, tile: PendingTile) {
  try {
    svg.toDataURL(
      (base64?: string) => finish(tile, base64),
      Platform.OS === "ios" ? { width: TILE_SIZE, height: TILE_SIZE } : undefined,
    );
  } catch {
    finish(tile, undefined);
  }
}

function GlyphCapture(props: { readonly tile: PendingTile }) {
  const glyph = props.tile.glyph;
  const capture = (svg: Svg | null) => {
    if (!svg) return;
    const frame = requestAnimationFrame(() => captureTile(svg, props.tile));
    // The tile stays pending: when Android recreates the activity, the new root captures it.
    return () => cancelAnimationFrame(frame);
  };
  return (
    <View
      pointerEvents="none"
      style={{ position: "absolute", left: -TILE_SIZE * 4, top: 0, opacity: 0 }}
    >
      {glyph.kind === "winkfold" ? (
        <SvgXml
          xml={renderBotWinkfoldSvg({
            avatarId: glyph.avatarId,
            bgColor: glyph.bgColor,
            size: TILE_SIZE,
            rounded: true,
          })}
          override={{ ref: capture, width: TILE_SIZE, height: TILE_SIZE }}
        />
      ) : glyph.kind === "lucide-icon" ? (
        <SvgXml
          xml={groupIconSvg(glyph.icon)}
          override={{ ref: capture, width: TILE_SIZE, height: TILE_SIZE }}
        />
      ) : (
        <Svg ref={capture} width={TILE_SIZE} height={TILE_SIZE}>
          {glyph.kind === "emoji" ? (
            <Text
              x={TILE_SIZE / 2}
              y={TILE_SIZE * 0.8}
              textAnchor="middle"
              fontSize={TILE_SIZE * 0.8}
            >
              {glyph.emoji}
            </Text>
          ) : (
            <MonogramTile glyph={glyph} />
          )}
        </Svg>
      )}
    </View>
  );
}

function MonogramTile({
  glyph,
}: {
  readonly glyph: Extract<ChipGlyph, { kind: "monogram" | "bot-monogram" }>;
}) {
  const classNames =
    glyph.kind === "monogram"
      ? projectIconColorClassNames(glyph.color)
      : AVATAR_SURFACE_CLASSES[glyph.color];
  const background = useResolveClassNames(
    "surface" in classNames ? classNames.surface : classNames.background,
  );
  const foreground = useResolveClassNames(
    `${glyph.kind === "monogram" ? "font-mono" : "font-t3-bold"} ${classNames.text}`,
  );
  const fontSize = TILE_SIZE * (countGlyphs(glyph.text) === 1 ? 0.6 : 0.515625);
  return (
    <>
      <Rect
        width={TILE_SIZE}
        height={TILE_SIZE}
        rx={TILE_SIZE * 0.25}
        fill={String(background.backgroundColor)}
      />
      <Text
        x={TILE_SIZE / 2}
        y={TILE_SIZE / 2 + fontSize * 0.36}
        textAnchor="middle"
        fill={String(foreground.color)}
        fontFamily={typeof foreground.fontFamily === "string" ? foreground.fontFamily : undefined}
        fontWeight="700"
        fontSize={fontSize}
      >
        {glyph.text}
      </Text>
    </>
  );
}
