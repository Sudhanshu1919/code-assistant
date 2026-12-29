import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { insideRepo, listFiles } from "../../src/files.js";
import { indexRepo } from "../../src/indexer.js";
import { parseFile, syntaxErrors } from "../../src/parser.js";
import { redact } from "../../src/redact.js";
import { ftsQuery, search } from "../../src/search.js";
import { Store } from "../../src/store.js";
import { FILES, fakeProvider, makeRepo } from "../helpers.js";

let repo: ReturnType<typeof makeRepo>;
let store: Store;
beforeEach(() => {
  repo = makeRepo();
  store = new Store(repo.root);
});
afterEach(() => {
  store.close();
  repo.remove();
});

describe("parser", () => {
  test("finds functions, methods, classes and calls with correct lines", async () => {
    const chunks = await parseFile("billing.py", FILES["billing.py"]!);
    expect(chunks.filter((c) => c.kind !== "text").map((c) => [c.name, c.start, c.end])).toEqual([
      ["load_invoice", 6, 8], ["parse_total", 11, 12], ["Ledger", 15, 17], ["Ledger.record", 18, 19]]);
    expect(chunks.find((c) => c.name === "parse_total")!.calls).toEqual(["add_tax", "float"]);
  });

  test("covers every line of the file once", async () => {
    for (const [path, source] of Object.entries(FILES)) {
      const covered = (await parseFile(path, source)).flatMap((c) => Array.from({ length: c.end - c.start + 1 }, (_, i) => c.start + i));
      expect(new Set(covered).size).toBe(covered.length);
      source.split("\n").forEach((line, i) => line.trim() && expect(covered).toContain(i + 1));
    }
  });

  test("finds arrow functions, exports and Java methods", async () => {
    expect((await parseFile("page.tsx", FILES["web/page.tsx"]!)).filter((c) => c.kind === "function").map((c) => c.name)).toEqual(["Banner", "Footer"]);
    expect((await parseFile("A.java", "class A {\n  int b() { return c(); }\n}\n")).map((c) => c.name)).toContain("A.b");
  });

  test("counts syntax errors", async () => {
    expect(await syntaxErrors("a.py", "def ok():\n    pass\n")).toBe(0);
    expect(await syntaxErrors("a.py", "def broken(:\n")).toBeGreaterThan(0);
    expect(await syntaxErrors("a.md", "text")).toBeNull();
  });
});

describe("files", () => {
  test("skips secrets, ignored files and links out of the repository", () => {
    for (const name of [".env", "secrets.json", "credentials.json", "ignored.py", "key.pem"]) writeFileSync(join(repo.root, name), "x");
    writeFileSync(join(repo.root, ".gitignore"), "ignored.py\n");
    symlinkSync("/etc/hostname", join(repo.root, "link.md"));
    expect(listFiles(repo.root)).toEqual(["billing.py", "tax.py", "web/page.tsx"]);
  });

  test("paths cannot leave the repository", () => {
    symlinkSync("/tmp", join(repo.root, "out"));
    for (const path of ["../x.py", "/etc/passwd", "a/../../x", ".", "out/new.py"]) expect(insideRepo(repo.root, path)).toBeNull();
    expect(insideRepo(repo.root, "new/dir/file.py")).toBe(join(repo.root, "new/dir/file.py"));
    expect(insideRepo(repo.root, "..data/file.py")).not.toBeNull();
  });
});

test("redaction hides secrets and keeps line numbers", () => {
  const text = `key = "AIza${"a".repeat(35)}"\nurl = "postgres://me:hunter22@db/x"\npassword = "hunter22"\n-----BEGIN PRIVATE KEY-----\nhunter22\n-----END PRIVATE KEY-----\nlast`;
  const result = redact(text);
  expect(result).not.toMatch(/hunter22|AIzaa/);
  expect(result.split("\n")).toHaveLength(text.split("\n").length);
  expect(redact("password = getpass()")).toBe("password = getpass()");
});

describe("index and search", () => {
  test("only changed files are parsed again, and removed files disappear", async () => {
    expect(await indexRepo(repo.root, store)).toMatchObject({ files: 3, changed: 3 });
    expect(await indexRepo(repo.root, store)).toMatchObject({ changed: 0, removed: 0 });
    writeFileSync(join(repo.root, "tax.py"), "def new_name():\n    pass\n");
    rmSync(join(repo.root, "web/page.tsx"));
    expect(await indexRepo(repo.root, store)).toMatchObject({ changed: 1, removed: 1 });
    expect((await search(store, "new_name"))[0]!.path).toBe("tax.py");
    expect((await search(store, "footer")).map((h) => h.path)).not.toContain("web/page.tsx");
  });

  test("finds code by name and adds the code it calls", async () => {
    await indexRepo(repo.root, store);
    const hits = await search(store, "parse_total");
    expect(hits[0]!.name).toBe("parse_total");
    expect(hits.map((h) => h.name)).toContain("add_tax");
    expect((await search(store, "load the invoice"))[0]!.name).toBe("load_invoice");
  });

  test("search text cannot break the query", async () => {
    await indexRepo(repo.root, store);
    for (const text of ['" OR 1', "c++ (", "NEAR(a b)", "name:*", "", "???"]) await expect(search(store, text)).resolves.toBeDefined();
    expect(ftsQuery("where is the")).toBeNull();
  });

  test("embeddings are stored once and used for ranking", async () => {
    let calls = 0;
    const provider = { ...fakeProvider([]), embeddingModel: "test/v1", embed: async (texts: string[]) => {
      calls++;
      return texts.map((t) => (/amount \*|levy/.test(t) ? [1, 0] : [0, 1]));
    } };
    await indexRepo(repo.root, store, provider);
    const before = calls;
    expect((await indexRepo(repo.root, store, provider)).embedded).toBe(0);
    expect(calls).toBe(before);
    expect((await search(store, "levy", { provider }))[0]!.name).toBe("add_tax");
  });
});
