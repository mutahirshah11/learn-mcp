import { describe, expect, it } from "vitest";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import {
  ORDERS_TABLE_HTML,
  ORDER_FORM_HTML,
  SALES_CHART_HTML,
} from "../src/generated-widgets.js";

describe("Step 09: Portable React MCP Apps Widgets", () => {
  it("bundles all 3 widgets as self-contained HTML without client-specific APIs or external CDN scripts", () => {
    expect(RESOURCE_MIME_TYPE).toBe("text/html;profile=mcp-app");

    for (const [name, html] of [
      ["OrdersTable", ORDERS_TABLE_HTML],
      ["SalesChart", SALES_CHART_HTML],
      ["OrderForm", ORDER_FORM_HTML],
    ] as const) {
      expect(html, `${name} must be an HTML document`).toContain("<!doctype html>");
      expect(html, `${name} must mount #root`).toContain('<div id="root"></div>');
      expect(html, `${name} must NOT use ChatGPT-only window.openai`).not.toContain(
        "window.openai",
      );
      expect(html, `${name} must NOT fetch external CDN scripts`).not.toMatch(
        /<script[^>]+src=["']https?:\/\//i,
      );
    }
  });
});
