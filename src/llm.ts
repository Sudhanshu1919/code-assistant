import type { Config } from "./config.js";
import { isLoopback } from "./config.js";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
const EMBEDDING_BATCH = 50;

export interface Provider {
  /** Name used to tell stored vectors apart, or null when embeddings are off. */
  embeddingModel: string | null;
  /** True when code never leaves this machine. */
  local: boolean;
  chat(system: string, user: string, options?: { json?: boolean; image?: Buffer }): Promise<string>;
  embed(texts: string[]): Promise<number[][]>;
}

export class ProviderError extends Error {}

async function post(url: string, body: unknown, headers: Record<string, string> = {}): Promise<any> {
  let response: Response;
  try {
    // Redirects are refused so that a local server cannot send code elsewhere.
    response = await fetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(300_000),
      headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  } catch {
    throw new ProviderError(`Could not reach ${new URL(url).host}`);
  }
  if (!response.ok) {
    const text = (await response.text()).slice(0, 300);
    throw new ProviderError(`${new URL(url).host} answered ${response.status}: ${text}`);
  }
  return response.json();
}

function gemini(config: Config, key: string, base: string): Provider {
  const headers = { Authorization: `Bearer ${key}` };
  return {
    embeddingModel: config.useEmbeddings && config.geminiEmbeddingModel ? `gemini/${config.geminiEmbeddingModel}` : null,
    local: false,
    async chat(system, user, { json, image } = {}) {
      const content = image
        ? [{ type: "text", text: user }, { type: "image_url", image_url: { url: `data:image/png;base64,${image.toString("base64")}` } }]
        : user;
      const data = await post(`${base}/chat/completions`, {
        model: config.geminiModel, messages: [{ role: "system", content: system }, { role: "user", content }],
        ...(json ? { response_format: { type: "json_object" } } : {}),
      }, headers);
      return data.choices?.[0]?.message?.content ?? "";
    },
    async embed(texts) {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBEDDING_BATCH) {
        const data = await post(`${base}/embeddings`, { model: config.geminiEmbeddingModel, input: texts.slice(i, i + EMBEDDING_BATCH) }, headers);
        vectors.push(...data.data.map((d: { embedding: number[] }) => d.embedding));
      }
      return vectors;
    },
  };
}

function ollama(config: Config): Provider {
  if (!isLoopback(config.ollamaUrl)) throw new ProviderError("Ollama must run on this machine");
  const base = config.ollamaUrl.replace(/\/+$/, "");
  return {
    embeddingModel: config.useEmbeddings && config.ollamaEmbeddingModel ? `ollama/${config.ollamaEmbeddingModel}` : null,
    local: true,
    async chat(system, user, { json, image } = {}) {
      const data = await post(`${base}/api/chat`, {
        model: config.ollamaModel, stream: false, options: { temperature: 0, num_ctx: config.ollamaContext },
        messages: [{ role: "system", content: system }, { role: "user", content: user, ...(image ? { images: [image.toString("base64")] } : {}) }],
        ...(json ? { format: "json" } : {}),
      });
      return data.message?.content ?? "";
    },
    async embed(texts) {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += EMBEDDING_BATCH) {
        vectors.push(...(await post(`${base}/api/embed`, { model: config.ollamaEmbeddingModel, input: texts.slice(i, i + EMBEDDING_BATCH) })).embeddings);
      }
      return vectors;
    },
  };
}

export function createProvider(config: Config, env: NodeJS.ProcessEnv = process.env): Provider {
  if (config.provider === "ollama") return ollama(config);
  if (!env.GEMINI_API_KEY) throw new ProviderError("GEMINI_API_KEY is not set. Add it to .env, or switch the provider to ollama.");
  return gemini(config, env.GEMINI_API_KEY, env.GEMINI_BASE_URL ?? GEMINI_URL);
}

/** Parse JSON from a model, with or without a Markdown fence. */
export function parseJson(text: string): unknown {
  return JSON.parse(text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
}
