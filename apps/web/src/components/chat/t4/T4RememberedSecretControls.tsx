import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
import { T, useMessages } from "gt-react";
import { KeyRoundIcon } from "lucide-react";
import { useState, type RefObject } from "react";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";

export function useWebRememberedSecret(input: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly source: SecretRequestSource | null;
  readonly inFlight: RefObject<boolean>;
  readonly setSubmitting: (submitting: boolean) => void;
  readonly setError: (error: string | null) => void;
}) {
  const messages = useMessages();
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
      input.setError(secretRequestFailureMessage(squashAtomCommandFailure(result), messages));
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

export function T4RememberedSecretBanner(props: {
  readonly submitting: boolean;
  readonly onEnterManually: () => void;
  readonly onForget: () => void;
  readonly onDecline: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="flex min-w-0 items-center gap-1.5 px-1 text-xs text-muted-foreground">
        <KeyRoundIcon className="size-3.5 shrink-0 text-foreground/70" aria-hidden />
        <span className="truncate">
          <T>Saved on this machine</T>
        </span>
      </span>
      <div className="ms-auto flex max-w-full flex-wrap items-center justify-end gap-1">
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={props.submitting}
          onClick={props.onEnterManually}
        >
          <T>Enter manually</T>
        </Button>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={props.submitting}
          onClick={props.onForget}
        >
          <T>Forget</T>
        </Button>
        <Button type="submit" disabled={props.submitting}>
          <T>Approve with saved password</T>
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          disabled={props.submitting}
          onClick={props.onDecline}
        >
          <T>Decline</T>
        </Button>
      </div>
    </div>
  );
}

export function T4RememberSecretToggle(props: {
  readonly id: string;
  readonly remember: boolean;
  readonly submitting: boolean;
  readonly hasSaved: boolean;
  readonly onRememberChange: (remember: boolean) => void;
  readonly onUseSaved: () => void;
}) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 px-1">
      <label
        htmlFor={props.id}
        className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none"
      >
        <Checkbox
          id={props.id}
          checked={props.remember}
          disabled={props.submitting}
          onCheckedChange={(checked) => props.onRememberChange(Boolean(checked))}
        />
        <span>
          <T>Remember on this machine for one-click approval next time</T>
        </span>
      </label>
      {props.hasSaved ? (
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={props.submitting}
          onClick={props.onUseSaved}
        >
          <T>Use saved</T>
        </Button>
      ) : null}
    </div>
  );
}
