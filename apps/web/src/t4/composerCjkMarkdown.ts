import { Extension, InputRule, markInputRule, wrappingInputRule } from "@tiptap/core";
import type { MarkType } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";

import { MARKDOWN_SOURCE_MARK } from "@t3tools/client-runtime/composer-editor/rich-text";
import { convertBulletItemToTask, serializeSelection } from "~/composer-rich-text-doc";

// CJK letters and CJK/full-width punctuation that stand in for space before inline Markdown marks.
const CJK_NEIGHBOR_SOURCE = String.raw`[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Bopomofo}\u3000-\u303F\uFF00-\uFFEF]`;

function touchesMarkdownSource(state: EditorState, from: number, to: number): boolean {
  const type = state.schema.marks[MARKDOWN_SOURCE_MARK];
  if (!type) return false;
  if (from < to) return state.doc.rangeHasMark(from, to, type);
  const $pos = state.doc.resolve(from);
  return [$pos.nodeBefore, $pos.nodeAfter].some((node) => node && type.isInSet(node.marks));
}

function cjkMarkInputRule(find: RegExp, type: MarkType): InputRule {
  const rule = markInputRule({ find, type });
  return new InputRule({
    find,
    handler: (props) => {
      const { state, range, match } = props;
      if (touchesMarkdownSource(state, range.from, range.to)) return null;
      const code = state.schema.marks.code;
      const content = match[match.length - 1] ?? "";
      const textStart = range.from + match[0].indexOf(content);
      const textEnd = textStart + content.length;
      if (
        code &&
        type !== code &&
        (state.doc.rangeHasMark(range.from + match[0].search(/\S/), textStart, code) ||
          state.doc.rangeHasMark(textEnd, state.selection.from, code))
      ) {
        return null;
      }
      return rule.handler(props);
    },
  });
}

function isTopLevelParagraph(state: EditorState, pos: number): boolean {
  const $from = state.doc.resolve(pos);
  return $from.parent.type.name === "paragraph" && $from.depth === 1;
}

const cjkBlockquoteInputRule = new InputRule({
  find: /^(?:[》＞〉][ \t\u3000]|>\u3000)$/,
  handler: ({ state, range, chain }) => {
    if (!isTopLevelParagraph(state, range.from)) return null;
    chain().deleteRange(range).wrapIn("blockquote", { prefix: "> " }).run();
    return undefined;
  },
});

