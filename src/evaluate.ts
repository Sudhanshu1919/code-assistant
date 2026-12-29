import { readFileSync } from "node:fs";
import { z } from "zod";
import type { App } from "./app.js";

const EvalSchema = z.object({
  questions: z.array(z.object({ question: z.string(), file: z.string().nullable(), symbol: z.string().nullable() })),
});

/** Retrieval is scored without a model. Answers are scored only when asked, because they call the provider. */
export async function evaluate(app: App, file: string, withAnswers: boolean) {
  const { questions } = EvalSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const answerable = questions.filter((q) => q.file);
  const rows: { question: string; expected: string | null; rank: number | null; first: string | null }[] = [];
  for (const q of answerable) {
    const hits = await app.search(q.question, 10);
    const rank = hits.findIndex((h) => h.path === q.file && h.name.split(".").at(-1) === q.symbol) + 1;
    rows.push({ question: q.question, expected: q.symbol, rank: rank || null, first: hits[0]?.name ?? null });
  }
  const within = (k: number) => rows.filter((r) => r.rank && r.rank <= k).length;
  const retrieval = { questions: rows.length, top1: within(1), top5: within(5), top10: within(10), missed: rows.filter((r) => !r.rank) };
  if (!withAnswers) return { retrieval };

  const answers = { answered: 0, citesExpectedCode: 0, withheld: 0, wronglyRefused: 0, correctlyRefused: 0, wronglyAnswered: 0 };
  for (const q of questions) {
    const result = await app.ask(q.question);
    if (!q.file) {
      if (result.status === "answered") answers.wronglyAnswered++;
      else answers.correctlyRefused++;
    } else if (result.status === "answered") {
      answers.answered++;
      const expected = result.sources.filter((s) => s.path === q.file && s.name.split(".").at(-1) === q.symbol);
      const cited = [...result.text.matchAll(/\[([^\[\]\s:]+):(\d+)/g)];
      if (cited.some(([, path, line]) => expected.some((s) => s.path === path && Number(line) >= s.start && Number(line) <= s.end))) answers.citesExpectedCode++;
    } else if (result.status === "withheld") answers.withheld++;
    else answers.wronglyRefused++;
  }
  return { retrieval, answers };
}
