import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import {
  buildDocJson,
  ComposerBlockExtensions,
  ComposerBoldExtension,
  ComposerCodeBlockExtension,
  ComposerCodeExtension,
  ComposerItalicExtension,
  ComposerListExtensions,
  ComposerStrikeExtension,
  ComposerTaskItemExtension,
  ComposerTaskListExtension,
  serializeEditorDoc,
} from "~/composer-rich-text-doc";
import {
  ComposerCjkMarkdownExtension,
  convertCjkCodeFenceOnEnter,
  exitCjkCodeBlockOnClosingFence,
} from "./composerCjkMarkdown";

function createEditor(value = "") {
  const editor = new Editor({
    extensions: [
      StarterKit.configure({
        blockquote: false,
        bulletList: false,
        codeBlock: false,
        heading: false,
        horizontalRule: false,
        listItem: false,
        orderedList: false,
        trailingNode: false,
        code: false,
        italic: false,
        bold: false,
        strike: false,
      }),
      ComposerCjkMarkdownExtension,
      ComposerItalicExtension,
      ComposerBoldExtension,
      ComposerStrikeExtension,
      ComposerCodeExtension,
      ComposerCodeBlockExtension,
      ...ComposerBlockExtensions,
      ...ComposerListExtensions,
      ComposerTaskListExtension,
      ComposerTaskItemExtension,
    ],
    content: buildDocJson(value, (name) => ({ label: name, description: null })),
  });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.atEnd(editor.state.doc)));
  onTestFinished(() => editor.destroy());
  return editor;
}

/** Simulates typing text one character at a time through ProseMirror's handleTextInput pipeline. */
function typeText(editor: Editor, text: string) {
  for (const char of text) {
    const { from, to } = editor.state.selection;
    let handled = false;
    for (const plugin of editor.state.plugins) {
      if (
        plugin.props.handleTextInput?.call(plugin, editor.view, from, to, char, () =>
          editor.state.tr.insertText(char, from, to),
        )
      ) {
        handled = true;
        break;
      }
    }
    if (!handled) {
      editor.view.dispatch(editor.state.tr.insertText(char, from, to));
    }
  }
}

function expectRoundTrip(editor: Editor) {
  const markdown = serializeEditorDoc(editor.state.doc).value;
  const rebuilt = editor.schema.nodeFromJSON(
    buildDocJson(markdown, (name) => ({ label: name, description: null })),
  );
  expect(editor.state.doc.toString()).toBe(rebuilt.toString());
}

