/**
 * Agent docs map for the sinwan-ui CLI: one doc per task (not per source
 * file), each owning a set of source files.
 *
 *   agents/llms.<topic>.txt  ↔  the `src/` files listed for that topic
 *
 * `agents/llms.txt` is the root index. Every source file belongs to exactly
 * one topic; a doc's `> Sources:` line lists its files. Shared by
 * `check-agents.ts` (CI, tests, prepublish).
 */

import { join } from "node:path";

export const ROOT = join(import.meta.dir, "..");
export const SRC = join(ROOT, "src");
export const AGENTS = join(ROOT, "agents");

/** Headings every topic doc must have, in this order. */
export const TEMPLATE_HEADINGS: readonly string[] = [
  "## Purpose",
  "## Usage",
  "## How it works",
  "## Examples",
  "## Pitfalls",
  "## Related",
];

/** Topic → the `src/`-relative files it documents. */
export const TOPICS: Readonly<Record<string, readonly string[]>> = {
  cli: [
    "bin.ts",
    "index.ts",
    "args.ts",
    "version.ts",
    "errors.ts",
    "io.ts",
    "ui.ts",
    "clack.ts",
    "suggest.ts",
    "commands/context.ts",
    "commands/progress.ts",
  ],
  config: ["config.ts"],
  init: [
    "commands/init.ts",
    "commands/path-alias.ts",
    "commands/link-stylesheet.ts",
    "project-paths.ts",
    "tsconfig-paths.ts",
    "tsconfig-edit.ts",
    "vite-config-edit.ts",
    "stylesheet-link.ts",
  ],
  add: [
    "commands/add.ts",
    "commands/install-items.ts",
    "write-files.ts",
    "rewrite-imports.ts",
    "install.ts",
    "css-vars.ts",
    "fs-utils.ts",
  ],
  javascript: ["js-convert.ts", "jsx-restore.ts"],
  registries: [
    "registry-source.ts",
    "registry-version.ts",
    "item-ref.ts",
    "resolve.ts",
    "commands/items.ts",
    "registry/schema.ts",
  ],
  browse: ["commands/list.ts", "commands/search.ts", "commands/view.ts"],
  diff: ["commands/diff.ts", "commands/installed.ts", "diff.ts"],
  build: [
    "commands/build.ts",
    "build/build.ts",
    "build/errors.ts",
    "build/load.ts",
    "build/manifest.ts",
    "build/output.ts",
    "build/resolve.ts",
    "build/scan-css.ts",
    "build/scan-module.ts",
  ],
};
