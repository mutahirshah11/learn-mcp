import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: {
    tools?: Array<{ name: string }>;
    resources?: Array<{ uri: string; name: string; mimeType?: string }>;
    resourceTemplates?: Array<{ uriTemplate: string; name: string }>;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    prompts?: Array<{ name: string; description?: string }>;
    messages?: Array<{
      role: string;
      content: { type: string; text?: string };
    }>;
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

describe("learn-mcp-step-03 resources, prompts, and tools", () => {
  it("exposes note://{id} resource template and lists/reads created notes as resources", async () => {
    const templatesRes = await callMcp("resources/templates/list");
    const templates = templatesRes.result?.resourceTemplates ?? [];
    expect(templates.some((t) => t.uriTemplate === "note://{id}")).toBe(true);

    const created = await callMcp("tools/call", {
      name: "create_note",
      arguments: {
        accountName: "Lahore Traders",
        title: "Q4 restock call",
        body: "Spoke with Bilal; needs 200 cases of cooking oil by Monday.",
        category: "call",
      },
    });
    expect(created.result?.isError).toBeFalsy();
    const note = created.result?.structuredContent?.note as {
      id: string;
      uri: string;
    };
    expect(note.uri).toBe(`note://${note.id}`);

    const listRes = await callMcp("resources/list");
    const resources = listRes.result?.resources ?? [];
    expect(resources.some((r) => r.uri === `note://${note.id}`)).toBe(true);

    const readRes = await callMcp("resources/read", {
      uri: `note://${note.id}`,
    });
    expect(readRes.error).toBeUndefined();
    const content = readRes.result?.contents?.[0];
    expect(content?.uri).toBe(`note://${note.id}`);
    expect(content?.mimeType).toBe("text/markdown");
    expect(content?.text).toContain("Lahore Traders");
    expect(content?.text).toContain("200 cases of cooking oil");

    const deleted = await callMcp("tools/call", {
      name: "delete_note",
      arguments: { id: note.id },
    });
    expect(deleted.result?.isError).toBeFalsy();

    const listAfterDelete = await callMcp("resources/list");
    expect(
      (listAfterDelete.result?.resources ?? []).some(
        (r) => r.uri === `note://${note.id}`,
      ),
    ).toBe(false);
  });

  it("returns an error when reading a missing note resource", async () => {
    const missing = await callMcp("resources/read", {
      uri: "note://note_missing_999",
    });
    expect(missing.error).toBeDefined();
  });

  it("lists and renders the summarize_notes prompt with and without a tag", async () => {
    const listRes = await callMcp("prompts/list");
    const prompts = listRes.result?.prompts ?? [];
    expect(prompts.some((p) => p.name === "summarize_notes")).toBe(true);

    const allNotesPrompt = await callMcp("prompts/get", {
      name: "summarize_notes",
      arguments: {},
    });
    expect(allNotesPrompt.error).toBeUndefined();
    const allText = allNotesPrompt.result?.messages?.[0]?.content?.text ?? "";
    expect(allText).toContain("list_notes");
    expect(allText).toContain("note://{id}");

    const pricingPrompt = await callMcp("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "pricing" },
    });
    expect(pricingPrompt.error).toBeUndefined();
    const pricingText =
      pricingPrompt.result?.messages?.[0]?.content?.text ?? "";
    expect(pricingText).toContain("pricing");
  });
});
