import { useAtomValue } from "@effect/atom-react";
import {
  secretRequestFailureMessage,
  type SecretRequestItem,
  type SecretRequestReply,
  type SecretRequestSource,
} from "@t3tools/client-runtime/secret-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  findRememberedSecretMatch,
  IDLE_REMEMBERED_SECRETS_ATOM,
  isRememberedSecretNotFoundFailure,
  resolveRememberedSecretCandidate,
} from "@t3tools/client-runtime/t4/remembered-secrets";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState, type RefObject } from "react";
import { Pressable, View, type ColorValue } from "react-native";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";

export function useMobileRememberedSecret(input: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly source: SecretRequestSource | null;
  readonly inFlight: RefObject<boolean>;
  readonly setSubmitting: (submitting: boolean) => void;
  readonly setError: (error: string | null) => void;
}) {
  const m = useMessages();
  const forgetRemembered = useAtomCommand(serverEnvironment.forgetRememberedSecret, {
    label: "forget remembered secret",
    reportFailure: false,
    reportDefect: false,
  });
  const candidate = resolveRememberedSecretCandidate(input.item);
  const rememberedResult = useAtomValue(
    candidate !== null
      ? serverEnvironment.listRememberedSecrets({ environmentId: input.environmentId, input: {} })
      : IDLE_REMEMBERED_SECRETS_ATOM,
  );
  const rememberedMatch = findRememberedSecretMatch(rememberedResult, candidate);
  const [enterManually, setEnterManually] = useState(false);
  const [remember, setRemember] = useState(() => candidate?.defaultRemember ?? false);
  const usingRemembered = input.source === null && rememberedMatch !== null && !enterManually;

  const { inFlight: inFlightRef } = input;
  const handleForget = async () => {
    if (rememberedMatch === null || inFlightRef.current) return;
    inFlightRef.current = true;
    input.setSubmitting(true);
    input.setError(null);
    const result = await forgetRemembered({
      environmentId: input.environmentId,
      input: { key: rememberedMatch.key },
    }).finally(() => {
      inFlightRef.current = false;
      input.setSubmitting(false);
    });
    if (result._tag === "Success") {
      setEnterManually(true);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      input.setError(secretRequestFailureMessage(squashAtomCommandFailure(result), m));
    }
  };

  const handleSendFailure = (reply: SecretRequestReply, failure: unknown) => {
    if (isRememberedSecretNotFoundFailure(reply, failure)) {
      setEnterManually(true);
    }
  };

  return {
    candidate,
    rememberedMatch,
    usingRemembered,
    remember,
    setRemember,
    setEnterManually,
    handleForget,
    handleSendFailure,
  };
}

export function T4MobileRememberedSecretBanner(props: {
  readonly iconColor: ColorValue;
  readonly submitting: boolean;
  readonly onEnterManually: () => void;
  readonly onForget: () => void;
}) {
  const gt = useGT();
  return (
    <View className="gap-2.5">
      <View className="flex-row items-center justify-between gap-2 rounded-xl border border-border bg-subtle/60 px-3 py-2.5">
        <View className="flex-1 flex-row items-center gap-2">
          <SymbolView
            name={{ ios: "lock", android: "lock" }}
            size={14}
            tintColor={props.iconColor}
            type="monochrome"
          />
          <Text className="flex-1 font-sans text-sm text-foreground-muted" numberOfLines={1}>
            {gt`Saved on this machine`}
          </Text>
        </View>
        <View className="flex-row items-center gap-2">
          <Button
            label={gt`Enter manually`}
            tone="text"
            disabled={props.submitting}
            onPress={props.onEnterManually}
          />
          <Button
            label={gt`Forget`}
            tone="text"
            disabled={props.submitting}
            onPress={props.onForget}
          />
        </View>
      </View>
    </View>
  );
}

export function T4MobileRememberSecretToggle(props: {
  readonly remember: boolean;
  readonly submitting: boolean;
  readonly hasSaved: boolean;
  readonly onToggleRemember: () => void;
  readonly onUseSaved: () => void;
}) {
  const gt = useGT();
  return (
    <View className="flex-row items-center justify-between gap-2">
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: props.remember, disabled: props.submitting }}
        disabled={props.submitting}
        className="flex-1 flex-row items-center gap-2 py-0.5"
        onPress={props.onToggleRemember}
      >
        <View
          className={
            props.remember
              ? "size-4 items-center justify-center rounded border border-foreground bg-foreground"
              : "size-4 items-center justify-center rounded border border-border bg-transparent"
          }
        >
          {props.remember ? (
            <SymbolView
              name="checkmark"
              size={10}
              tintColorClassName="accent-background"
              type="monochrome"
            />
          ) : null}
        </View>
        <Text className="flex-1 font-sans text-xs text-foreground-muted">
          {gt`Remember on this machine for one-click approval next time`}
        </Text>
      </Pressable>
      {props.hasSaved ? (
        <Button
          label={gt`Use saved`}
          tone="text"
          disabled={props.submitting}
          onPress={props.onUseSaved}
        />
      ) : null}
    </View>
  );
}
