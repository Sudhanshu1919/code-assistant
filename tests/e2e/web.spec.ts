import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { expect, test as base } from "@playwright/test";
import { App } from "../../src/app.js";
import { createWebServer } from "../../src/server.js";
import { fakeGemini, listen, makeRepo } from "../helpers.js";

const DESIGN = { summary: "Round the tax", decisions: [{ decision: "Round to 2 places", reason: "Money has 2 decimals" }], files: [{ path: "tax.py", change: "round the result" }], risks: ["Old totals may differ"] };
const EDITS = { edits: [{ path: "tax.py", find: "return amount * (1 + rate)", replace: "return round(amount * (1 + rate), 2)" }] };

interface Site { url: string; root: string; bodies: any[]; reply: { answer: string } }

const test = base.extend<{ site: Site }>({
  site: async ({}, use) => {
    const repo = makeRepo();
    const bodies: any[] = [];
    const reply = { answer: "It adds tax [billing.py:11-12]. <img src=x onerror=alert(1)>" };
    const servers: Server[] = [];
    const gemini = fakeGemini((body) => {
      bodies.push(body);
      const system = body.messages[0].content;
      return system.startsWith("You propose") ? JSON.stringify(DESIGN) : system.startsWith("You write") ? JSON.stringify(EDITS) : reply.answer;
    });
    process.env.GEMINI_BASE_URL = await listen(gemini);
    process.env.GEMINI_API_KEY = "test-key";
    const app = new App(repo.root);
    const web = createWebServer(app);
    servers.push(gemini, web);
    await use({ url: await listen(web), root: repo.root, bodies, reply });
    for (const server of servers) {
      server.closeAllConnections();
      server.close();
    }
    app.close();
    repo.remove();
  },
});

test("asks a question and shows the answer as plain text", async ({ page, site }) => {
  await page.goto(site.url);
  await expect(page.getByRole("status")).toContainText("sent to Google");
  await page.getByLabel("Question about this code").fill("parse_total");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator("#answer")).toContainText("It adds tax [billing.py:11-12]. <img");
  await expect(page.locator("#answer img")).toHaveCount(0);
  await expect(page.getByText("billing.py:11-12", { exact: true })).toBeVisible();
});

test("withholds an answer without citations", async ({ page, site }) => {
  site.reply.answer = "Trust me.";
  await page.goto(site.url);
  await page.getByLabel("Question about this code").fill("parse_total");
  await page.getByRole("button", { name: "Ask" }).click();
  await expect(page.locator("#answer")).toContainText("withheld");
  await expect(page.locator("#answer")).not.toContainText("Trust me");
});

test("shows a design from a real screenshot, then writes a patch only after approval", async ({ page, site }) => {
  const target = createServer((_, response) => response.setHeader("Content-Type", "text/html").end("<h1>My shop</h1>"));
  const url = await listen(target);
  await page.goto(site.url);
  await page.getByRole("tab", { name: "Suggest a change" }).click();
  await page.getByLabel("What should change?").fill("round the tax");
  await page.getByLabel("Page to look at").fill(url);
  await page.getByRole("button", { name: "Propose a design" }).click();
  await expect(page.getByRole("heading", { name: "Proposed design" })).toBeVisible();
  await expect(page.locator("#patch")).toBeEmpty();
  expect(site.bodies).toHaveLength(1);
  const image = Buffer.from(site.bodies[0].messages[1].content[1].image_url.url.split(",")[1], "base64");
  expect(image.subarray(1, 4).toString()).toBe("PNG");

  await page.getByRole("button", { name: "Write the code" }).click();
  await expect(page.locator("pre .add")).toHaveText(["+    return round(amount * (1 + rate), 2)"]);
  expect(readFileSync(join(site.root, "tax.py"), "utf8")).not.toContain("round");
  target.closeAllConnections();
  target.close();
  const command = await page.locator("#patch code").textContent();
  execFileSync("git", ["-C", site.root, "apply", command!.match(/"(.+)"/)![1]!]);
  expect(readFileSync(join(site.root, "tax.py"), "utf8")).toContain("round");
});

test("switches to local mode, keeps it, and rejects a remote address", async ({ page, site }) => {
  await page.goto(site.url);
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByLabel("Local with Ollama").check();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("status")).toContainText("stays on this computer");
  await page.reload();
  await expect(page.getByRole("status")).toContainText("stays on this computer");
  await page.getByRole("tab", { name: "Settings" }).click();
  await page.getByLabel("Ollama address").fill("http://example.com");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByRole("alert")).toContainText("must run on this machine");
});

test("works at phone width without sideways scrolling", async ({ page, site }) => {
  await page.setViewportSize({ width: 360, height: 700 });
  await page.goto(site.url);
  for (const name of ["Ask", "Suggest a change", "Settings"]) {
    await page.getByRole("tab", { name }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test("refuses other sites, other hosts and other content types", async ({ request, site }) => {
  const post = (headers: Record<string, string>) => request.post(`${site.url}/api/config`, { headers, data: '{"provider":"ollama"}' });
  expect((await post({ "Content-Type": "application/json", Origin: "https://evil.example" })).status()).toBe(403);
  expect((await post({ "Content-Type": "application/json", Host: "evil.example" })).status()).toBe(403);
  expect((await post({ "Content-Type": "text/plain" })).status()).toBe(415);
  expect((await request.get(`${site.url}/../package.json`)).status()).toBe(404);
});
