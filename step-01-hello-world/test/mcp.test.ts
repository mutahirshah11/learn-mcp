import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: {
    tools?: Array<{ name: string; description?: string }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

async function callMcp(
  method: string,
  params: Record<string, unknown> = {},
  id: number = 1,
): Promise<JsonRpcResponse> {
  const res = await SELF.fetch("http://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });

  expect(res.status).toBe(200);
  const contentType = res.headers.get("content-type") ?? "";

  if (contentType.includes("text/event-stream")) {
    const body = await res.text();
    const dataLine = body
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`No data line in SSE response: ${body}`);
    }
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }

  return (await res.json()) as JsonRpcResponse;
}

describe("learn-mcp-step-01 MCP server", () => {
  it("lists greet and get_time tools", async () => {
    const response = await callMcp("tools/list");
    const toolNames = response.result?.tools?.map((t) => t.name) ?? [];
    expect(toolNames).toContain("greet");
    expect(toolNames).toContain("get_time");
  });

  it("handles 20 concurrent greet calls without leaking state between requests", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Rep-${i + 1}`);

    const responses = await Promise.all(
      names.map((name, i) =>
        callMcp("tools/call", { name: "greet", arguments: { name } }, i + 1),
      ),
    );

    responses.forEach((response, i) => {
      const expectedName = names[i];
      expect(response.error).toBeUndefined();
      expect(response.result?.isError).toBeFalsy();
      const text = response.result?.content?.[0]?.text ?? "";
      expect(text).toContain(expectedName);
      expect(response.result?.structuredContent?.name).toBe(expectedName);
    });
  });

  it("returns current time in UTC and in a requested IANA timezone", async () => {
    const utcRes = await callMcp("tools/call", {
      name: "get_time",
      arguments: {},
    });
    expect(utcRes.result?.isError).toBeFalsy();
    expect(utcRes.result?.structuredContent?.timezone).toBe("UTC");

    const pkRes = await callMcp("tools/call", {
      name: "get_time",
      arguments: { timezone: "Asia/Karachi" },
    });
    expect(pkRes.result?.isError).toBeFalsy();
    expect(pkRes.result?.structuredContent?.timezone).toBe("Asia/Karachi");
  });

  it("returns a recoverable error for an invalid timezone", async () => {
    const badRes = await callMcp("tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Olympus_Mons" },
    });
    expect(badRes.result?.isError).toBe(true);
    expect(badRes.result?.content?.[0]?.text).toContain("Invalid IANA timezone");
  });
});
