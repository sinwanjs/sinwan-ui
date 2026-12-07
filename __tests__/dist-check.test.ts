import { describe, expect, test } from "bun:test";
import {
  AGENT_DOCS_BANNER,
  checkCliBundle,
  CLI_SHEBANG,
  scanSpecifiers,
  withAgentDocsBanner,
} from "../scripts/dist-check";

describe("scanSpecifiers", () => {
  test("scans static, re-export and dynamic imports", () => {
    expect(scanSpecifiers('import "./a.js"; export * from "./b.js"; import("./c.js");')).toEqual([
      "./a.js",
      "./b.js",
      "./c.js",
    ]);
  });
});

describe("checkCliBundle", () => {
  test("accepts a shebang bundle that only imports runtime built-ins", () => {
    const code = `${CLI_SHEBANG}\n${AGENT_DOCS_BANNER}\n// @bun\nimport { join } from "path";\nimport { readFile } from "node:fs/promises";\nimport { $ } from "bun";\nimport { test } from "bun:test";\n`;
    expect(checkCliBundle(code)).toEqual([]);
  });

  test("rejects a missing shebang and npm imports", () => {
    expect(checkCliBundle('import { cn } from "clsx";\n')).toEqual([
      `cli.js must start with "${CLI_SHEBANG}"`,
      "cli.js must name its agent docs on the second line",
      'cli.js imports "clsx"; the CLI may only use runtime built-ins',
    ]);
  });
});

describe("withAgentDocsBanner", () => {
  test("puts the docs pointer right after the shebang, once", () => {
    const bundle = `${CLI_SHEBANG}\n// @bun\nconsole.log(1);\n`;
    const once = withAgentDocsBanner(bundle);
    expect(once).toBe(`${CLI_SHEBANG}\n${AGENT_DOCS_BANNER}\n// @bun\nconsole.log(1);\n`);
    expect(withAgentDocsBanner(once)).toBe(once);
    expect(withAgentDocsBanner("x;\n")).toBe(`${AGENT_DOCS_BANNER}\nx;\n`);
  });
});
