import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import type * as EffectAcpSchema from "effect-acp/compat";
import type { AcpAdapterFlavor } from "@t3tools/provider-acp/server/adapter";
import {
  normalizeAntigravityToolCall as normalize,
  extractAntigravityElicitationForm as upstreamForm,
} from "../AntigravityProtocol.ts";

const ElicitationChoice = Schema.Struct({
  const: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  description: Schema.optional(Schema.NullOr(Schema.String)),
});
type ElicitationChoice = typeof ElicitationChoice.Type;

const isElicitationForm = Schema.is(
  Schema.Struct({
    properties: Schema.Record(Schema.String, Schema.Unknown),
    required: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  }),
);
const isSingleElicitationQuestion = Schema.is(
  Schema.Struct({
    type: Schema.Literal("string"),
    title: TrimmedNonEmptyString,
    oneOf: Schema.NonEmptyArray(ElicitationChoice),
    enum: Schema.optional(Schema.Null),
  }),
);
const isMultiElicitationQuestion = Schema.is(
  Schema.Struct({
    type: Schema.Literal("array"),
    title: TrimmedNonEmptyString,
    items: Schema.Struct({
      type: Schema.optional(Schema.Null),
      anyOf: Schema.NonEmptyArray(ElicitationChoice),
      enum: Schema.optional(Schema.Null),
    }),
    minItems: Schema.optional(Schema.Null),
    maxItems: Schema.optional(Schema.Null),
  }),
);
const isElicitationCompanion = Schema.is(
  Schema.Struct({
    type: Schema.Literal("string"),
    oneOf: Schema.optional(Schema.Null),
    enum: Schema.optional(Schema.Null),
    anyOf: Schema.optional(Schema.Null),
  }),
);

function antigravityOptionLabels(
  choices: ReadonlyArray<ElicitationChoice>,
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const choice of choices) {
    const label = choice.title.trim();
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const used = new Set<string>();
  for (const choice of choices) {
    const label = choice.title.trim();
    if ((counts.get(label) ?? 0) === 1) used.add(label);
  }
  const labels = new Map<string, string>();
  for (const [index, choice] of choices.entries()) {
    const base = choice.title.trim();
    let label = base;
    if ((counts.get(base) ?? 0) > 1) {
      let suffix = index + 1;
      label = `${base} (${suffix})`;
      while (used.has(label)) {
        suffix += 1;
        label = `${base} (${suffix})`;
      }
    }
    used.add(label);
    labels.set(choice.const, label);
  }
  return labels;
}

// Matches file references appended by `appendUserInputAttachmentPaths`.
const QUESTION_ATTACHMENT_PATTERN = /^Attached (?:image|file) "(?:\\.|[^"\\\r\n])*": "/;

function extractElicitationChoices(field: unknown):
  | {
      readonly title: string;
      readonly choices: ReadonlyArray<ElicitationChoice>;
      readonly multiSelect: boolean;
    }
  | undefined {
  if (isSingleElicitationQuestion(field)) {
    return { title: field.title.trim(), choices: field.oneOf, multiSelect: false };
  }
  if (isMultiElicitationQuestion(field)) {
    return { title: field.title.trim(), choices: field.items.anyOf, multiSelect: true };
  }
  return undefined;
}

/**
 * ask_question pairs each qN choice (single- or multi-select) with a qN_other text field and
 * puts the question text in title. Fold each pair into one question and route custom answers or
 * attachment notes to qN_other (agy appends qN_other to the resolved option labels).
 */
