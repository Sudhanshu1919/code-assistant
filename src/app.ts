import { realpathSync, statSync } from "node:fs";
import { ask, type Answer } from "./answer.js";
import { capturePage } from "./capture.js";
import { loadConfig, saveConfig, type Config } from "./config.js";
import { proposeDesign, suggestChanges, type Design, type Proposal, type Suggestion } from "./design.js";
import { indexRepo, type IndexResult } from "./indexer.js";
import { createProvider, type Provider } from "./llm.js";
import { search, type Hit } from "./search.js";
import { Store } from "./store.js";

/** One repository. The command line, web interface and MCP server all use this class. */
export class App {
  readonly root: string;
  readonly store: Store;
  private busy: Promise<unknown> = Promise.resolve();

  constructor(root: string) {
    this.root = realpathSync(root);
    if (!statSync(this.root).isDirectory()) throw new Error(`${root} is not a folder`);
    this.store = new Store(this.root);
  }

  get config(): Config {
    return loadConfig(this.root);
  }

  setConfig(changes: unknown): Config {
    return saveConfig(this.root, changes);
  }

  private provider(): Provider {
    return createProvider(this.config);
  }

  /** Index with embeddings when a provider is ready, otherwise for keyword search only. */
  async indexAll(): Promise<IndexResult> {
    let provider: Provider | undefined;
    try {
      provider = this.provider();
    } catch {
      // No key yet. Keyword search still works.
    }
    return this.index(provider);
  }

  /** Pass a provider to also create embeddings. Runs one at a time, so two requests cannot update the index together. */
  index(provider?: Provider): Promise<IndexResult> {
    const run = this.busy.then(() => indexRepo(this.root, this.store, provider));
    this.busy = run.catch(() => undefined);
    return run;
  }

  async search(question: string, limit = 10): Promise<Hit[]> {
    await this.index();
    return search(this.store, question, { limit });
  }

  async ask(question: string): Promise<Answer> {
    const provider = this.provider();
    await this.index(provider);
    return ask(this.store, provider, question);
  }

  async design(request: string, url?: string): Promise<Proposal> {
    const provider = this.provider();
    const image = url ? await capturePage(url) : undefined;
    await this.index(provider);
    return proposeDesign(this.root, this.store, provider, request, image);
  }

  async suggest(request: string, design: Design, url?: string): Promise<Suggestion> {
    const provider = this.provider();
    return suggestChanges(this.root, provider, request, design, url ? await capturePage(url) : undefined);
  }

  close(): void {
    this.store.close();
  }
}
