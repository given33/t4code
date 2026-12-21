import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";

const make = Effect.gen(function* () {
  const pubsub = yield* PubSub.unbounded<"updated">();
  const workArrived = yield* Latch.make(false);

  const notify = Effect.gen(function* () {
    yield* workArrived.open;
    yield* PubSub.publish(pubsub, "updated");
  }).pipe(Effect.asVoid);

  return {
    notify,
    subscribe: PubSub.subscribe(pubsub),
    workArrived,
  };
});

export class BotBus extends Context.Service<BotBus, Effect.Success<typeof make>>()(
  "t3/t4/bots/BotBus",
) {}

export const layer = Layer.effect(BotBus, make);
