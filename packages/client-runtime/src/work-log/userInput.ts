import {
  type OrchestrationV2TurnItem,
  type UserInputAttachmentAnswerPayload,
} from "@t3tools/contracts";
import { composerContextProviderTextForDisplay } from "@t3tools/shared/composerContextReferences";
import { mFallback, msg, type M } from "gt-i18n";

export interface QuestionAnswerDisplayQuestion {
  readonly id: string;
  readonly question?: string | undefined;
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly value?: string | undefined;
  }>;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function userInputRequestQuestions(item: OrchestrationV2TurnItem | undefined) {
  return item?.type === "user_input_request" ? item.questions : undefined;
}

function resolveOptionLabel(
  value: string,
  question: QuestionAnswerDisplayQuestion | undefined,
): string {
  const options = question?.options;
  if (!Array.isArray(options) || options.length === 0) return value;
  const direct = options.find((option) => option.value !== undefined && option.value === value);
  if (direct && direct.label.trim().length > 0) return direct.label;
  // Providers like Antigravity submit `"<optionValue>\n\n<attachment note>"` for option + note.
  const marker = value.indexOf("\n\n");
  if (marker >= 0) {
    const prefix = value.slice(0, marker);
    const matched = options.find((option) => option.value !== undefined && option.value === prefix);
    if (matched && matched.label.trim().length > 0) {
      return `${matched.label}${value.slice(marker)}`;
    }
  }
  return value;
}

export function getQuestionAnswerText(
  value: unknown,
  question?: QuestionAnswerDisplayQuestion,
): string {
  // Answers holding context chips are stored in provider form.
  if (typeof value === "string") {
    return composerContextProviderTextForDisplay(resolveOptionLabel(value, question));
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => getQuestionAnswerText(entry, question))
      .filter(Boolean)
      .join(", ");
  }
  const nested = record(value);
  return nested ? getQuestionAnswerText(nested.answers, question) : "";
}

export function getQuestionAnswerHistory(
  answer: UserInputAttachmentAnswerPayload,
  questions: ReturnType<typeof userInputRequestQuestions>,
  resolve: M = mFallback,
) {
  const ids = new Set([
    ...Object.keys(answer.questionTextById ?? {}),
    ...Object.keys(answer.answers),
    ...Object.keys(answer.attachmentsByQuestionId),
  ]);
  const entries = Array.from(ids, (id) => {
    const question = questions?.find((candidate) => candidate.id === id);
    const value = answer.answers[id];
    return {
      id,
      question: answer.questionTextById?.[id] || question?.question,
      text:
        question?.multiSelect && !question.required && Array.isArray(value) && value.length === 0
          ? resolve(msg("None selected"))
          : getQuestionAnswerText(value, question),
      attachments: answer.attachmentsByQuestionId[id] ?? [],
    };
  });
  const preview =
    entries
      .map((entry) => entry.text)
      .filter(Boolean)
      .join(" · ") ||
    entries.flatMap((entry) => entry.attachments.map((file) => file.name)).join(", ");
  return { entries, preview: preview.replace(/\s+/g, " ").trim() };
}

export function getQuestionTextPreview(answer: UserInputAttachmentAnswerPayload): string {
  return Object.values(answer.questionTextById ?? {})
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}

export function getQuestionAnswerPreview(
  answer: UserInputAttachmentAnswerPayload,
  questions?: ReadonlyArray<QuestionAnswerDisplayQuestion>,
): string {
  const questionById =
    questions && questions.length > 0
      ? new Map(questions.map((question) => [question.id, question] as const))
      : undefined;
  const answers = Object.entries(answer.answers)
    .map(([questionId, value]) => getQuestionAnswerText(value, questionById?.get(questionId)))
    .filter(Boolean);
  const attachments = Object.values(answer.attachmentsByQuestionId)
    .flat()
    .map((attachment) => attachment.name);
  return (
    answers.length > 0
      ? answers.join(" · ")
      : attachments.length > 0
        ? attachments.join(", ")
        : Object.values(answer.questionTextById ?? {}).join(" · ")
  )
    .replace(/\s+/g, " ")
    .trim();
}

export function hasQuestionAnswer(answer: UserInputAttachmentAnswerPayload): boolean {
  return (
    Object.values(answer.answers).some((value) => getQuestionAnswerText(value)) ||
    Object.values(answer.attachmentsByQuestionId).some((attachments) => attachments.length > 0)
  );
}
