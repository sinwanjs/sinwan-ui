import { isBuiltin } from "node:module";

const JS_SCANNER = new Bun.Transpiler({ loader: "js" });

export function scanSpecifiers(code: string): string[] {
  return JS_SCANNER.scanImports(code).map((entry) => entry.path);
}

export const CLI_SHEBANG = "#!/usr/bin/env bun";

/** Second line of `dist/cli.js`: where coding agents find the docs (the CLI usually runs through bunx). */
export const AGENT_DOCS_BANNER =
  "// Agent docs: node_modules/sinwan-ui/agents/llms.txt (also `sinwan-ui --help`, last line).";

/** Inserts `AGENT_DOCS_BANNER` after the shebang (once). */
export function withAgentDocsBanner(code: string): string {
  if (code.includes(AGENT_DOCS_BANNER)) return code;
  const shebang = `${CLI_SHEBANG}\n`;
  return code.startsWith(shebang)
    ? `${shebang}${AGENT_DOCS_BANNER}\n${code.slice(shebang.length)}`
    : `${AGENT_DOCS_BANNER}\n${code}`;
}

/** The CLI ships as one self-contained file: shebang, no chunks, only runtime built-ins. */
export function checkCliBundle(code: string): string[] {
  const problems: string[] = [];
  if (!code.startsWith(`${CLI_SHEBANG}\n`)) problems.push(`cli.js must start with "${CLI_SHEBANG}"`);
  if (!code.startsWith(`${CLI_SHEBANG}\n${AGENT_DOCS_BANNER}\n`)) {
    problems.push("cli.js must name its agent docs on the second line");
  }
  for (const specifier of scanSpecifiers(code.replace(/^#!.*/, ""))) {
    if (!isBuiltin(specifier) && specifier !== "bun" && !specifier.startsWith("bun:")) {
      problems.push(`cli.js imports "${specifier}"; the CLI may only use runtime built-ins`);
    }
  }
  return problems;
}
