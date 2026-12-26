import { secretForUrl } from "@t3tools/client-runtime/secret-request";
import {
  type UsageSourceKind,
  usageSourceId,
  usageSourceKeyNote,
  usageSourceKeyProblem,
  usageSourceName,
  usageSourceUrlProblem,
  usageSourceUrlTaken,
  usageSourceWithUrl,
} from "@t3tools/client-runtime/usage-sources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DetectMagpieGatewayResult } from "@t3tools/contracts/providerUsageLimits";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import type { UnifiedSettings, UsageLimitSourceConfig } from "@t3tools/contracts/settings";
import { isSecretReference } from "@t3tools/contracts/settingsSecretValue";
import type { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { T, useGT, useMessages, Var } from "gt-react";
import { useId, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";
import { FieldProblem, useSaveEnvironmentSettings } from "./SettingsItemRow";

const MAGPIE_AUTO_URL = "auto";
const MAGPIE_NAME = "Magpie";

function displayUsageSourceName(
  source: Pick<UsageLimitSourceConfig, "kind" | "label" | "url">,
): string {
  const trimmedLabel = source.label?.trim();
  if (trimmedLabel) return trimmedLabel;
  if (source.kind === "magpie" && source.url.trim().toLowerCase() === MAGPIE_AUTO_URL) {
    return MAGPIE_NAME;
  }
  return usageSourceName(source);
}

/** What the dialog is open for: a new source of a kind, or a saved one. */
export interface UsageSourceTarget {
  readonly kind: UsageSourceKind;
  readonly saved: {
    readonly id: UsageLimitSourceId;
    readonly source: UsageLimitSourceConfig;
  } | null;
}

/**
 * Adds or edits a usage source. The key goes once to the environment's secret storage; settings
 * keep only a redaction marker.
 */
export function UsageLimitSourceDialog({
  target: { kind, saved },
  environmentId,
  environmentLabel,
  sources,
  onClose,
}: {
  readonly target: UsageSourceTarget;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly sources: UnifiedSettings["usageLimitSources"];
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const formId = useId();
  const saveSettings = useSaveEnvironmentSettings(environmentId);
  const detectMagpie = useAtomCommand(serverEnvironment.detectMagpieGateway, {
    reportFailure: false,
  });
  const secretSources = useSecretSources(environmentId);
  const isSavedAutoMagpie =
    saved?.source.kind === "magpie" && saved.source.url.trim().toLowerCase() === MAGPIE_AUTO_URL;
  const [label, setLabel] = useState(saved?.source.label ?? "");
  const [magpieAutoDetect, setMagpieAutoDetect] = useState(
    kind === "magpie" ? (saved === null ? true : isSavedAutoMagpie) : false,
  );
  const [detecting, setDetecting] = useState(false);
  const [detection, setDetection] = useState<DetectMagpieGatewayResult | null>(null);
  const [urlDraft, setUrlDraft] = useState(isSavedAutoMagpie ? "" : (saved?.source.url ?? ""));
  const [keyDraft, setKeyDraft] = useState<string | SecretReference>(
    isSecretReference(saved?.source.managementKey) ? saved.source.managementKey : "",
  );
  const [keyValid, setKeyValid] = useState(true);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);

  const http = kind === "http";
  const magpie = kind === "magpie";
  const url = magpie && magpieAutoDetect ? MAGPIE_AUTO_URL : urlDraft.trim();
  // The live entry: another client can change or remove it while this is open.
  const current =
    saved !== null && Object.hasOwn(sources, saved.id) ? sources[saved.id] : undefined;
  const removed = saved !== null && !saving && current === undefined;
  const key = secretForUrl(
    current === undefined ? null : { url: current.url, secret: current.managementKey },
    url,
    typeof keyDraft === "string" ? keyDraft.trim() : keyDraft,
  );
  const duplicate = usageSourceWithUrl(sources, { kind, url }, saved?.id);
  const urlProblem =
    magpie && magpieAutoDetect
      ? duplicate
        ? gt`${{ name: displayUsageSourceName(duplicate) }} already uses auto-detect.`
        : null
      : (usageSourceUrlProblem(url, m) ?? (duplicate ? usageSourceUrlTaken(duplicate, m) : null));
  const keyProblem = !keyValid
    ? gt`Enter a valid secret reference.`
    : magpie
      ? key.refused
        ? usageSourceKeyProblem("http", key, m)
        : null
      : usageSourceKeyProblem(kind, key, m);

  const handleDetectLocal = async () => {
    setDetecting(true);
    const result = await detectMagpie({ environmentId, input: {} });
    setDetecting(false);
    if (result._tag === "Success") {
      setDetection(result.value);
      if (result.value.found && result.value.url && !magpieAutoDetect) {
        setUrlDraft(result.value.url);
      }
    } else {
      setDetection({ found: false });
    }
  };

  const save = async () => {
    setAttempted(true);
    if (saving || removed || urlProblem !== null || keyProblem !== null) return;
    const source: UsageLimitSourceConfig = {
      kind,
      ...(label.trim() ? { label: label.trim() } : {}),
      url,
      managementKey: key.value,
      enabled: current?.enabled ?? true,
    };
    setSaving(true);
    const done = await saveSettings({
      usageLimitSources: { [saved?.id ?? usageSourceId(url, sources, kind)]: source },
    });
    setSaving(false);
    if (!done) return;
    onClose();
    const name = displayUsageSourceName(source);
    toastManager.add({
      type: "success",
      title: saved === null ? gt`Added ${{ name }}` : gt`Saved ${{ name }}`,
      ...(saved === null ? { description: gt`Its limits show in Usage → Limits.` } : {}),
    });
  };

  const keyLabel = magpie
    ? gt`Gateway key (optional, for remote Magpie)`
    : http
      ? gt`Bearer token (optional)`
      : gt`Management key`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {saved !== null
              ? gt`Edit ${{ name: displayUsageSourceName(saved.source) }}`
              : magpie
                ? gt`Connect Magpie`
                : http
                  ? gt`Add an HTTP quota source`
                  : gt`Add a CLIProxyAPI hub`}
          </DialogTitle>
          <DialogDescription>
            {magpie ? (
              <T>
                Sync live subscription quotas, balances, and history from Magpie on{" "}
                <Var>{environmentLabel}</Var> across all connected devices.
              </T>
            ) : http ? (
              <T>
                Shows the limits an endpoint reports. <Var>{environmentLabel}</Var> reads it and
                stores the token.
              </T>
            ) : (
              <T>
                Shows the limits of every Codex, Claude, and Grok account the hub pools.{" "}
                <Var>{environmentLabel}</Var> reads it and stores the key.
              </T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id={formId}
            className="grid gap-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <fieldset disabled={saving} className="contents">
              {magpie ? (
                <div className="grid gap-1.5">
                  <div className="flex flex-col gap-2 rounded-lg border border-border/60 bg-muted/30 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div className="grid gap-0.5">
                        <Label htmlFor="magpie-auto-detect">
                          <T>Auto-detect local Magpie</T>
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          <T>Follows ~/.config/magpie/gateway.json automatically.</T>
                        </p>
                      </div>
                      <Switch
                        id="magpie-auto-detect"
                        checked={magpieAutoDetect}
                        onCheckedChange={(checked) => setMagpieAutoDetect(checked)}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1">
                      <span className="truncate text-xs text-muted-foreground">
                        {detection === null ? (
                          <T>Check whether Magpie is running on this host.</T>
                        ) : detection.found ? (
                          gt`Found Magpie ${{ version: detection.version ? `v${detection.version}` : "" }} at ${{ url: detection.url ?? "" }}`
                        ) : (
                          <T>No local Magpie gateway responded.</T>
                        )}
                      </span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={detecting}
                        onClick={() => void handleDetectLocal()}
                      >
                        {detecting ? <T>Checking…</T> : <T>Detect</T>}
                      </Button>
                    </div>
                  </div>
                  {magpieAutoDetect ? (
                    <FieldProblem>{attempted ? urlProblem : null}</FieldProblem>
                  ) : null}
                </div>
              ) : null}

              {!magpie || !magpieAutoDetect ? (
                <div className="grid gap-1.5">
                  <Label htmlFor="usage-source-url">
                    {magpie ? <T>Gateway URL</T> : http ? <T>Endpoint URL</T> : <T>Hub URL</T>}
                  </Label>
                  <Input
                    id="usage-source-url"
                    dir="ltr"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={
                      magpie
                        ? "http://127.0.0.1:3425"
                        : http
                          ? "https://example.com/quota.json"
                          : "https://hub.example.ts.net:8318"
                    }
                    value={urlDraft}
                    aria-invalid={attempted && urlProblem !== null}
                    onChange={(event) => setUrlDraft(event.target.value)}
                    autoFocus={!magpie}
                  />
                  <FieldProblem>{attempted ? urlProblem : null}</FieldProblem>
                </div>
              ) : null}

              <div className="grid gap-1.5">
                <Label htmlFor="usage-source-key">{keyLabel}</Label>
                <SecretSourceInput
                  id="usage-source-key"
                  aria-label={keyLabel}
                  aria-invalid={attempted && keyProblem !== null}
                  value={keyDraft}
                  configured={key.stored}
                  sources={secretSources}
                  environmentId={environmentId}
                  onChange={(event) => setKeyDraft(event.target.value)}
                  onSecretChange={(secret) => setKeyDraft(secret ?? "")}
                  onValidityChange={setKeyValid}
                />
                {attempted && keyProblem !== null ? (
                  <FieldProblem>{keyProblem}</FieldProblem>
                ) : key.leftBehind && keyDraft === "" ? (
                  <p className="text-xs text-muted-foreground">
                    {usageSourceKeyNote(magpie ? "http" : kind, m)}
                  </p>
                ) : null}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="usage-source-label">
                  <T>Name (optional)</T>
                </Label>
                <Input
                  id="usage-source-label"
                  placeholder={
                    magpie
                      ? gt`Defaults to Magpie`
                      : usageSourceUrlProblem(url) === null
                        ? usageSourceName({ url })
                        : gt`If empty, uses the host name`
                  }
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                />
              </div>
              <FieldProblem>
                {removed ? gt`This usage source no longer exists.` : null}
              </FieldProblem>
            </fieldset>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="ghost" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button type="submit" form={formId} aria-busy={saving} disabled={saving || removed}>
            {saving ? <Spinner /> : null}
            {saved === null
              ? saving
                ? gt`Adding`
                : magpie
                  ? gt`Connect Magpie`
                  : gt`Add source`
              : saving
                ? gt`Saving`
                : gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
