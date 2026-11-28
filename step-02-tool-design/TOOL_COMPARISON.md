# Bad vs. Good MCP Tool Design Comparison

Comparing the deliberately bad tool in [`src/bad-tool-example.ts`](src/bad-tool-example.ts) against the production notes toolset in [`src/index.ts`](src/index.ts).

| Aspect | Bad Design (`manage_data`) | Good Design (`list_notes`, `get_note`, `create_note`, `delete_note`) | Why the Good Version Gets Called Correctly |
| --- | --- | --- | --- |
| **Tool Name** | `manage_data` | `list_notes`, `get_note`, `create_note`, `delete_note` | Specific verb + noun names let the model immediately map user intent ("log a note about Karachi Foods") to `create_note`. |
| **Description** | None | Explicit when-to-use and workflow hints (e.g. "If you do not know the ID, call `list_notes` first") | Descriptions *are* prompts — the model never sees your implementation, only the description and schema. |
| **Granularity** | One overloaded tool for read, write, and delete | One focused tool per action | Keeps each schema tiny, avoids invalid parameter combinations, and enables accurate safety annotations. |
| **Input Schema** | `action: z.string()`, `payload: z.record(...)` | Tight fields, length limits, regex ID validation, and `category` enum (`call`, `followup`, `pricing`, `issue`, `general`) | Constrained enums and required fields prevent hallucinated field names and malformed calls before handler code runs. |
| **Annotations** | None (cannot mark read-only or destructive on a mixed tool) | `readOnlyHint: true` on read tools, `destructiveHint: true` on `delete_note` | Claude and ChatGPT use `readOnlyHint` to allow smooth reads and `destructiveHint` to prompt the user for confirmation before deleting data. |
| **Output Shape** | Plain `"ok"` text | Short human-readable `content` + typed `structuredContent` | The model gets both a clean summary and exact machine-readable fields (`id`, `accountName`, `createdAt`) for follow-up calls. |
| **Error Handling** | `throw new Error("ERR_BAD_REQUEST")` | `{ isError: true, content: [{ type: "text", text: "Note \"...\" was not found. Call list_notes..." }] }` | Recoverable errors tell the model *why* it failed and the exact next tool to call to recover automatically. |
