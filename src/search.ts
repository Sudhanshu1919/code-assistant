import type { Provider } from "./llm.js";
import { splitWords, type Store, type StoredChunk } from "./store.js";

export interface Hit extends StoredChunk {
  score: number;
  via: "search" | "graph";
}

const STOP = new Set("a an and any are as at be by can code do does file for from get has have how i in into is it its library made make of on or our that the their them then there these this to uses using was we what when where which who why will with work you your".split(" "));
const RRF = 60;
const CANDIDATES = 40;
const MAX_TARGETS = 4;
const SUPPORTING = /\.(md|json|ya?ml|toml)$|(^|\/)(tests?|__tests__|docs?|examples?)\/|[._]test\.|(^|\/)test_/i;

/** Build a full-text query. Every word is quoted, so user text cannot be read as query syntax. */
export function ftsQuery(question: string): string | null {
  const words = `${question} ${splitWords(question)}`.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  const useful = [...new Set(words)].filter((w) => w.length > 1 && !STOP.has(w));
  return useful.length ? useful.map((w) => `"${w}"`).join(" OR ") : null;
}

/** Add code that the best hits call or are called by, up to two steps away. */
function expand(store: Store, hits: Hit[]): Hit[] {
  const seen = new Map(hits.map((h) => [h.id, h]));
  let frontier = hits.slice(0, 4);
  for (let depth = 0; depth < 2; depth++) {
    const next: Hit[] = [];
    for (const hit of frontier) {
      const related = [store.callees(hit.id), store.callers(hit.id)].flatMap((list) => {
        // A name defined in many places says little about which one is meant, so prefer the same file.
        const sameFile = list.filter((c) => c.path === hit.path);
        return (list.length > MAX_TARGETS && sameFile.length ? sameFile : list).slice(0, MAX_TARGETS);
      });
      for (const chunk of related) {
        if (seen.has(chunk.id)) continue;
        const found: Hit = { ...chunk, score: hit.score * 0.4, via: "graph" };
        seen.set(chunk.id, found);
        next.push(found);
      }
    }
    frontier = next;
  }
  return [...seen.values()];
}

/** Merge keyword and vector results by rank, then follow the call graph. */
export async function search(store: Store, question: string, options: { provider?: Provider; limit?: number } = {}): Promise<Hit[]> {
  const { provider, limit = 10 } = options;
  const scores = new Map<number, number>();
  const add = (ids: number[]) => ids.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF + rank + 1)));

  const query = ftsQuery(question);
  if (query) add(store.keyword(query, CANDIDATES).map((c) => c.id));
  if (provider?.embeddingModel && store.stats().vectors) {
    const [vector] = await provider.embed([question]);
    if (vector) add(store.nearest(provider.embeddingModel, vector, CANDIDATES));
  }
  const hits = [...scores].sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([id, score]): Hit => ({ ...store.get(id)!, score, via: "search" }));
  // Changelogs, configuration and tests repeat the words of the code they describe. Rank them a little lower.
  for (const hit of hits) if (SUPPORTING.test(hit.path)) hit.score *= 0.7;
  hits.sort((a, b) => b.score - a.score || a.id - b.id);
  return expand(store, hits).sort((a, b) => b.score - a.score || a.id - b.id).slice(0, limit);
}

/** Code for a prompt, with real line numbers so that the model can cite them. */
export function formatHits(hits: Hit[]): string {
  return hits.map((h) => {
    const lines = h.text.split("\n").map((line, i) => `${h.start + i}| ${line}`).join("\n");
    return `<code path="${h.path}" lines="${h.start}-${h.end}">\n${lines}\n</code>`;
  }).join("\n\n");
}
