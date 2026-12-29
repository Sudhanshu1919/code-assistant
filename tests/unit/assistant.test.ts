import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ask, NOT_FOUND } from "../../src/answer.js";
import { capturePage } from "../../src/capture.js";
import { loadConfig, saveConfig } from "../../src/config.js";
import { proposeDesign, suggestChanges, type Design } from "../../src/design.js";
import { indexRepo } from "../../src/indexer.js";
import { createProvider } from "../../src/llm.js";
import { Store } from "../../src/store.js";
import { fakeGemini, fakeProvider, listen, makeRepo } from "../helpers.js";

let repo: ReturnType<typeof makeRepo>;
let store: Store;
beforeEach(async () => {
  repo = makeRepo();
  store = new Store(repo.root);
  await indexRepo(repo.root, store);
});
afterEach(() => {
  store.close();
  repo.remove();
});

describe("answers", () => {
  const good = "It parses the text and adds tax [billing.py:11-12].";

  test("keeps an answer whose citations were in the retrieved code", async () => {
    const provider = fakeProvider([good]);
    expect(await ask(store, provider, "parse_total")).toMatchObject({ status: "answered", text: good });
    expect(provider.prompts[0]).toContain("11| def parse_total(text):");
  });

  test.each(["It adds tax.", "It adds tax [billing.py:11-900].", "It adds tax [missing.py:1].", ""])("rejects %j, then accepts a corrected answer", async (bad) => {
    const provider = fakeProvider([bad, good]);
    expect((await ask(store, provider, "parse_total")).status).toBe("answered");
    expect(provider.prompts).toHaveLength(2);
  });

  test("withholds after two bad answers", async () => {
    const result = await ask(store, fakeProvider(["Made up.", "Made up."]), "parse_total");
    expect(result.status).toBe("withheld");
    expect(result.text).not.toContain("Made up");
  });

  test("reports when nothing is found, without calling the model if there are no matches", async () => {
    expect(await ask(store, fakeProvider([NOT_FOUND]), "parse_total")).toMatchObject({ status: "not_found" });
    const provider = fakeProvider([]);
    expect((await ask(store, provider, "kubernetes")).status).toBe("not_found");
    expect(provider.prompts).toHaveLength(0);
  });
});

