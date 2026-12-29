import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** Settings the user can change. The Gemini key is not here: it is read from GEMINI_API_KEY only. */
export const ConfigSchema = z.object({
  provider: z.enum(["gemini", "ollama"]).default("gemini"),
  geminiModel: z.string().min(1).default("gemini-3.8-flash"),
  geminiEmbeddingModel: z.string().default("gemini-embedding-001"),
  ollamaUrl: z.string().refine(isLoopback, "Ollama must run on this machine (localhost)").default("http://127.0.0.1:11434"),
  ollamaModel: z.string().min(1).default("qwen2.5-coder:7b"),
  ollamaEmbeddingModel: z.string().default("bge-m3"),
  ollamaContext: z.number().int().min(2048).max(262144).default(16384),
  useEmbeddings: z.boolean().default(true),
});
export type Config = z.infer<typeof ConfigSchema>;

export function isLoopback(value: string): boolean {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

/** Index, settings and patches live in .code-assistant inside the repository, ignored by git. */
export function dataDir(root: string): string {
  const dir = join(root, ".code-assistant");
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, ".gitignore"), "*\n");
  }
  return dir;
}

export function loadConfig(root: string): Config {
  const file = join(dataDir(root), "config.json");
  if (!existsSync(file)) return ConfigSchema.parse({});
  const result = ConfigSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!result.success) throw new Error(`Invalid settings in ${file}: ${z.prettifyError(result.error)}`);
  return result.data;
}

export function saveConfig(root: string, changes: unknown): Config {
  const config = ConfigSchema.parse({ ...loadConfig(root), ...z.record(z.string(), z.unknown()).parse(changes) });
  writeFileSync(join(dataDir(root), "config.json"), JSON.stringify(config, null, 2) + "\n");
  return config;
}
