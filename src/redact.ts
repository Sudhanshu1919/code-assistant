const PATTERNS: [RegExp, string][] = [
  [/\b(?:sk|gsk|ghp|gho|ghs|glpat|xox[abpr])[-_][A-Za-z0-9_-]{16,}/g, "[REDACTED]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED]"],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, "[REDACTED]"],
  [/\bAKIA[A-Z0-9]{16}\b/g, "[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g, "[REDACTED]"],
  [/(\w+:\/\/[^:/\s"']+:)[^@\s"']+@/g, "$1[REDACTED]@"],
  // A quoted literal assigned to a name that sounds like a secret
  [/((?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*)(["'])[^"'\s]{6,}\2/gi, "$1$2[REDACTED]$2"],
];

/** Hide secrets. Line breaks are kept so that line numbers stay correct. */
export function redact(text: string): string {
  text = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    (block) => "[REDACTED]" + "\n".repeat(block.split("\n").length - 1));
  return PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}
