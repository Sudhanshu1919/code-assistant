import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { App } from "./app.js";
import { DesignSchema } from "./design.js";
import { formatHits } from "./search.js";

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });

export function createMcpServer(app: App): McpServer {
  const server = new McpServer({ name: "code-assistant", version: "0.1.0" });
  const question = z.string().min(1).max(4000);
  server.registerTool("search_code", { description: "Find code in this repository. Does not call a language model.", inputSchema: { query: question, limit: z.number().int().min(1).max(30).default(10) } },
    async ({ query, limit }) => text(formatHits(await app.search(query, limit)) || "No matching code."));
  server.registerTool("ask_code", { description: "Answer a question about this repository with checked citations.", inputSchema: { question } },
    async (input) => text(await app.ask(input.question)));
  server.registerTool("propose_design", { description: "Propose a design for a change. Writes no code.", inputSchema: { request: question } },
    async ({ request }) => text(await app.design(request)));
  server.registerTool("suggest_changes", { description: "Turn an approved design into a patch file. Does not edit the repository.", inputSchema: { request: question, design: DesignSchema } },
    async ({ request, design }) => text(await app.suggest(request, design)));
  return server;
}

export async function serveMcp(app: App): Promise<void> {
  await createMcpServer(app).connect(new StdioServerTransport());
}
