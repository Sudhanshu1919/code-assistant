import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dataDir } from "./config.js";
import type { Chunk } from "./parser.js";

export interface StoredChunk extends Omit<Chunk, "calls"> {
  id: number;
  path: string;
}

const VERSION = 1;
const COLUMNS = "c.id, c.path, c.name, c.kind, c.start, c.end, c.text";

/** "parseHTMLFile load_user" -> also "parse html file load user", so that words match code names. */
export function splitWords(text: string): string {
  return text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").replace(/_/g, " ");
}

export class Store {
  private db: DatabaseSync;

  constructor(root: string) {
    this.db = new DatabaseSync(join(dataDir(root), "index.db"));
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    const version = this.db.prepare("PRAGMA user_version").get()!.user_version;
    if (version !== VERSION) {
      this.db.exec(`
        DROP TABLE IF EXISTS search; DROP TABLE IF EXISTS calls; DROP TABLE IF EXISTS vectors; DROP TABLE IF EXISTS chunks; DROP TABLE IF EXISTS files;
        CREATE TABLE files (path TEXT PRIMARY KEY, hash TEXT NOT NULL);
        CREATE TABLE chunks (id INTEGER PRIMARY KEY, path TEXT NOT NULL REFERENCES files(path) ON DELETE CASCADE,
          name TEXT NOT NULL, short TEXT NOT NULL, kind TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, text TEXT NOT NULL);
        CREATE INDEX chunk_path ON chunks(path); CREATE INDEX chunk_short ON chunks(short);
        CREATE TABLE calls (chunk INTEGER NOT NULL REFERENCES chunks(id) ON DELETE CASCADE, name TEXT NOT NULL);
        CREATE INDEX call_chunk ON calls(chunk); CREATE INDEX call_name ON calls(name);
        CREATE TABLE vectors (chunk INTEGER PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE, model TEXT NOT NULL, vector BLOB NOT NULL);
        CREATE VIRTUAL TABLE search USING fts5(name, path, body, tokenize = 'porter unicode61');
        PRAGMA user_version = ${VERSION};`);
    }
  }

  transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  hashes(): Map<string, string> {
    return new Map(this.db.prepare("SELECT path, hash FROM files").all().map((r) => [String(r.path), String(r.hash)]));
  }

  removeFile(path: string): void {
    this.db.prepare("DELETE FROM search WHERE rowid IN (SELECT id FROM chunks WHERE path = ?)").run(path);
    this.db.prepare("DELETE FROM files WHERE path = ?").run(path);
  }

  saveFile(path: string, hash: string, chunks: Chunk[]): void {
    this.transaction(() => {
      this.removeFile(path);
      this.db.prepare("INSERT INTO files VALUES (?, ?)").run(path, hash);
      const chunk = this.db.prepare("INSERT INTO chunks (path, name, short, kind, start, end, text) VALUES (?, ?, ?, ?, ?, ?, ?)");
      const search = this.db.prepare("INSERT INTO search (rowid, name, path, body) VALUES (?, ?, ?, ?)");
      const call = this.db.prepare("INSERT INTO calls VALUES (?, ?)");
      for (const c of chunks) {
        const short = c.kind === "text" ? "" : c.name.split(".").at(-1)!;
        const id = chunk.run(path, c.name, short, c.kind, c.start, c.end, c.text).lastInsertRowid;
        const name = c.kind === "text" ? "" : c.name;
        search.run(id, `${name} ${splitWords(name)}`, splitWords(path), `${c.text} ${splitWords(c.text)}`);
        for (const callee of c.calls) call.run(id, callee);
      }
    });
  }

  keyword(query: string, limit: number): StoredChunk[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM search JOIN chunks c ON c.id = search.rowid
      WHERE search MATCH ? ORDER BY bm25(search, 4.0, 1.5, 1.0), c.id LIMIT ?`).all(query, limit) as unknown as StoredChunk[];
  }

  get(id: number): StoredChunk | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM chunks c WHERE c.id = ?`).get(id) as unknown as StoredChunk | undefined;
  }

  callees(id: number): StoredChunk[] {
    return this.db.prepare(`SELECT DISTINCT ${COLUMNS} FROM calls JOIN chunks c ON c.short = calls.name
      WHERE calls.chunk = ? AND c.id != calls.chunk ORDER BY c.id`).all(id) as unknown as StoredChunk[];
  }

  callers(id: number): StoredChunk[] {
    return this.db.prepare(`SELECT DISTINCT ${COLUMNS} FROM chunks target JOIN calls ON calls.name = target.short AND target.short != ''
      JOIN chunks c ON c.id = calls.chunk WHERE target.id = ? AND c.id != target.id ORDER BY c.id`).all(id) as unknown as StoredChunk[];
  }

  missingVectors(model: string): StoredChunk[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM chunks c LEFT JOIN vectors v ON v.chunk = c.id AND v.model = ?
      WHERE v.chunk IS NULL ORDER BY c.id`).all(model) as unknown as StoredChunk[];
  }

  saveVectors(model: string, rows: { id: number; vector: number[] }[]): void {
    this.transaction(() => {
      const insert = this.db.prepare("INSERT OR REPLACE INTO vectors VALUES (?, ?, ?)");
      for (const row of rows) insert.run(row.id, model, new Uint8Array(Float32Array.from(row.vector).buffer));
    });
  }

  nearest(model: string, query: number[], limit: number): number[] {
    const norm = (v: ArrayLike<number>) => {
      let sum = 0;
      for (let i = 0; i < v.length; i++) sum += v[i]! * v[i]!;
      return Math.sqrt(sum) || 1;
    };
    const queryNorm = norm(query);
    const scored: { id: number; score: number }[] = [];
    for (const row of this.db.prepare("SELECT chunk, vector FROM vectors WHERE model = ?").iterate(model)) {
      const vector = new Float32Array((row.vector as Uint8Array).slice().buffer);
      if (vector.length !== query.length) continue;
      let dot = 0;
      for (let i = 0; i < vector.length; i++) dot += vector[i]! * query[i]!;
      scored.push({ id: Number(row.chunk), score: dot / (norm(vector) * queryNorm) });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.id);
  }

  stats(): { files: number; chunks: number; vectors: number } {
    return this.db.prepare("SELECT (SELECT count(*) FROM files) files, (SELECT count(*) FROM chunks) chunks, (SELECT count(*) FROM vectors) vectors").get() as never;
  }

  close(): void {
    this.db.close();
  }
}
