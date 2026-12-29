// node:sqlite prints an "experimental" warning on every start. Hide that one only.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
  if (!String(warning).includes("SQLite is an experimental feature")) (emit as (...args: unknown[]) => void)(warning, ...rest);
}) as typeof process.emitWarning;
export {};
