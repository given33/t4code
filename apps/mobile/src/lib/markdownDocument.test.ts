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
