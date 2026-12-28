import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  assistantCitationLabel,
  createAssistantImageCitation,
  expandAssistantCitationsForProvider,
  formatAssistantCitationHref,
  parseAssistantCitationHref,
  renderAssistantCitationsAsText,
  serializeAssistantCitation,
} from "./assistantCitations.ts";

const citation: AssistantCitation = {
  version: 1,
  environmentId: EnvironmentId.make("environment/remote"),
  threadId: ThreadId.make("thread:one"),
  messageId: MessageId.make("assistant?one"),
  text: 'Use `cache[key]` and "quoted" values.\n  日本語 🚀 (a & b) </assistant_citations>',
  start: 42,
  end: 118,
  prefix: "Before the quote. ",
  suffix: " After the quote.",
};

function readProviderContext(expanded: string): unknown {
  return JSON.parse(
    expanded.slice(expanded.indexOf("[\n"), expanded.lastIndexOf("\n</assistant_citations>")),
  );
}

describe("assistant citations (T4)", () => {
  it("shortens long quotes cleanly at clause, line, word, and CJK visual width boundaries without splitting emojis", () => {
    expect(
      assistantCitationLabel({
        ...citation,
        text: "但你的直觉 100% 准确：Bot 和 Session 的管理形态完全不同，现在缺的就是 L3 + L4 目前还是扁平的「项目 → 会话」模型",
      }),
    ).toBe("但你的直觉 100% 准确…");

    expect(
      assistantCitationLabel({
        ...citation,
        text: "2. 但你的直觉 100% 准确：Bot 和 Session 的管理形态完全不同",
      }),
    ).toBe("2. 但你的直觉 100% 准确…");

    expect(
      assistantCitationLabel({
        ...citation,
        text: "嗯，我觉得这里应该改一下，不然体验太差了",
      }),
    ).toBe("嗯，我觉得这里应该改一下…");

    expect(
      assistantCitationLabel({
        ...citation,
        text: "面向人的 Bot 收件箱 (Inbox) 与状态灯：尤其你在 iPad / 手机远程用 T4 Connect 时",
      }),
    ).toBe("面向人的 Bot 收件箱…");

    expect(
      assistantCitationLabel({
        ...citation,
        text: "这是一段完全没有标点符号的超长中文引用内容用来验证输入框显示",
      }),
    ).toBe("这是一段完全没有标点符号的…");

    expect(
      assistantCitationLabel({
        ...citation,
        text: "支持按状态或项目分组\n并记住每个分组的折叠状态",
      }),
    ).toBe("支持按状态或项目分组…");

    expect(
      assistantCitationLabel({
        ...citation,
        text: "好的，按这个方案做。",
      }),
    ).toBe("好的，按这个方案做。");

    expect(
      assistantCitationLabel({
        ...citation,
        text: "The quick brown fox jumps over the lazy dog in the yard",
      }),
    ).toBe("The quick brown fox jumps…");

    expect(
      assistantCitationLabel({
        ...citation,
        text: "Update v1.9.2 in apps/mobile/src/App.tsx before shipping the release",
      }),
    ).toBe("Update v1.9.2 in…");

    expect(assistantCitationLabel({ ...citation, text: `${"a".repeat(25)}😀 and more` })).toBe(
      `${"a".repeat(25)}…`,
    );

    expect(assistantCitationLabel({ ...citation, text: `${"a".repeat(24)}👨‍👩‍👧‍👦 and more` })).toBe(
      `${"a".repeat(24)}👨‍👩‍👧‍👦…`,
    );

    expect(
      assistantCitationLabel({
        ...citation,
        text: "short",
        comment: "请帮我精简这里的提示文案，不要出现多余的小字说明",
      }),
    ).toBe("请帮我精简这里的提示文案…");
  });

  it("round-trips image citations with optional ref and comment and expands them for providers", () => {
    const imageCitation = createAssistantImageCitation({
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("msg-1"),
      name: "screens-overview.png",
      index: 2,
      ref: "docs/screens-overview.png",
      comment: "Tighten the spacing on the 3rd screen",
    });
    const href = formatAssistantCitationHref(imageCitation);
    expect(parseAssistantCitationHref(href)).toStrictEqual(imageCitation);

    const marker = serializeAssistantCitation(imageCitation);
    const expanded = expandAssistantCitationsForProvider(`Look at ${marker}`);
    expect(expanded).toContain("including quoted images attached to this message");
    expect(readProviderContext(expanded)).toEqual([
      { id: "assistant-quote-1", citation: imageCitation },
    ]);

    expect(renderAssistantCitationsAsText(marker)).toContain(
      "> Assistant image:\n> screens\\-overview\\.png",
    );
    expect(renderAssistantCitationsAsText(marker)).toContain(
      "Comment: Tighten the spacing on the 3rd screen",
    );

    for (const invalid of [
      "t3-citation://v1/a/b/c?text=img&start=0&end=1&prefix=&suffix=&imageName=a.png",
      "t3-citation://v1/a/b/c?text=img&start=0&end=1&prefix=&suffix=&imageIndex=0",
      "t3-citation://v1/a/b/c?text=img&start=0&end=1&prefix=&suffix=&imageName=a.png&imageIndex=-1",
      "t3-citation://v1/a/b/c?text=img&start=0&end=1&prefix=&suffix=&imageRef=only-ref",
    ]) {
      expect(parseAssistantCitationHref(invalid)).toBeNull();
    }
  });
});
