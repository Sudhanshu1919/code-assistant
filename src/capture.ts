import { chromium } from "playwright";
import { isLoopback } from "./config.js";

/** Screenshot a page of the user's own running app. Only this machine can be reached. */
export async function capturePage(url: string): Promise<Buffer> {
  if (!isLoopback(url)) throw new Error("Only pages on this machine can be captured, such as http://localhost:3000");
  const browser = await chromium.launch(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const response = await page.goto(url, { waitUntil: "load", timeout: 30_000 });
    if (!isLoopback(page.url())) throw new Error("The page redirected away from this machine");
    if (response && !response.ok()) throw new Error(`The page answered with status ${response.status()}`);
    await page.waitForTimeout(500); // let the first render settle
    return await page.screenshot({ type: "png" });
  } finally {
    await browser.close();
  }
}
