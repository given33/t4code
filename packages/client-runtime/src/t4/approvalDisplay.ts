import type {
  ProviderApprovalOption,
  ProviderRequestKind,
} from "@t3tools/contracts/providerPolicy";
import { type M, mSource, msg, type Msg } from "gt-i18n";

const GENERIC_APPROVAL_DETAILS = new Set([
  "Ran command",
  "Run command",
  "Command",
  "Read file",
  "Changed files",
  "Tool",
]);

/** Drops generic past-tense/placeholder tool summaries so approval UIs show a real prompt or localized kind label. */
export function normalizeApprovalDetail(detail: string | undefined): string | undefined {
  const trimmed = detail?.trim();
  if (!trimmed || GENERIC_APPROVAL_DETAILS.has(trimmed)) return undefined;
  return trimmed;
}

const APPROVAL_KIND_LABELS: Record<ProviderRequestKind, string | Msg> = {
  command: msg("Command approval"),
  "file-change": msg("File change approval"),
  "file-read": msg("File read approval"),
  permission: msg("App permission approval"),
  "mcp-elicitation": msg("App access approval"),
};

export function approvalRequestKindLabel(
  requestKind: ProviderRequestKind,
  resolve: M = mSource,
): string {
  return resolve(APPROVAL_KIND_LABELS[requestKind]);
}

const STANDARD_APPROVAL_OPTION_LABELS: Readonly<Record<string, string | Msg>> = {
  "Allow once": msg({ context: "verb, approves an approval request once" })`Allow once`,
  "Allow for this thread": msg("Allow for this thread"),
  "Allow for this session": msg("Allow for this session"),
  "Always allow this session": msg("Always allow this session"),
  "Allow all edits this session": msg("Allow all edits this session"),
  "Allow session": msg("Allow session"),
  Approve: msg({ context: "verb, response to an approval request" })`Approve`,
  Deny: msg({ context: "verb, response to an approval request" })`Deny`,
  Decline: msg({ context: "verb, response to an approval request" })`Decline`,
  Reject: msg({ context: "verb, response to an approval request" })`Reject`,
  Cancel: msg({ context: "verb, response to an approval request" })`Cancel`,
};

/** Translates standard server-authored approval option labels while preserving dynamic/custom provider labels. */
function localizeApprovalOptionLabel(label: string, resolve: M = mSource): string {
  const entry = Object.hasOwn(STANDARD_APPROVAL_OPTION_LABELS, label)
    ? STANDARD_APPROVAL_OPTION_LABELS[label]
    : undefined;
  return entry !== undefined ? resolve(entry) : label;
}

export function localizeApprovalOptions(
  options: ReadonlyArray<ProviderApprovalOption>,
  resolve: M = mSource,
): ReadonlyArray<ProviderApprovalOption> {
  return options.map((option) => {
    const label = localizeApprovalOptionLabel(option.label, resolve);
    return label === option.label ? option : { ...option, label };
  });
}
