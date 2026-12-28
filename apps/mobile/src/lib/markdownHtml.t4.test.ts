import { describe, expect, it } from "vite-plus/test";
import { parseMarkdown } from "react-native-enriched-markdown/src/web/parseMarkdown";

import { markdownForNativeParsing } from "./markdownDocument";

describe("markdownForNativeParsing (T4)", () => {
  it("splits trailing and own-line images inside lists and blockquotes into indented paragraphs", async () => {
    const ordered = [
      "1. 点击搜索圆球： ![a](./a.png)",
      "2. 输入 Net：![b](./b.png) ![c](./c.png)",
      "3. Built ![ci](./ci.svg) ok",
    ].join("\n");
    const parsedOrdered = markdownForNativeParsing(ordered);
    expect(parsedOrdered).toBe(
      [
        "1. 点击搜索圆球：",
        "",
        "   ![a](./a.png)",
        "2. 输入 Net：",
        "",
        "   ![b](./b.png)",
        "",
        "   ![c](./c.png)",
        "3. Built ![ci](./ci.svg) ok",
      ].join("\n"),
    );
    const orderedAst = await parseMarkdown(parsedOrdered);
    expect(orderedAst.children).toMatchObject([
      {
        type: "OrderedList",
        children: [
          {
            type: "ListItem",
            children: [
              { type: "Paragraph", children: [{ type: "Text" }] },
              { type: "Paragraph", children: [{ type: "Image", attributes: { url: "./a.png" } }] },
            ],
          },
          {
            type: "ListItem",
            children: [
              { type: "Paragraph", children: [{ type: "Text" }] },
              { type: "Paragraph", children: [{ type: "Image", attributes: { url: "./b.png" } }] },
              { type: "Paragraph", children: [{ type: "Image", attributes: { url: "./c.png" } }] },
            ],
          },
          {
            type: "ListItem",
            children: [
              {
                type: "Paragraph",
                children: [{ type: "Text" }, { type: "Image" }, { type: "Text" }],
              },
            ],
          },
        ],
      },
    ]);

    expect(markdownForNativeParsing("- [x] Done: ![shot](./shot.png)")).toBe(
      "- [x] Done:\n\n  ![shot](./shot.png)",
    );
    expect(markdownForNativeParsing("> Caption:\n> ![shot](./shot.png)\n> Next")).toBe(
      "> Caption:\n>\n> ![shot](./shot.png)\n>\n> Next",
    );
  });
});
