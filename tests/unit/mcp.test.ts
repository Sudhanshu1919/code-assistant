import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, test } from "vitest";
import { App } from "../../src/app.js";
import { createMcpServer } from "../../src/mcp.js";
import { makeRepo } from "../helpers.js";

test("MCP clients can list the tools and search code", async () => {
  const repo = makeRepo();
  const app = new App(repo.root);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await Promise.all([createMcpServer(app).connect(serverSide), client.connect(clientSide)]);
  expect((await client.listTools()).tools.map((t) => t.name)).toEqual(["search_code", "ask_code", "propose_design", "suggest_changes"]);
  const result = await client.callTool({ name: "search_code", arguments: { query: "add_tax" } });
  expect(JSON.stringify(result.content)).toContain("tax.py");
  await client.close();
  app.close();
  repo.remove();
});
