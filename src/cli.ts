#!/usr/bin/env node
import "./quiet.js";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

// Loaded after quiet.js has run.
const [{ App }, { evaluate }, { serveMcp }, { createWebServer }] = await Promise.all([
  import("./app.js"), import("./evaluate.js"), import("./mcp.js"), import("./server.js"),
]);

const HELP = `code-assistant <command> [options]

  index                       Build or update the index
  search "<words>"            Find code, without a language model
  ask "<question>"            Answer with citations
  suggest "<request>"         Propose a design, then write a patch once you approve it
      --url <address>         Include a screenshot of your running app (localhost only)
      --yes                   Skip the approval question
  web [--port 4321]           Open the web interface
  mcp                         Run as an MCP server
  config [name=value ...]     Show or change settings, such as provider=ollama
  eval [--file f] [--answers] Run the evaluation questions

  --repo <folder>             Repository to use. Default: the current folder`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { repo: { type: "string", default: "." }, port: { type: "string", default: "4321" }, url: { type: "string" }, file: { type: "string" },
      yes: { type: "boolean", default: false }, answers: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false } },
  });
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return command || values.help ? 0 : 1;
  }
  const envFile = fileURLToPath(new URL("../.env", import.meta.url));
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const app = new App(values.repo);
  const input = rest.join(" ").trim();
  const need = (what: string) => {
    if (!input) throw new Error(`Add ${what} in quotes`);
  };
  switch (command) {
    case "index": {
      const r = await app.indexAll();
      console.log(`${r.files} files, ${r.changed} updated, ${r.removed} removed, ${r.chunks} chunks, ${r.embedded} embedded`);
      break;
    }
    case "search":
      need("what to look for");
      for (const h of await app.search(input)) console.log(`${h.path}:${h.start}-${h.end}  ${h.name}${h.via === "graph" ? "  (related)" : ""}`);
      break;
    case "ask": {
      need("a question");
      const r = await app.ask(input);
      console.log(r.text);
      if (r.status === "withheld") for (const s of r.sources) console.log(`  ${s.path}:${s.start}-${s.end}  ${s.name}`);
      break;
    }
    case "suggest": {
      need("a request");
      const { design } = await app.design(input, values.url);
      console.log(`Design: ${design.summary}\n`);
      for (const d of design.decisions) console.log(`- ${d.decision}\n  Why: ${d.reason}`);
      console.log("\nFiles:");
      for (const f of design.files) console.log(`- ${f.path}${f.isNew ? " (new)" : ""}: ${f.change}`);
      if (design.risks.length) console.log(`\nRisks:\n${design.risks.map((r) => `- ${r}`).join("\n")}`);
      if (!values.yes) {
        const prompt = createInterface({ input: process.stdin, output: process.stdout });
        const reply = await prompt.question("\nWrite the code for this design? [y/N] ");
        prompt.close();
        if (!/^y(es)?$/i.test(reply.trim())) return 0;
      }
      const s = await app.suggest(input, design, values.url);
      if (s.status === "withheld") {
        console.error(`\nNo patch was written:\n${s.problems.map((p) => `- ${p}`).join("\n")}`);
        return 1;
      }
      console.log(`\n${s.patch}\nSaved to ${s.patchFile}\nCheck it, then apply it with: git apply "${s.patchFile}"`);
      break;
    }
    case "web": {
      const port = Number(values.port);
      const server = createWebServer(app);
      await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
      console.log(`Open http://localhost:${port}`);
      return -1;
    }
    case "mcp":
      await serveMcp(app);
      return -1;
    case "config": {
      const defaults = app.config as Record<string, unknown>;
      const changes = Object.fromEntries(rest.map((pair) => {
        const at = pair.indexOf("=");
        const name = pair.slice(0, at);
        if (at < 1 || !(name in defaults)) throw new Error(`Unknown setting: ${pair}. Use one of: ${Object.keys(defaults).join(", ")}`);
        const value = pair.slice(at + 1);
        return [name, typeof defaults[name] === "boolean" ? value === "true" : typeof defaults[name] === "number" ? Number(value) : value];
      }));
      console.log(JSON.stringify(rest.length ? app.setConfig(changes) : defaults, null, 2));
      break;
    }
    case "eval":
      console.log(JSON.stringify(await evaluate(app, values.file ?? fileURLToPath(new URL("../eval/requests.json", import.meta.url)), values.answers), null, 2));
      break;
    default:
      throw new Error(`Unknown command: ${command}\n\n${HELP}`);
  }
  app.close();
  return 0;
}

main().then((code) => {
  if (code >= 0) process.exitCode = code; // -1: a server keeps running
}).catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
