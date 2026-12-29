import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Provider } from "../src/llm.js";

export const FILES: Record<string, string> = {
  "billing.py": `import tax

RATE = 0.2


def load_invoice(path):
    """Read an invoice from disk."""
    return parse_total(open(path).read())


def parse_total(text):
    return tax.add_tax(float(text), RATE)


class Ledger:
    """Keeps all invoices."""

    def record(self, invoice):
        self.items.append(invoice)
`,
  "tax.py": "def add_tax(amount, rate):\n    return amount * (1 + rate)\n",
  "web/page.tsx": "export const Banner = () => <h1>Hello</h1>;\n\nexport function Footer() {\n  return <footer>Bye</footer>;\n}\n",
};

export function makeRepo(files: Record<string, string> = FILES): { root: string; remove: () => void } {
  const root = mkdtempSync(join(tmpdir(), "code-assistant-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  execFileSync("git", ["init", "-q", root]);
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
}

/** A provider that gives prepared replies and records what it was sent. */
export function fakeProvider(replies: string[]): Provider & { prompts: string[]; images: (Buffer | undefined)[] } {
  const prompts: string[] = [];
  const images: (Buffer | undefined)[] = [];
  return {
    prompts, images, embeddingModel: null, local: true,
    chat: async (system, user, options) => {
      prompts.push(`${system}\n${user}`);
      images.push(options?.image);
      return replies.shift() ?? "";
    },
    embed: async () => [],
  };
}

export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

/** A small stand-in for the Gemini API. */
export function fakeGemini(reply: (body: any) => string): Server {
  return createServer(async (request, response) => {
    let text = "";
    for await (const part of request) text += part;
    const body = JSON.parse(text);
    const data = request.url!.endsWith("/embeddings")
      ? { data: body.input.map((t: string) => ({ embedding: [t.length, 1, 0] })) }
      : { choices: [{ message: { content: reply(body) } }] };
    response.setHeader("Content-Type", "application/json").end(JSON.stringify(data));
  });
}
