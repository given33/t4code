import { useAtomValue } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionCatalogEntry,
  type ConnectionRoute,
  connectionRouteId,
  offTailnetHint,
  routeOutcomeText,
  unusedWithTailnetSignIn,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { environmentCatalog } from "../../../connection/catalog";
import { cn } from "../../../lib/cn";

const UNUSED_WITH_TAILNET_SIGN_IN = msg("Not used with Tailscale sign-in");

export interface RouteTailnetNote {
  readonly text: string;
  readonly failed: boolean;
}

/** Per-route probe results and the off-tailnet hint for an environment's saved routes. */
export function useRouteTailnetStatus(environmentId: EnvironmentId) {
  const messages = useMessages();
  const state = AsyncResult.getOrElse(
    useAtomValue(environmentCatalog.stateAtom(environmentId)),
    () => AVAILABLE_CONNECTION_STATE,
  );
  const outcomes = new Map(state.routes.map((outcome) => [outcome.routeId, outcome]));
  const hint = offTailnetHint(state, messages);
  return {
    hint,
    noteFor: (
      entry: ConnectionCatalogEntry,
      route: ConnectionRoute,
      shown: boolean,
    ): RouteTailnetNote | null => {
      if (!shown) return null;
      if (unusedWithTailnetSignIn(entry, route)) {
        return { text: messages(UNUSED_WITH_TAILNET_SIGN_IN), failed: false };
      }
      const outcome = outcomes.get(connectionRouteId(route.target));
      return outcome === undefined
        ? null
        : { text: routeOutcomeText(outcome, messages), failed: outcome.result !== "answered" };
    },
  };
}

export function RouteTailnetNoteText(props: { readonly note: RouteTailnetNote | null }) {
  if (props.note === null) return null;
  return (
    <Text
      numberOfLines={1}
      className={cn(
        "text-sm",
        props.note.failed ? "text-danger-foreground" : "text-foreground-muted",
      )}
    >
      {props.note.text}
    </Text>
  );
}

export function RouteTailnetHint(props: { readonly hint: string | null }) {
  if (props.hint === null) return null;
  return (
    <View className="px-4 py-2.5">
      <Text className="text-xs leading-relaxed text-foreground-muted">{props.hint}</Text>
    </View>
  );
}
