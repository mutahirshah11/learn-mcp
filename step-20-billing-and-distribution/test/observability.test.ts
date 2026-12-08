import { describe, expect, it, vi } from "vitest";
import prompts from "../evals/prompts.json";
import { logToolCall, withSpan } from "../src/observability.js";

describe("Step 17: Observability Spans, Structured Tool Logs & 30-Prompt Eval Set", () => {
  it("emits a structured mcp_span JSON log on success and redacts secrets on error", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const val = await withSpan(
      "db.forTenant.test",
      { orgId: "org_obs", tool: "list_orders" },
      async () => 42,
    );
    expect(val).toBe(42);
    const okLine = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(okLine.type).toBe("mcp_span");
    expect(okLine.span).toBe("db.forTenant.test");
    expect(okLine.status).toBe("ok");
    expect(okLine.orgId).toBe("org_obs");

    await expect(
      withSpan("db.forTenant.fail", { orgId: "org_obs" }, async () => {
        throw new Error(
          "Connection failed for postgresql://user:secretpw@host/db",
        );
      }),
    ).rejects.toThrow();

    const errLine = JSON.parse(String(errSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(errLine.type).toBe("mcp_span");
    expect(errLine.status).toBe("error");
    expect(errLine.errorMessage).not.toContain("secretpw");
    expect(errLine.errorMessage).toContain("[REDACTED_DATABASE_URL]");

    logSpy.mockRestore();
    errSpy.mockRestore();
  });

  it("emits structured mcp_tool_call JSON logs without secrets", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    logToolCall({
      tool: "list_orders",
      orgId: "org_obs",
      userId: "user_obs",
      durationMs: 12,
      outcome: "ok",
    });
    const entry = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0] ?? "{}"));
    expect(entry.type).toBe("mcp_tool_call");
    expect(entry.tool).toBe("list_orders");
    expect(entry.outcome).toBe("ok");
    logSpy.mockRestore();
  });

  it("ships 30 well-formed realistic prompts in evals/prompts.json", () => {
    expect(prompts.length).toBe(30);
    for (const p of prompts) {
      expect(p.prompt.length).toBeGreaterThan(10);
      expect(p.expectedTool.length).toBeGreaterThan(3);
      expect(typeof p.readOnly).toBe("boolean");
    }
  });
});
