import { createHash } from "node:crypto";
import { listFiles, readText } from "./files.js";
import type { Provider } from "./llm.js";
import { parseFile } from "./parser.js";
import { redact } from "./redact.js";
import type { Store } from "./store.js";

export interface IndexResult {
  files: number;
  changed: number;
  removed: number;
  chunks: number;
  embedded: number;
}

/** Update the index. Only new and changed files are parsed again. */
export async function indexRepo(root: string, store: Store, provider?: Provider): Promise<IndexResult> {
  const known = store.hashes();
  const paths = listFiles(root);
  const current = new Set(paths);
  let changed = 0;
  let removed = 0;
  for (const path of known.keys()) {
    if (!current.has(path)) {
      store.transaction(() => store.removeFile(path));
      removed++;
    }
  }
  for (const path of paths) {
    const source = readText(root, path);
    const hash = createHash("sha256").update(source).digest("hex");
    if (known.get(path) === hash) continue;
    store.saveFile(path, hash, await parseFile(path, redact(source.replaceAll("\r\n", "\n"))));
    changed++;
  }

  let embedded = 0;
  const model = provider?.embeddingModel;
  if (provider && model) {
    const missing = store.missingVectors(model);
    for (let i = 0; i < missing.length; i += 50) {
      const batch = missing.slice(i, i + 50);
      const vectors = await provider.embed(batch.map((c) => `${c.path} ${c.name}\n${c.text}`.slice(0, 6000)));
      if (vectors.length !== batch.length) throw new Error("The embedding model returned the wrong number of vectors");
      store.saveVectors(model, batch.map((c, n) => ({ id: c.id, vector: vectors[n]! })));
      embedded += batch.length;
    }
  }
  return { files: paths.length, changed, removed, chunks: store.stats().chunks, embedded };
}
