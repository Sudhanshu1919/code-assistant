import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const SKIP_DIRS = new Set([".git", ".code-assistant", "node_modules", "dist", "build", "out", "target", "venv", ".venv", "env", "__pycache__", "vendor", ".next", "coverage"]);
const EXTENSIONS = new Set([".py", ".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".tsx", ".java", ".css", ".html", ".md", ".json", ".toml", ".yaml", ".yml", ".sql"]);
const SECRET_FILE = /(^|\/)(\.env[^/]*|\.npmrc|\.netrc|.*\.(pem|key|p12|pfx|jks)|id_[a-z0-9]+|credentials?(\.[a-z]+)?|secrets?(\.[a-z]+)?|service[-_]account.*\.json)$/i;
const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|composer\.lock)$/;
const MAX_BYTES = 400_000;

export function isAllowedFile(path: string): boolean {
  return EXTENSIONS.has(extname(path).toLowerCase()) && !SECRET_FILE.test(path) && !LOCK_FILE.test(path)
    && !path.split("/").slice(0, -1).some((part) => SKIP_DIRS.has(part));
}

/** Resolve a repository path. Returns null if it leaves the repository, also through a link. */
export function insideRepo(root: string, path: string): string | null {
  const full = resolve(root, path);
  const outside = (base: string, target: string) => {
    const rel = relative(base, target);
    return rel === "" || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel);
  };
  if (isAbsolute(path) || outside(root, full)) return null;
  // Check the nearest folder that exists, so that new files are covered too.
  for (let current = full; ; current = resolve(current, "..")) {
    try {
      const real = realpathSync(current);
      return real === realpathSync(root) || !outside(realpathSync(root), real) ? full : null;
    } catch {
      if (current === root) return null;
    }
  }
}

function walk(root: string, dir = ""): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return SKIP_DIRS.has(entry.name) ? [] : walk(root, path);
    return entry.isFile() ? [path] : [];
  });
}

/** Files to index. Uses git when it can, so .gitignore is respected. */
export function listFiles(root: string): string[] {
  let paths: string[];
  try {
    paths = execFileSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }).split("\0").filter(Boolean);
  } catch {
    paths = walk(root);
  }
  return [...new Set(paths)].filter((path) => {
    if (!isAllowedFile(path)) return false;
    try {
      const stat = lstatSync(join(root, path));
      return stat.isFile() && stat.size <= MAX_BYTES && insideRepo(root, path) !== null;
    } catch {
      return false;
    }
  }).sort();
}

export function readText(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}
