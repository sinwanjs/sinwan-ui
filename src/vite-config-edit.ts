export const VITE_AT_ALIAS_ENTRY = '"@": fileURLToPath(new URL("./src", import.meta.url))';

/** A `resolve.alias` entry mapping `key` to a directory relative to the Vite config (`./src`). */
export function viteAliasEntry(key: string, relativeDir: string): string {
  return `"${key}": fileURLToPath(new URL("${relativeDir}", import.meta.url))`;
}

const DEFINE_CONFIG_OPEN = /\bdefineConfig\(\s*\{/g;
const RESOLVE_KEY = /\bresolve\s*:/;
const FILE_URL_TO_PATH_IMPORT = /\bimport\s*\{[^}]*\bfileURLToPath\b[^}]*\}\s*from\s*["'](?:node:)?url["']/;

/** `addViteAliases` with the default `"@"` → `./src` entry. */
export function addViteAtAlias(text: string): string | null {
  return addViteAliases(text, [VITE_AT_ALIAS_ENTRY]);
}

/**
 * Adds `resolve: { alias: { <entries> } }` as the first member of the only `defineConfig({ … })` object
 * and imports `fileURLToPath` from `node:url` when missing. Returns `null` when the edit is not safe:
 * no or several `defineConfig({`, or a `resolve` key that already exists.
 */
export function addViteAliases(text: string, entries: readonly string[]): string | null {
  const matches = [...text.matchAll(DEFINE_CONFIG_OPEN)];
  const [match] = matches;
  if (matches.length !== 1 || !match || RESOLVE_KEY.test(text)) return null;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const at = match.index + match[0].length;
  const rest = text.slice(at);
  const member = `resolve: { alias: { ${entries.join(", ")} } },`;
  const indent = /^[ \t]*\r?\n([ \t]*)/.exec(rest)?.[1];
  const inserted = indent === undefined ? ` ${member}` : `${eol}${indent}${member}`;
  const next = `${text.slice(0, at)}${inserted}${rest}`;
  return FILE_URL_TO_PATH_IMPORT.test(next) ? next : `import { fileURLToPath } from "node:url";${eol}${next}`;
}
