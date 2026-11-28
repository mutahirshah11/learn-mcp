/**
 * DELIBERATELY BAD TOOL EXAMPLE (DO NOT REGISTER ON THE LIVE SERVER).
 *
 * Kept in a separate file for Step 02's before/after comparison (see TOOL_COMPARISON.md).
 * Problems demonstrated here:
 * 1. Vague name (`manage_data`) gives the model no signal about what domain or action it performs.
 * 2. Missing description — the model has to guess when to call it.
 * 3. Loose schema (`z.string()`, `z.record(z.string(), z.unknown())`) accepts arbitrary garbage.
 * 4. Overloaded single tool mixes read, create, and delete, so annotations cannot tell the host
 *    whether a call is safe (readOnlyHint) or destructive (destructiveHint).
 * 5. Opaque thrown error gives the model no recovery path.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadToolExample(server: McpServer): void {
  server.registerTool(
    "manage_data",
    {
      inputSchema: {
        action: z.string(),
        // Intentionally loose for the bad-design comparison.
        payload: z.record(z.string(), z.unknown()).optional(),
      },
    },
    async ({ action, payload }) => {
      if (action === "get" && !payload?.id) {
        throw new Error("ERR_BAD_REQUEST");
      }
      return {
        content: [{ type: "text", text: "ok" }],
      };
    },
  );
}