describe("suggested changes", () => {
  const design = (files: Design["files"]): Design => ({ summary: "Round the tax", decisions: [{ decision: "Round once", reason: "Avoids drift" }], files, risks: [] });
  const taxOnly = design([{ path: "tax.py", change: "round", isNew: false }]);
  const edits = (...list: object[]) => JSON.stringify({ edits: list });
  const goodEdit = { path: "tax.py", find: "return amount * (1 + rate)", replace: "return round(amount * (1 + rate), 2)" };

  test("the design comes first and must use real files", async () => {
    const { design: result } = await proposeDesign(repo.root, store, fakeProvider(["not json", JSON.stringify(taxOnly)]), "round tax");
    expect(result.files[0]!.path).toBe("tax.py");
    const invented = JSON.stringify(design([{ path: "nope.py", change: "x", isNew: false }]));
    await expect(proposeDesign(repo.root, store, fakeProvider([invented]), "round tax")).rejects.toThrow("No such file: nope.py");
  });

  test("the patch applies with git and the repository is not edited", async () => {
    const files = design([...taxOnly.files, { path: "docs/tax.md", change: "explain", isNew: true }]);
    const before = readFileSync(join(repo.root, "tax.py"), "utf8");
    const result = await suggestChanges(repo.root, fakeProvider([edits(goodEdit, { path: "docs/tax.md", find: "", replace: "# Tax\n" })]), "round tax", files);
    expect(result.problems).toEqual([]);
    expect(readFileSync(join(repo.root, "tax.py"), "utf8")).toBe(before);
    expect(existsSync(join(repo.root, "docs"))).toBe(false);
    execFileSync("git", ["-C", repo.root, "apply", result.patchFile!]);
    expect(readFileSync(join(repo.root, "tax.py"), "utf8")).toContain("round(amount");
    expect(readFileSync(join(repo.root, "docs/tax.md"), "utf8")).toBe("# Tax\n");
  });

  test("Windows line endings and a missing last line break survive", async () => {
    writeFileSync(join(repo.root, "tax.py"), "def add_tax(amount, rate):\r\n    x = 1\r\n    return amount");
    const edit = { path: "tax.py", find: "    x = 1\n    return amount", replace: "    x = 2\n    return amount" };
    const result = await suggestChanges(repo.root, fakeProvider([edits(edit)]), "x", taxOnly);
    expect(result.problems).toEqual([]);
    execFileSync("git", ["-C", repo.root, "apply", result.patchFile!]);
    expect(readFileSync(join(repo.root, "tax.py"), "utf8")).toBe("def add_tax(amount, rate):\r\n    x = 2\r\n    return amount");
  });

  test.each([
    ["a file outside the design", { path: "billing.py", find: "RATE = 0.2", replace: "RATE = 0.3" }, "not in the design"],
    ["text that is not there", { path: "tax.py", find: "missing", replace: "x" }, "found 0 times"],
    ["text that is there twice", { path: "tax.py", find: "rate", replace: "r" }, "found 2 times"],
    ["broken code", { path: "tax.py", find: "def add_tax(amount, rate):", replace: "def add_tax(amount, rate" }, "syntax error"],
    ["no real change", { path: "tax.py", find: "amount * (1", replace: "amount * (1" }, "change nothing"],
  ])("withholds a patch with %s", async (_, edit, message) => {
    const result = await suggestChanges(repo.root, fakeProvider([edits(edit), edits(edit)]), "x", taxOnly);
    expect(result).toMatchObject({ status: "withheld", patch: "" });
    expect(result.problems.join()).toContain(message);
  });

  test.each(["../evil.py", ".env", ".git/hooks/pre-commit", "node_modules/x.js", "tax.py"])("cannot create %s", async (path) => {
    const provider = fakeProvider([]);
    expect((await suggestChanges(repo.root, provider, "x", design([{ path, change: "x", isNew: true }]))).status).toBe("withheld");
    expect(provider.prompts).toHaveLength(0);
  });
});

describe("providers", () => {
  test("settings are saved, and local mode only accepts this machine", () => {
    expect(loadConfig(repo.root).provider).toBe("gemini");
    expect(saveConfig(repo.root, { provider: "ollama" }).provider).toBe("ollama");
    expect(loadConfig(repo.root).provider).toBe("ollama");
    for (const ollamaUrl of ["http://example.com", "http://localhost.evil.com", "file:///x"]) expect(() => saveConfig(repo.root, { ollamaUrl })).toThrow();
    expect(createProvider(loadConfig(repo.root), {}).local).toBe(true);
    expect(() => createProvider(saveConfig(repo.root, { provider: "gemini" }), {})).toThrow("GEMINI_API_KEY");
  });

  test("Gemini gets the key, the model and the screenshot", async () => {
    let seen: any;
    const server = fakeGemini((body) => ((seen = body), "ok"));
    const base = await listen(server);
    const provider = createProvider(loadConfig(repo.root), { GEMINI_API_KEY: "k", GEMINI_BASE_URL: base });
    expect(await provider.chat("s", "u", { image: Buffer.from("png") })).toBe("ok");
    expect(seen.model).toBe("gemini-3.8-flash");
    expect(seen.messages[1].content[1].image_url.url).toBe("data:image/png;base64,cG5n");
    expect(await provider.embed(["ab"])).toEqual([[2, 1, 0]]);
    server.close();
  });

  test("only pages on this machine can be captured", async () => {
    await expect(capturePage("https://example.com")).rejects.toThrow("this machine");
  });
});
