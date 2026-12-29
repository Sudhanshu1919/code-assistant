import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { Language, Parser, type Node } from "web-tree-sitter";

export interface Chunk {
  name: string;
  kind: "function" | "class" | "text";
  start: number;
  end: number;
  text: string;
  calls: string[];
}

const GRAMMARS: Record<string, string> = {
  ".py": "python", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
  ".ts": "typescript", ".mts": "typescript", ".tsx": "tsx", ".java": "java",
};
const FUNCTIONS = new Set(["function_definition", "function_declaration", "generator_function_declaration", "method_definition", "method_declaration", "constructor_declaration"]);
const CLASSES = new Set(["class_definition", "class_declaration", "abstract_class_declaration", "interface_declaration", "enum_declaration", "record_declaration"]);
const CALLS = new Set(["call", "call_expression", "new_expression", "method_invocation", "object_creation_expression"]);
const MAX_LINES = 100;

const wasmDir = join(dirname(createRequire(import.meta.url).resolve("@vscode/tree-sitter-wasm/package.json")), "wasm");
const languages = new Map<string, Language>();
let ready: Promise<void> | undefined;

async function parserFor(path: string): Promise<Parser | null> {
  const grammar = GRAMMARS[extname(path).toLowerCase()];
  if (!grammar) return null;
  await (ready ??= Parser.init());
  let language = languages.get(grammar);
  if (!language) {
    language = await Language.load(join(wasmDir, `tree-sitter-${grammar}.wasm`));
    languages.set(grammar, language);
  }
  return new Parser().setLanguage(language);
}

function functionName(node: Node): string | null {
  if (FUNCTIONS.has(node.type)) return node.childForFieldName("name")?.text ?? null;
  if (node.type === "variable_declarator" || node.type === "public_field_definition" || node.type === "field_definition") {
    const value = node.childForFieldName("value");
    if (value && ["arrow_function", "function_expression", "function"].includes(value.type)) {
      return (node.childForFieldName("name") ?? node.childForFieldName("property"))?.text ?? null;
    }
  }
  return null;
}

function callName(node: Node): string | null {
  const target = node.childForFieldName("function") ?? node.childForFieldName("constructor") ?? node.childForFieldName("name") ?? node.childForFieldName("type");
  return target?.text.match(/([\p{L}_$][\p{L}\p{N}_$]*)\s*(?:<[^>]*>)?$/u)?.[1] ?? null;
}

function collectCalls(node: Node): string[] {
  const names = new Set<string>();
  const visit = (current: Node): void => {
    if (CALLS.has(current.type)) {
      const name = callName(current);
      if (name) names.add(name);
    }
    for (const child of current.namedChildren) if (child) visit(child);
  };
  visit(node);
  return [...names];
}

function split(chunk: Chunk): Chunk[] {
  const lines = chunk.text.split("\n");
  const parts: Chunk[] = [];
  for (let i = 0; i < lines.length; i += MAX_LINES) {
    const text = lines.slice(i, i + MAX_LINES).join("\n");
    if (text.trim()) parts.push({ ...chunk, start: chunk.start + i, end: chunk.start + Math.min(i + MAX_LINES, lines.length) - 1, text });
  }
  return parts;
}

/** Split a file into functions, class headers and the text between them. Lines count from 1. */
export async function parseFile(path: string, source: string): Promise<Chunk[]> {
  const lines = source.split("\n");
  const slice = (start: number, end: number) => lines.slice(start - 1, end).join("\n");
  const found: Omit<Chunk, "text">[] = [];
  const parser = await parserFor(path);
  const tree = parser?.parse(source);
  if (tree) {
    const visit = (node: Node, owner: string): void => {
      // Take in decorators, "export" and "const x =" that belong to the definition.
      const wrapper = node.parent && ["decorated_definition", "export_statement", "lexical_declaration"].includes(node.parent.type) ? node.parent : node;
      const start = wrapper.startPosition.row + 1;
      const end = wrapper.endPosition.row + 1;
      const name = functionName(node);
      if (name) {
        found.push({ name: owner + name, kind: "function", start, end, calls: collectCalls(node) });
        return;
      }
      if (CLASSES.has(node.type)) {
        const className = node.childForFieldName("name")?.text ?? "class";
        const at = found.push({ name: owner + className, kind: "class", start, end, calls: [] }) - 1;
        for (const child of node.namedChildren) if (child) visit(child, `${owner}${className}.`);
        // The class chunk is its header: everything up to the first method.
        const first = found[at + 1];
        if (first) found[at]!.end = Math.max(start, first.start - 1);
        return;
      }
      for (const child of node.namedChildren) if (child) visit(child, owner);
    };
    visit(tree.rootNode, "");
    tree.delete();
  }
  parser?.delete();

  const chunks: Chunk[] = [];
  let next = 1;
  for (const item of found.sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (item.start > next) chunks.push({ name: path, kind: "text", start: next, end: item.start - 1, text: slice(next, item.start - 1), calls: [] });
    chunks.push({ ...item, text: slice(item.start, item.end) });
    next = Math.max(next, item.end + 1);
  }
  if (next <= lines.length) chunks.push({ name: path, kind: "text", start: next, end: lines.length, text: slice(next, lines.length), calls: [] });
  return chunks.flatMap(split);
}

/** Number of syntax errors, or null when the file type has no grammar. */
export async function syntaxErrors(path: string, source: string): Promise<number | null> {
  const parser = await parserFor(path);
  const tree = parser?.parse(source);
  if (!parser || !tree) return null;
  let count = 0;
  const visit = (node: Node): void => {
    if (node.isError || node.isMissing) count++;
    if (node.hasError) for (const child of node.children) if (child) visit(child);
  };
  visit(tree.rootNode);
  tree.delete();
  parser.delete();
  return count;
}
