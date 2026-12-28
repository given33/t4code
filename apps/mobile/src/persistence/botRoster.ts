import { T4Bot } from "@t3tools/contracts/t4/bot";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import { MobileDatabase } from "./mobile-database";

const { threadId, assignedProjectIds, slug, name, shortName, avatar, avatarText, avatarColor } =
  T4Bot.fields;
const Card = Schema.Struct({
  threadId,
  assignedProjectIds,
  slug,
  name,
  shortName,
  avatar,
  avatarText,
  avatarColor,
});
const Roster = Schema.fromJsonString(
  Schema.Struct({ environmentId: EnvironmentId, cards: Schema.Array(Card) }),
);
const encode = Schema.encodeEffect(Roster);
const decode = Schema.decodeUnknownOption(Roster);

export type BotContact = typeof Card.Type;
export type RosterUpdate = readonly T4Bot[] | "pending" | "clear";

// A disconnected subscription is not an empty snapshot. Persist only contact fields,
// never a charter, PinBoard, inbox item, peer route, task text or authorization.
export function observeBotRoster(
  environmentId: EnvironmentId,
  updates: Stream.Stream<RosterUpdate>,
) {
  return Stream.unwrap(
    Effect.gen(function* () {
      const db = yield* MobileDatabase;
      const clears = db.cacheCleared.pipe(
        Stream.filter((id) => id === null || id === environmentId),
        Stream.map(() => "forgotten" as const),
      );
      let previous: string | null | undefined;
      return Stream.merge(updates, clears, { haltStrategy: "left" }).pipe(
        Stream.mapEffect(
          Effect.fn("MobileBotRoster.persist")(function* (update) {
            if (update === "forgotten") {
              previous = null;
              return [];
            }
            // Read on transition to offline, including after a live cache clear.
            if (update === "pending") {
              const raw = yield* db
                .loadCache(environmentId, "bot-roster", "v1")
                .pipe(Effect.match({ onFailure: () => undefined, onSuccess: Option.getOrNull }));
              previous = raw;
              const saved = Option.getOrNull(decode(raw));
              return saved?.environmentId === environmentId ? saved.cards : [];
            }
            const cards =
              update === "clear"
                ? []
                : update.map(
                    ({
                      threadId,
                      assignedProjectIds,
                      slug,
                      name,
                      shortName,
                      avatar,
                      avatarText,
                      avatarColor,
                    }) => ({
                      threadId,
                      assignedProjectIds,
                      slug,
                      name,
                      shortName,
                      avatar,
                      avatarText,
                      avatarColor,
                    }),
                  );
            const next = cards.length
              ? yield* encode({ environmentId, cards }).pipe(Effect.orElseSucceed(() => null))
              : null;
            if (previous !== next) {
              const saved = yield* Effect.result(
                next === null
                  ? db.removeCache(environmentId, "bot-roster", "v1")
                  : db.saveCache(environmentId, "bot-roster", "v1", 1, next),
              );
              if (saved._tag === "Success") previous = next;
            }
            return cards;
          }),
        ),
      );
    }),
  );
}
