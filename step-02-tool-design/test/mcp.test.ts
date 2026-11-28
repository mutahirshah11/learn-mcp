import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface ToolDefinition {
  name: string;
  description?: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: {
    tools?: ToolDefinition[];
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

describe("learn-mcp-step-02 notes MCP server", () => {
  it("lists all four notes tools with accurate safety annotations", async () => {
    const response = await callMcp("tools/list");
    const tools = response.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, reads, filters, and deletes notes in Workers KV", async () => {
    const created = await callMcp("tools/call", {
      name: "create_note",
      arguments: {
        accountName: "Karachi Foods",
        title: "Price list requested",
        body: "Called Ali at Karachi Foods; wants updated Q4 wholesale price list on Friday.",
        category: "pricing",
      },
    });
    expect(created.result?.isError).toBeFalsy();
    const note = created.result?.structuredContent?.note as {
      id: string;
      accountName: string;
      category: string;
    };
    expect(note.id).toMatch(/^note_/);
    expect(note.accountName).toBe("Karachi Foods");
    expect(note.category).toBe("pricing");

    const fetched = await callMcp("tools/call", {
      name: "get_note",
      arguments: { id: note.id },
    });
    expect(fetched.result?.isError).toBeFalsy();
    expect(fetched.result?.content?.[0]?.text).toContain("Karachi Foods");

    const listed = await callMcp("tools/call", {
      name: "list_notes",
      arguments: { category: "pricing", accountName: "karachi" },
    });
    expect(listed.result?.isError).toBeFalsy();
    expect(listed.result?.structuredContent?.count).toBe(1);

    const deleted = await callMcp("tools/call", {
      name: "delete_note",
      arguments: { id: note.id },
    });
    expect(deleted.result?.isError).toBeFalsy();
    expect(deleted.result?.structuredContent?.deleted).toBe(true);

    const afterDelete = await callMcp("tools/call", {
      name: "get_note",
      arguments: { id: note.id },
    });
    expect(afterDelete.result?.isError).toBe(true);
    expect(afterDelete.result?.content?.[0]?.text).toContain("Call list_notes");
  });

  it("returns recoverable errors when getting or deleting a missing note", async () => {
    const missingGet = await callMcp("tools/call", {
      name: "get_note",
      arguments: { id: "note_does_not_exist" },
    });
    expect(missingGet.result?.isError).toBe(true);
    expect(missingGet.result?.content?.[0]?.text).toContain("list_notes");

    const missingDelete = await callMcp("tools/call", {
      name: "delete_note",
      arguments: { id: "note_does_not_exist" },
    });
    expect(missingDelete.result?.isError).toBe(true);
    expect(missingDelete.result?.content?.[0]?.text).toContain("list_notes");
  });

  it("handles concurrent create_note calls cleanly without cross-request leakage", async () => {
    const accounts = Array.from({ length: 10 }, (_, i) => `Distributor-${i + 1}`);
    const responses = await Promise.all(
      accounts.map((accountName, i) =>
        callMcp(
          "tools/call",
          {
            name: "create_note",
            arguments: {
              accountName,
              title: `Check-in ${i + 1}`,
              body: `Spoke with buyer at ${accountName}.`,
              category: "call",
            },
          },
          i + 1,
        ),
      ),
    );

    responses.forEach((res, i) => {
      expect(res.result?.isError).toBeFalsy();
      const note = res.result?.structuredContent?.note as { accountName: string };
      expect(note.accountName).toBe(accounts[i]);
    });
  });
});
