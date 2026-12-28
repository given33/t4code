import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";

import { MarkdownTable } from "./MarkdownTable";

describe("MarkdownTable CJK reflow and expansion (T4)", () => {
  it("reflows multi-column CJK tables to a wide PNG and opens the expanded dialog", async () => {
    await using screen = await render(
      <div className="chat-markdown" style={{ width: "680px" }}>
        <MarkdownTable>
          <thead>
            <tr>
              <th>维度</th>
              <th>方案 A</th>
              <th>方案 B</th>
              <th>当前实现</th>
              <th>结论</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>派发前防丢</td>
              <td>有 Outbox</td>
              <td>偏重派发后隔离</td>
              <td>
                <strong>极强</strong>：<code>T4Sqlite</code> 原子{" "}
                <code>reserve-before-dispatch</code> + <code>t4_thread_task_wakes</code> 冻结载荷
                Outbox + 冷启动恢复
              </td>
              <td>更稳</td>
            </tr>
            <tr>
              <td>防死循环 &amp; 人类刹车</td>
              <td>无跨会话深度保护</td>
              <td>
                <code>depth</code> + <code>stoppedThroughSequence</code>
              </td>
              <td>
                <strong>极强</strong>：<code>t4_thread_causal_budget</code>（跨跳追踪{" "}
                <code>MAX_CHAIN_DEPTH = 5</code> + 活跃依赖环检测）
              </td>
              <td>更干净</td>
            </tr>
          </tbody>
        </MarkdownTable>
      </div>,
      { router: false },
    );

    const firstHeader = screen.container.querySelector("thead th")!.getBoundingClientRect();
    expect(firstHeader.width).toBeGreaterThanOrEqual(110);

    const items: ClipboardItem[] = [];
    const write = vi.spyOn(navigator.clipboard, "write").mockImplementation(async (data) => {
      items.push(...data);
      await Promise.all(data.flatMap((item) => item.types.map((type) => item.getType(type))));
    });

    try {
      await userEvent.click(screen.getByRole("button", { name: "Copy table" }));
      await userEvent.click(page.getByRole("menuitem", { name: "Copy as PNG" }));
      await expect.element(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

      const png = await items[0]!.getType("image/png");
      const bitmap = await createImageBitmap(png);
      expect(bitmap.width / devicePixelRatio).toBeGreaterThan(800);

      await userEvent.click(screen.getByRole("button", { name: "Expand table" }));
      await expect.element(page.getByRole("dialog")).toBeInTheDocument();
      await expect.element(page.getByRole("heading", { name: "Table" })).toBeInTheDocument();
    } finally {
      write.mockRestore();
    }
  });
});
