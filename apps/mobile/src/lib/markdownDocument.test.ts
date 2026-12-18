import { expect, it } from "vite-plus/test";
import { ENRICHED_INLINE_FILE_LINK_REGEX } from "./enrichedLinkPresentation";
import { markdownForNativeRendering } from "./markdownDocument";

const render = (markdown: string) =>
  markdownForNativeRendering(markdown, ENRICHED_INLINE_FILE_LINK_REGEX);

it.each([
  ["LF", "\n"],
  ["CRLF", "\r\n"],
])("links an inline file path split by %s", (_name, separator) => {
  const markdown = "`/home/alice/my" + separator + "report.pdf`";
  expect(render(markdown)).toBe("[/home/alice/my report.pdf](</home/alice/my report.pdf>)");
});

it("links an inline file path after an unmatched backtick", () => {
  expect(render("a ` b\n\n`/home/alice/my\nreport.pdf`")).toBe(
    "a ` b\n\n[/home/alice/my report.pdf](</home/alice/my report.pdf>)",
  );
});

it("links an inline file path split across blockquote lines", () => {
  expect(render("> `/home/alice/my\n> report.pdf`")).toBe(
    "> [/home/alice/my report.pdf](</home/alice/my report.pdf>)",
  );
});

describe("ruby annotations", () => {
  it("keep readings apart from their base text when the markup has no rp", () => {
    expect(render("お<ruby>茶<rt>ちゃ</rt></ruby>を<ruby>飲<rt>の</rt></ruby>みます")).toBe(
      "お茶 (ちゃ) を飲 (の) みます",
    );
  });
});

describe("ruby annotations inside emphasis", () => {
  it.each([
    ["**<ruby>茶<rt>ちゃ</rt></ruby>**を", "**茶 (ちゃ)​**を"],
    ["~~<ruby>茶<rt>ちゃ</rt></ruby>~~", "~~茶 (ちゃ)​~~"],
  ])("keep the closing delimiter able to close: %s", (markdown, expected) => {
    expect(render(markdown)).toBe(expected);
  });
});