const cjkHeadingInputRule = new InputRule({
  find: /^(?<hashes>[#＃]{1,6})(?<space>[ \t\u3000])$/,
  handler: ({ state, range, match, chain }) => {
    const hashes = match.groups?.hashes ?? "";
    const space = match.groups?.space ?? " ";
    if (!hashes.includes("＃") && space !== "\u3000") return null;
    if (!isTopLevelParagraph(state, range.from)) return null;
    chain().deleteRange(range).setNode("heading", { level: hashes.length, space: " " }).run();
    return undefined;
  },
});

const cjkOrderedListInputRule = new InputRule({
  find: /^(?<num>\d{1,9})(?<delim>[.)、。．）])(?<space>[ \t\u3000])$/,
  handler: ({ state, range, match, chain }) => {
    const num = match.groups?.num ?? "1";
    const delim = match.groups?.delim ?? ".";
    const space = match.groups?.space ?? " ";
    const isAsciiDelim = delim === "." || delim === ")";
    if (isAsciiDelim && space !== "\u3000") return null;
    if (!isTopLevelParagraph(state, range.from)) return null;
    const marker = delim === ")" || delim === "）" ? `${num})` : `${num}.`;
    chain()
      .deleteRange(range)
      .wrapInList("orderedList", { start: Number.parseInt(num, 10) || 1 })
      .updateAttributes("listItem", { marker, space: " " })
      .run();
    return undefined;
  },
});

const cjkBulletListInputRule = new InputRule({
  find: /^(?<sym>[*+·•・－＊＋])(?<space>[ \t\u3000])$/,
  handler: ({ state, range, match, chain }) => {
    const sym = match.groups?.sym ?? "·";
    const space = match.groups?.space ?? " ";
    const isAsciiBullet = sym === "*" || sym === "+";
    if (isAsciiBullet && space !== "\u3000") return null;
    if (!isTopLevelParagraph(state, range.from)) return null;
    const marker = sym === "*" || sym === "＊" ? "*" : sym === "+" || sym === "＋" ? "+" : "-";
    chain()
      .deleteRange(range)
      .wrapInList("bulletList")
      .updateAttributes("listItem", { marker, space: " " })
      .run();
    return undefined;
  },
});

const cjkBulletToTaskInputRule = new InputRule({
  find: /^【([ xX\u3000])】[ \t\u3000]$/,
  handler: ({ state, range, match, chain }) => {
    const $from = state.doc.resolve(range.from);
    const item = $from.node(-1);
    if ($from.parent.type.name !== "paragraph" || item?.type.name !== "listItem") return null;
    if (!["-", "*", "+"].includes((item.attrs as { marker?: string }).marker ?? "")) return null;
    const checked = (match[1] ?? " ").toLowerCase() === "x";
    chain()
      .command(({ tr }) => {
        convertBulletItemToTask(tr, range.from, range.to, checked);
        return true;
      })
      .run();
    return undefined;
  },
});

const cjkHorizontalRuleInputRule = new InputRule({
  find: /^(－－－|(?:＊＊＊|＿＿＿)[ \t\u3000])$/,
  handler: ({ state, range, match, chain }) => {
    if (!isTopLevelParagraph(state, range.from)) return null;
    const raw = match[0] ?? "－－－";
    const source = raw.startsWith("＊") ? "***" : raw.startsWith("＿") ? "___" : "---";
    chain()
      .deleteRange(range)
      .setHorizontalRule()
      .command(({ tr }) => {
        const $pos = tr.selection.$from;
        const index = $pos.index(0) - 1;
        if (index < 0) return true;
        const rulePos = $pos.posAtIndex(index, 0);
        const rule = tr.doc.nodeAt(rulePos);
        if (rule?.type.name === "horizontalRule") {
          tr.setNodeMarkup(rulePos, undefined, { ...rule.attrs, source });
        }
        return true;
      })
      .run();
    return undefined;
  },
});

// Inline CJK-friendly mark patterns use lookbehind so markInputRule only strips the delimiters,
// leaving the preceding Chinese character intact.
const CJK_ASCII_BOLD_REGEX = new RegExp(
  String.raw`(?<=${CJK_NEIGHBOR_SOURCE})\*\*([^\s*](?:[^*\n]*[^\s*])?)\*\*$`,
  "u",
);
const CJK_ASCII_ITALIC_REGEX = new RegExp(
  String.raw`(?<=${CJK_NEIGHBOR_SOURCE})\*([^\s*](?:[^*\n]*[^\s*])?)\*$`,
  "u",
);
const CJK_ASCII_STRIKE_REGEX = new RegExp(
  String.raw`(?<=${CJK_NEIGHBOR_SOURCE})~~([^\s~](?:[^~\n]*[^\s~])?)~~$`,
  "u",
);
const FULLWIDTH_BOLD_REGEX = new RegExp(
  String.raw`(?:^|(?<=\s|${CJK_NEIGHBOR_SOURCE}))＊＊([^\s＊](?:[^＊\n]*[^\s＊])?)＊＊$`,
  "u",
);
const FULLWIDTH_ITALIC_REGEX = new RegExp(
  String.raw`(?:^|(?<=\s|${CJK_NEIGHBOR_SOURCE}))(?<!＊)＊([^\s＊](?:[^＊\n]*[^\s＊])?)＊$`,
  "u",
);
const FULLWIDTH_STRIKE_REGEX = new RegExp(
  String.raw`(?:^|(?<=\s|${CJK_NEIGHBOR_SOURCE}))～～([^\s～](?:[^～\n]*[^\s～])?)～～$`,
  "u",
);
const FULLWIDTH_CODE_REGEX = /(?<!｀)｀([^｀\n]+)｀(?!｀)$/u;

/**
 * Adds Chinese/full-width IME equivalents for all Markdown block and inline shortcuts supported
 * by the Tiptap composer (`》 `, `1、 `, `1。 `, `· `, `＃ `, `- 【 】 `, `－－－`, `这是**重点**`,
 * `～～删除～～`, `｀code｀`, etc.) and normalizes them into standard Markdown attributes.
 */
export const ComposerCjkMarkdownExtension = Extension.create({
  name: "t4-cjk-markdown",
  // Run ahead of default node/mark rules so full-width spaces (U+3000) normalize to ASCII space.
  priority: 200,
  addInputRules() {
    const rules: InputRule[] = [];
    const { nodes, marks } = this.editor.schema;

    if (nodes.blockquote) rules.push(cjkBlockquoteInputRule);
    if (nodes.heading) rules.push(cjkHeadingInputRule);
    if (nodes.orderedList) rules.push(cjkOrderedListInputRule);
    if (nodes.bulletList) rules.push(cjkBulletListInputRule);
    if (nodes.horizontalRule) rules.push(cjkHorizontalRuleInputRule);

    if (nodes.taskItem) {
      const topLevelTaskRule = wrappingInputRule({
        find: /^[-－][ \t\u3000](?:【([ xX\u3000])】|\[([ xX\u3000])\])[ \t\u3000]$/,
        type: nodes.taskItem,
        getAttributes: (match) => ({
          checked: (match[1] ?? match[2] ?? " ").toLowerCase() === "x",
        }),
      });
      rules.push(
        new InputRule({
          find: topLevelTaskRule.find,
          handler: (props) => {
            const raw = props.match[0] ?? "";
            // Defer pure ASCII `- [ ] ` / `- [x] ` to upstream's taskInputRule.
            if (/^- \[[ xX]\] $/.test(raw)) return null;
            return isTopLevelParagraph(props.state, props.range.from)
              ? topLevelTaskRule.handler(props)
              : null;
          },
        }),
        cjkBulletToTaskInputRule,
      );
    }

    if (marks.bold) {
      rules.push(
        cjkMarkInputRule(CJK_ASCII_BOLD_REGEX, marks.bold),
        cjkMarkInputRule(FULLWIDTH_BOLD_REGEX, marks.bold),
      );
    }
    if (marks.italic) {
      rules.push(
        cjkMarkInputRule(CJK_ASCII_ITALIC_REGEX, marks.italic),
        cjkMarkInputRule(FULLWIDTH_ITALIC_REGEX, marks.italic),
      );
    }
    if (marks.strike) {
      rules.push(
        cjkMarkInputRule(CJK_ASCII_STRIKE_REGEX, marks.strike),
        cjkMarkInputRule(FULLWIDTH_STRIKE_REGEX, marks.strike),
      );
    }
    if (marks.code) {
      rules.push(cjkMarkInputRule(FULLWIDTH_CODE_REGEX, marks.code));
    }

    return rules;
  },
});

const CJK_OPENING_FENCE_REGEX = /^(·{3,}|｀{3,}|～{3,})([^\n]*)$/;
const CJK_CLOSING_FENCE_REGEX = /^(·{3,}|｀{3,}|～{3,})[ \t]*\r?$/;

function parseCjkOpeningFence(line: string): { fence: string; language: string } | null {
  const match = CJK_OPENING_FENCE_REGEX.exec(line);
  if (!match) return null;
  const run = match[1]!;
  const language = match[2]!;
  const isTilde = run.startsWith("～");
  if (!isTilde && /[`·｀]/.test(language)) return null;
  const fence = (isTilde ? "~" : "`").repeat(run.length);
  return { fence, language };
}

/** Converts Chinese IME code fences (`···`, `···ts`, `｀｀｀`, `～～～`) on Enter into a code block. */
export function convertCjkCodeFenceOnEnter(
  state: EditorState,
  dispatch?: (transaction: Transaction) => void,
): boolean {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type.name !== "paragraph" || $from.depth !== 1) return false;
  if ($from.parentOffset !== $from.parent.content.size) return false;
  const opening = parseCjkOpeningFence(serializeSelection(state.doc, $from.start(), $from.end()));
  const codeBlock = state.schema.nodes.codeBlock;
  if (!opening || !codeBlock) return false;

  if (dispatch) {
    const blockStart = $from.before();
    const { fence, language } = opening;
    const transaction = state.tr.replaceWith(
      blockStart,
      blockStart + $from.parent.nodeSize,
      codeBlock.create({ language, fence, close: `\n${fence}` }),
    );
    transaction.setSelection(TextSelection.create(transaction.doc, blockStart + 1));
    dispatch(transaction.scrollIntoView());
  }
  return true;
}

/** Exits a code block on Enter when the closing fence was typed in Chinese IME (`···`, `｀｀｀`, `～～～`). */
export function exitCjkCodeBlockOnClosingFence(
  state: EditorState,
  dispatch?: (transaction: Transaction) => void,
): boolean {
  const { $from, $to, empty } = state.selection;
  if (!empty || $from.parent.type.spec.code !== true || !$from.sameParent($to)) return false;
  const blockFrom = $from.start();
  const blockText = $from.parent.textContent;
  const caret = state.selection.from - blockFrom;
  const lineStart = blockText.lastIndexOf("\n", caret - 1) + 1;
  const newlineAfter = blockText.indexOf("\n", caret);
  const lineEnd = newlineAfter === -1 ? blockText.length : newlineAfter;
  const line = blockText.slice(lineStart, lineEnd);
  if (caret !== lineEnd) return false;

  const match = CJK_CLOSING_FENCE_REGEX.exec(line);
  if (!match) return false;
  const run = match[1]!;
  const expectedFence = String($from.parent.attrs.fence ?? "```");
  const normalizedChar = run.startsWith("～") ? "~" : "`";
  if (normalizedChar !== expectedFence[0] || run.length < expectedFence.length) return false;

  if (dispatch) {
    const { schema } = state;
    const paragraph = (text: string) =>
      schema.nodes.paragraph!.create(null, text ? schema.text(text) : null);
    const code = blockText.slice(0, Math.max(0, lineStart - 1));
    const rest = newlineAfter === -1 ? [] : blockText.slice(newlineAfter + 1).split("\n");
    const normalizedClose = normalizedChar.repeat(run.length);
    const closed = $from.parent.type.create(
      { ...$from.parent.attrs, close: `\n${normalizedClose}` },
      code ? schema.text(code) : null,
    );
    const start = $from.before();
    const transaction = state.tr.replaceWith(start, start + $from.parent.nodeSize, [
      closed,
      paragraph(""),
      ...rest.map(paragraph),
    ]);
    transaction.setSelection(TextSelection.create(transaction.doc, start + closed.nodeSize + 1));
    dispatch(transaction.scrollIntoView());
  }
  return true;
}
