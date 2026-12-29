# Code Assistant

Ask questions about a codebase and get design-first change suggestions. Every answer cites files and lines, and the tool never edits your code.

## Setup

Needs Node.js 22.13 or later and Git.

```bash
npm install
npx playwright install chromium     # for page screenshots and browser tests
npm run build
```

Choose where the model runs:

| Provider | Setup | Privacy |
|---|---|---|
| Gemini (default) | Copy `.env.example` to `.env` and add your key | Code found for each question is sent to Google. With embeddings on, all indexed code is sent once. Turn them off with `config useEmbeddings=false` |
| Ollama | `ollama pull qwen2.5-coder:7b`, `ollama pull bge-m3`, then `config provider=ollama` | Code stays on your computer. Only localhost addresses are accepted |

## Use

```bash
node dist/cli.js index --repo ../my-project
node dist/cli.js ask "Where are invoices parsed?" --repo ../my-project
node dist/cli.js suggest "Round totals to 2 places" --repo ../my-project
node dist/cli.js suggest "Make the header clearer" --url http://localhost:3000 --repo ../my-project
node dist/cli.js web --repo ../my-project        # http://localhost:4321
node dist/cli.js config --repo ../my-project     # all settings
```

`suggest` shows a design first. If you approve it, the code is written to a patch file that you apply with `git apply`. With `--url`, Playwright takes a screenshot of your running app and the model bases visual advice on it. This needs a model that accepts images.

To use it from an MCP client such as Claude Code or Cursor, run `node /path/to/dist/cli.js mcp --repo /path/to/project`.

## How it works

```mermaid
flowchart LR
  R[Repository] --> P[Tree-sitter parser]
  P --> D[(SQLite: chunks, calls, full text, vectors)]
  Q[Question] --> S[Keyword and vector search]
  D --> S
  S --> G[Call graph, 2 steps]
  G --> M[Gemini or Ollama]
  M --> C{Citations valid?}
  C -->|yes| A[Answer]
  C -->|no, twice| W[Withheld]
```

| File | Role |
|---|---|
| `src/files.ts` | Lists files, skips secrets, blocks paths outside the repository |
| `src/redact.ts` | Hides secrets found inside code |
| `src/parser.ts` | Splits code into functions, class headers and text |
| `src/store.ts`, `src/indexer.ts` | SQLite index. Only changed files are parsed again |
| `src/search.ts` | Merges keyword and vector results by rank, then follows calls |
| `src/llm.ts` | Gemini and Ollama connections |
| `src/answer.ts` | Answers and citation checks |
| `src/design.ts` | Design, edits, checks and patch |
| `src/capture.ts` | Playwright screenshot |
| `src/app.ts` | Joins the parts for the interfaces below |
| `src/cli.ts`, `src/server.ts`, `src/mcp.ts` | Command line, web and MCP |
| `src/evaluate.ts` | Scores the evaluation questions |

Languages with full parsing: Python, JavaScript, TypeScript, Java. HTML, CSS, SQL, Markdown and configuration files are searched as text.

## Evaluation

`npm run eval -- --repo <folder>` runs 30 questions about [psf/requests](https://github.com/psf/requests) v2.32.3: 24 with a known function and 6 that the code cannot answer.

Keyword search and call graph, without embeddings:

| Version | Right function first | In top 5 | In top 10 |
|---|---|---|---|
| First run | 9/24 | 18/24 | 21/24 |
| Source ranked above docs and tests | 13/24 | 21/24 | 22/24 |

The questions were written before the search code. The second row was changed after seeing the first, so it is not an independent result. Answer quality, refusals and embeddings have not been measured: add `--answers` to score answers with your provider, which makes at least 30 model calls.

## Limits

- A valid citation proves that the lines were given to the model, not that the claim about them is right.
- The call graph matches by name, so functions with the same name can be mixed up.
- Suggested code is checked for syntax only. Run your own tests before you keep it.
- Secret detection uses patterns and can miss unusual formats.
- The web interface has no login. It listens on localhost only.

## Tests

```bash
npm test             # unit tests
npm run test:e2e     # browser tests with Playwright
```