describe("ComposerCjkMarkdownExtension", () => {
  it.each(["》 ", "＞ ", "〉 ", "》\u3000", ">\u3000"])(
    "converts %j at line start into a standard blockquote",
    (trigger) => {
      const editor = createEditor();
      typeText(editor, `${trigger}引用内容`);
      expect(editor.state.doc.firstChild?.type.name).toBe("blockquote");
      expect(serializeEditorDoc(editor.state.doc).value).toBe("> 引用内容");
      expectRoundTrip(editor);
    },
  );

  it("lets undoInputRule revert `》 ` back to literal text", () => {
    const editor = createEditor();
    typeText(editor, "》 ");
    expect(editor.state.doc.firstChild?.type.name).toBe("blockquote");
    expect(editor.commands.undoInputRule()).toBe(true);
    expect(editor.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(editor.state.doc.textContent).toBe("》 ");
  });

  it.each([
    ["＃ ", 1, "# 标题"],
    ["＃＃ ", 2, "## 标题"],
    ["＃＃＃ ", 3, "### 标题"],
    ["#\u3000", 1, "# 标题"],
  ])("converts %j into heading level %i", (trigger, level, expectedMarkdown) => {
    const editor = createEditor();
    typeText(editor, `${trigger}标题`);
    expect(editor.state.doc.firstChild?.type.name).toBe("heading");
    expect(editor.state.doc.firstChild?.attrs.level).toBe(level);
    expect(serializeEditorDoc(editor.state.doc).value).toBe(expectedMarkdown);
    expectRoundTrip(editor);
  });

  it.each([
    ["1、 ", 1, "1. 第一项"],
    ["2。 ", 2, "2. 第一项"],
    ["3． ", 3, "3. 第一项"],
    ["4） ", 4, "4) 第一项"],
    ["5.\u3000", 5, "5. 第一项"],
  ])("converts %j into orderedList starting at %i", (trigger, start, expectedMarkdown) => {
    const editor = createEditor();
    typeText(editor, `${trigger}第一项`);
    expect(editor.state.doc.firstChild?.type.name).toBe("orderedList");
    expect(editor.state.doc.firstChild?.attrs.start).toBe(start);
    expect(serializeEditorDoc(editor.state.doc).value).toBe(expectedMarkdown);
    expectRoundTrip(editor);
  });

  it.each([
    ["· ", "- 要点"],
    ["• ", "- 要点"],
    ["・ ", "- 要点"],
    ["－ ", "- 要点"],
    ["＊ ", "* 要点"],
    ["＋ ", "+ 要点"],
    ["*\u3000", "* 要点"],
  ])("converts %j into bulletList", (trigger, expectedMarkdown) => {
    const editor = createEditor();
    typeText(editor, `${trigger}要点`);
    expect(editor.state.doc.firstChild?.type.name).toBe("bulletList");
    expect(serializeEditorDoc(editor.state.doc).value).toBe(expectedMarkdown);
    expectRoundTrip(editor);
  });

  it.each([
    ["－ 【 】 ", false, "- [ ] 待办"],
    ["－ 【x】 ", true, "- [x] 待办"],
    ["· 【 】 ", false, "- [ ] 待办"],
    ["· 【X】 ", true, "- [x] 待办"],
  ])("converts %j into taskList", (trigger, checked, expectedMarkdown) => {
    const editor = createEditor();
    typeText(editor, `${trigger}待办`);
    expect(editor.state.doc.firstChild?.type.name).toBe("taskList");
    expect(editor.state.doc.firstChild?.firstChild?.attrs.checked).toBe(checked);
    expect(serializeEditorDoc(editor.state.doc).value).toBe(expectedMarkdown);
    expectRoundTrip(editor);
  });

  it.each([
    ["－－－", "---"],
    ["＊＊＊ ", "***"],
    ["＿＿＿ ", "___"],
  ])("converts %j into horizontalRule", (trigger, expectedSource) => {
    const editor = createEditor();
    typeText(editor, trigger);
    expect(editor.state.doc.firstChild?.type.name).toBe("horizontalRule");
    expect(editor.state.doc.firstChild?.attrs.source).toBe(expectedSource);
  });

  it.each([
    ["这是**重点**", "这是**重点**", "bold"],
    ["这是*斜体*", "这是*斜体*", "italic"],
    ["这是~~删除~~", "这是~~删除~~", "strike"],
    ["这是＊＊重点＊＊", "这是**重点**", "bold"],
    ["这是＊斜体＊", "这是*斜体*", "italic"],
    ["这是～～删除～～", "这是~~删除~~", "strike"],
    ["这是｀code｀", "这是`code`", "code"],
  ])("formats %j inline without eating the preceding Chinese char", (typed, expected, markName) => {
    const editor = createEditor();
    typeText(editor, typed);
    expect(serializeEditorDoc(editor.state.doc).value).toBe(expected);
    let hasMark = false;
    editor.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === markName)) {
        hasMark = true;
      }
    });
    expect(hasMark).toBe(true);
    expectRoundTrip(editor);
  });

  it.each([
    ["史蒂夫·乔布斯", "paragraph"],
    ["——鲁迅", "paragraph"],
    ["【需求】 说明", "paragraph"],
    ["1、没有空格", "paragraph"],
    ["价格～100～200", "paragraph"],
  ])("leaves ordinary Chinese prose %j untouched", (prose, expectedNode) => {
    const editor = createEditor();
    typeText(editor, prose);
    expect(editor.state.doc.firstChild?.type.name).toBe(expectedNode);
    expect(serializeEditorDoc(editor.state.doc).value).toBe(prose);
  });

  it("does not nest a CJK blockquote inside an existing blockquote", () => {
    const editor = createEditor("> 第一行");
    typeText(editor, " 》 ");
    expect(editor.state.doc.firstChild?.type.name).toBe("blockquote");
    expect(editor.state.doc.firstChild?.firstChild?.type.name).toBe("paragraph");
  });
});

describe("CJK code fences on Enter", () => {
  it.each([
    ["···", "```", ""],
    ["···ts", "```", "ts"],
    ["｀｀｀py", "```", "py"],
    ["～～～sh", "~~~", "sh"],
  ])("opens a codeBlock from %j on Enter", (line, fence, language) => {
    const editor = createEditor();
    typeText(editor, line);
    expect(convertCjkCodeFenceOnEnter(editor.state, (tr) => editor.view.dispatch(tr))).toBe(true);
    const block = editor.state.doc.firstChild!;
    expect(block.type.name).toBe("codeBlock");
    expect(block.attrs.fence).toBe(fence);
    expect(block.attrs.language).toBe(language);
    expectRoundTrip(editor);
  });

  it("exits a codeBlock when typing a CJK closing fence on Enter", () => {
    const editor = createEditor();
    typeText(editor, "···ts");
    expect(convertCjkCodeFenceOnEnter(editor.state, (tr) => editor.view.dispatch(tr))).toBe(true);
    editor.view.dispatch(editor.state.tr.insertText("const x = 1;\n···"));
    expect(exitCjkCodeBlockOnClosingFence(editor.state, (tr) => editor.view.dispatch(tr))).toBe(
      true,
    );
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(0).type.name).toBe("codeBlock");
    expect(editor.state.doc.child(1).type.name).toBe("paragraph");
    expect(serializeEditorDoc(editor.state.doc).value).toBe("```ts\nconst x = 1;\n```\n");
  });
});
