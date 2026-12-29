import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { z } from "zod";
import type { App } from "./app.js";
import { DesignSchema } from "./design.js";
import { ProviderError } from "./llm.js";

const Text = z.string().trim().min(1).max(4000);
const Url = z.string().trim().optional().transform((v) => v || undefined);
const PAGES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  if (!request.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "Send JSON");
  let text = "";
  for await (const part of request.setEncoding("utf8")) {
    text += part;
    if (text.length > 200_000) throw new HttpError(413, "The request is too large");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "The request is not valid JSON");
  }
}

/** There is no login, so refuse other hosts and other websites open in the same browser. */
function checkOrigin(request: IncomingMessage): void {
  const host = request.headers.host ?? "";
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw new HttpError(403, "Open this page on localhost");
  if (request.headers.origin && request.headers.origin !== `http://${host}`) throw new HttpError(403, "Requests from other sites are not allowed");
}

async function route(app: App, request: IncomingMessage): Promise<unknown> {
  const path = `${request.method} ${request.url?.split("?")[0]}`;
  switch (path) {
    case "GET /api/status":
      return { root: app.root, stats: app.store.stats(), config: app.config, hasGeminiKey: Boolean(process.env.GEMINI_API_KEY) };
    case "POST /api/config":
      return app.setConfig(await readBody(request));
    case "POST /api/index":
      await readBody(request);
      return app.indexAll();
    case "POST /api/ask":
      return app.ask(z.object({ question: Text }).parse(await readBody(request)).question);
    case "POST /api/design": {
      const body = z.object({ request: Text, url: Url }).parse(await readBody(request));
      return app.design(body.request, body.url);
    }
    case "POST /api/suggest": {
      const body = z.object({ request: Text, url: Url, design: DesignSchema }).parse(await readBody(request));
      return app.suggest(body.request, body.design, body.url);
    }
    default:
      throw new HttpError(404, "Not found");
  }
}

function send(response: ServerResponse, status: number, type: string, body: string | Buffer): void {
  response.writeHead(status, {
    "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'",
  }).end(body);
}

export function createWebServer(app: App): Server {
  return createServer(async (request, response) => {
    try {
      checkOrigin(request);
      const page = request.method === "GET" ? PAGES[request.url ?? ""] : undefined;
      if (page) return send(response, 200, page[1], await readFile(new URL(`../public/${page[0]}`, import.meta.url)));
      send(response, 200, "application/json", JSON.stringify(await route(app, request)));
    } catch (error) {
      const status = error instanceof HttpError ? error.status : error instanceof z.ZodError ? 400 : error instanceof ProviderError ? 502 : 500;
      const message = error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : "Unknown error";
      send(response, status, "application/json", JSON.stringify({ error: message }));
    }
  });
}
