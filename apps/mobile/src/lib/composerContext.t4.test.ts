import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { collectComposerInlineTokens } from "@t3tools/shared/composerInlineTokens";
import { markdownMathRanges } from "@t3tools/shared/markdownMath";
import { describe, expect, it } from "vite-plus/test";

import {
  buildStandaloneAssistantCitationInsertion,
  composerContextEditorTokens,
  composerSkillLabels,
} from "./composerContext";

describe("mobile composer citation insertion (T4)", () => {
  it("places each inserted assistant citation on its own line in mobile composer drafts", () => {
    const makeCitation = (text: string) => ({
      version: 1 as const,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("msg-1"),
      text,
      start: 0,
      end: text.length,
      prefix: "",
      suffix: "",
    });
    const firstCitation = makeCitation("First quote");
    const secondCitation = makeCitation("Second quote");
    const serializedFirst = serializeAssistantCitation(firstCitation);
    const serializedSecond = serializeAssistantCitation(secondCitation);

    const first = buildStandaloneAssistantCitationInsertion(
      { text: "", start: 0, end: 0 },
      firstCitation,
    );
    expect(first.nextText).toBe(`${serializedFirst} `);
    expect(first.replacementRange).toEqual({ text: "", start: 0, end: 0 });

    const second = buildStandaloneAssistantCitationInsertion(
      { text: first.nextText, start: first.nextText.length, end: first.nextText.length },
      secondCitation,
    );
    expect(second.nextText).toBe(`${serializedFirst}\n${serializedSecond} `);
    expect(second.replacementRange).toEqual({
      text: first.nextText,
      start: serializedFirst.length,
      end: first.nextText.length,
    });

    const afterText = buildStandaloneAssistantCitationInsertion(
      { text: "Look at this   ", start: 15, end: 15 },
      firstCitation,
    );
    expect(afterText.nextText).toBe(`Look at this\n${serializedFirst} `);

    const onNewLine = buildStandaloneAssistantCitationInsertion(
      {
        text: `${serializedFirst}\n  `,
        start: serializedFirst.length + 3,
        end: serializedFirst.length + 3,
      },
      secondCitation,
    );
    expect(onNewLine.nextText).toBe(`${serializedFirst}\n${serializedSecond} `);

    const midLine = buildStandaloneAssistantCitationInsertion(
      { text: "hello world", start: 5, end: 5 },
      firstCitation,
    );
    expect(midLine.nextText).toBe(`hello\n${serializedFirst} world`);
  });

  it("exposes quote excerpt, flattened comment preview, and 1-based index for citation editor tokens", () => {
    const envId = EnvironmentId.make("env-1");
    const first = serializeAssistantCitation({
      version: 1,
      environmentId: envId,
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("msg-1"),
      text: "还是旧的 8 项配置",
      comment: "毫无疑问，\n直接需要更新",
      start: 0,
      end: 9,
      prefix: "",
      suffix: "",
    });
    const second = serializeAssistantCitation({
      version: 1,
      environmentId: envId,
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("msg-1"),
      text: "旧方案默认 macOS 是原生开发",
      start: 20,
      end: 35,
      prefix: "",
      suffix: "",
    });
    const prompt = `${first}\n${second}`;
    const tokens = composerContextEditorTokens(
      prompt,
      collectComposerInlineTokens(prompt, { findMath: markdownMathRanges }),
      composerSkillLabels([]),
    );
    expect(tokens).toEqual([
      expect.objectContaining({
        type: "citation",
        value: "还是旧的 8 项配置",
        comment: "毫无疑问， 直接需要更新",
        citationIndex: 1,
      }),
      expect.objectContaining({
        type: "citation",
        value: "旧方案默认 macOS 是原生开…",
        comment: undefined,
        citationIndex: 2,
      }),
    ]);
  });
});