const nativeForm: NonNullable<AcpAdapterFlavor["extractElicitationForm"]> = (request) => {
  if (request.mode !== "form" || !isElicitationForm(request.requestedSchema)) return undefined;
  const { properties, required } = request.requestedSchema;
  if (required !== undefined && required !== null && required.length > 0) return undefined;

  const matched: Array<{
    readonly id: string;
    readonly index: number;
    readonly title: string;
    readonly choices: ReadonlyArray<ElicitationChoice>;

    readonly optionLabels: ReadonlyMap<string, string>;
    readonly answerValues: ReadonlyMap<string, string>;
    readonly multiSelect: boolean;
  }> = [];

  for (const [id, field] of Object.entries(properties)) {
    if (!/^q[1-9]\d*$/.test(id)) continue;
    const parsed = extractElicitationChoices(field);
    const companionId = `${id}_other`;
    if (
      parsed === undefined ||
      !Object.hasOwn(properties, companionId) ||
      !isElicitationCompanion(properties[companionId])
    ) {
      return undefined;
    }
    const optionValues = new Set(parsed.choices.map((option) => option.const));
    if (optionValues.size !== parsed.choices.length) return undefined;
    const optionLabels = antigravityOptionLabels(parsed.choices);
    const answerValues = new Map<string, string>();
    for (const option of parsed.choices) {
      answerValues.set(option.const, option.const);
      answerValues.set(optionLabels.get(option.const)!, option.const);
    }
    matched.push({
      id,
      index: Number(id.slice(1)),
      title: parsed.title,
      choices: parsed.choices,

      optionLabels,
      answerValues,
      multiSelect: parsed.multiSelect,
    });
  }

  // Leave partial or differently shaped forms to the generic ACP fallback.
  if (matched.length === 0 || Object.keys(properties).length !== matched.length * 2) {
    return undefined;
  }

  // Go serializes map keys lexicographically (q1, q10, q2); restore numeric order.
  matched.sort((left, right) => left.index - right.index);

  const questions: OrchestrationV2UserInputQuestion[] = matched.map((entry, position) => ({
    id: entry.id,
    header: `Question ${position + 1}`,
    question: entry.title,
    options: entry.choices.map((option) => {
      const label = entry.optionLabels.get(option.const)!;
      return {
        label,
        value: option.const,
        description: option.description?.trim() || label,
      };
    }),
    ...(entry.multiSelect ? { multiSelect: true } : {}),
  }));

  return {
    questions,
    respond: (answers) => {
      const entries: Array<[string, EffectAcpSchema.ElicitationContentValue]> = [];
      for (const entry of matched) {
        const answer = Object.hasOwn(answers, entry.id) ? answers[entry.id] : undefined;
        const companionId = `${entry.id}_other`;

        if (entry.multiSelect) {
          if (Array.isArray(answer)) {
            const selected = new Set<string>();
            const notes: string[] = [];
            for (const item of answer) {
              if (typeof item !== "string") return { action: "cancel" };
              const optionValue = entry.answerValues.get(item);
              if (optionValue !== undefined) {
                selected.add(optionValue);
              } else if (QUESTION_ATTACHMENT_PATTERN.test(item)) {
                notes.push(item);
              } else {
                const marker = item.indexOf("\n\n");
                if (marker >= 0) {
                  const prefix = item.slice(0, marker);
                  const note = item.slice(marker + 2);
                  const optionValue = entry.answerValues.get(prefix);
                  if (optionValue !== undefined && note.trim().length > 0) {
                    selected.add(optionValue);
                    notes.push(note);
                    continue;
                  }
                }
                return { action: "cancel" };
              }
            }
            if (selected.size === 0 && notes.length === 0) return { action: "cancel" };
            if (selected.size > 0) entries.push([entry.id, [...selected]]);
            if (notes.length > 0) entries.push([companionId, notes.join("\n")]);
          } else if (typeof answer === "string" && answer.trim().length > 0) {
            entries.push([companionId, answer]);
          } else {
            return { action: "cancel" };
          }
          continue;
        }

        if (typeof answer !== "string" || answer.trim().length === 0) {
          return { action: "cancel" };
        }
        const optionValue = entry.answerValues.get(answer);
        if (optionValue !== undefined) {
          entries.push([entry.id, optionValue]);
          continue;
        }
        const marker = answer.indexOf("\n\n");
        if (marker >= 0) {
          const prefix = answer.slice(0, marker);
          const note = answer.slice(marker + 2);
          const prefixValue = entry.answerValues.get(prefix);
          if (prefixValue !== undefined && note.trim().length > 0) {
            entries.push([entry.id, prefixValue], [companionId, note]);
            continue;
          }
        }
        entries.push([companionId, answer]);
      }
      return { action: "accept", content: Object.fromEntries(entries) };
    },
  };
};
const ANTIGRAVITY_WEB_SEARCH_BARE_TITLE = /^\s*(?:searched|searching)\s*$/iu;

const AntigravityWebSearchInput = Schema.Struct({
  query: TrimmedNonEmptyString,
  domain: Schema.optional(Schema.String),
});
const decodeAntigravityWebSearchInput = Schema.decodeUnknownOption(AntigravityWebSearchInput, {
  onExcessProperty: "error",
});

/**
 * Antigravity titles `search_web` steps "Searched" (its `search: web` render hint is not sent
 * over ACP). Distinguish them from local search tools by the `search_web` schema (`query`,
 * optional `domain`, and no filesystem locations).
 */
function isAntigravityWebSearchToolCall(
  kind: string | undefined,
  rawTitle: string | undefined,
  data: Record<string, unknown>,
): boolean {
  if (kind !== "search" || !ANTIGRAVITY_WEB_SEARCH_BARE_TITLE.test(rawTitle ?? "")) {
    return false;
  }
  if (Array.isArray(data.locations) && data.locations.length > 0) {
    return false;
  }
  return Option.isSome(decodeAntigravityWebSearchInput(data.rawInput));
}

export const extractAntigravityElicitationForm: typeof upstreamForm = (request) => {
  const form = nativeForm(request);
  if (!form) return upstreamForm(request);
  // agy's paired questions lack a required list but reject a partially answered form.
  return {
    ...form,
    questions: form.questions.map((question) => ({ ...question, required: true })),
  };
};

export const normalizeAntigravityToolCall: typeof normalize = (...args) => {
  const tool = normalize(...args);
  const title = typeof tool.data.title === "string" ? tool.data.title : tool.title;
  return isAntigravityWebSearchToolCall(tool.kind, title, tool.data)
    ? { ...tool, title: "Web search", data: { ...tool.data, title: "Web search" } }
    : tool;
};
