/**
 * Regressions for the agent-docs findings 1–6 (agents/, 2026-12-03):
 * dependency versions, partial copies, the theme path, the Vite alias,
 * item docs, item names.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { buildRegistry } from "../src/build/build";
import { CONFIG_FILE } from "../src/config";
import { CORE_PACKAGE } from "../src/commands/init";
import { run } from "../src/index";
import type { RegistryItem } from "../src/registry/schema";
import {
  captureIo,
  CONFIG,
  item,
  mockFetch,
  PLAIN_COLORS,
  type Project,
  recordInstalls,
  REGISTRY_URL,
  registryFiles,
  sampleItems,
  tempProject,
} from "./fixtures/cli/helpers";

const projects: Project[] = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((entry) => entry.cleanup()));
});

async function setup(options: { items?: RegistryItem[]; packageJson?: unknown; tsconfig?: string | null } = {}) {
  const project = await tempProject(options.packageJson, options.tsconfig);
  projects.push(project);
  const installs = recordInstalls();
  const mock = mockFetch(registryFiles(options.items ?? sampleItems()));
  const cli = async (...argv: string[]) => {
    const io = captureIo();
    const code = await run([...argv, "--registry", REGISTRY_URL], io, {
      fetch: mock.fetch,
      colors: PLAIN_COLORS,
      isTTY: false,
      install: installs.install,
      cwd: project.dir,
    });
    return { code, out: io.out(), err: io.err() };
  };
  return { project, installs, cli };
}

const THEME = `/* ===\n * sinwan-ui — global stylesheet\n * === */\n@import "tailwindcss";\n:root { --primary: red; }\n`;

function withTheme(items: RegistryItem[]): RegistryItem[] {
  return items.map((entry) =>
    entry.name === "style"
      ? item("style", { type: "registry:style", files: [{ path: "global.css", content: THEME }] })
      : entry,
  );
}

describe("1 — dependency versions", () => {
  test("init installs sinwan-ui-core 2.x", () => {
    expect(CORE_PACKAGE).toBe("sinwan-ui-core@^2.0.0");
  });

  test("a declared package whose version does not satisfy the item's range is upgraded", async () => {
    const items = [...sampleItems(), item("menu", { dependencies: ["sinwan-ui-core@^2.0.0", "clsx@^2.1.1"] })];
    const { project, installs, cli } = await setup({
      items,
      packageJson: { dependencies: { sinwan: "^2.6.1", "sinwan-ui-core": "^1.0.0", clsx: "^2.0.0" } },
    });
    await project.write(CONFIG_FILE, JSON.stringify(CONFIG));
    const result = await cli("add", "menu");
    expect(result.code).toBe(0);
    expect(result.out).toContain("Upgrading sinwan-ui-core ^1.0.0 → ^2.0.0 (required by menu)");
    expect(installs.calls.map((call) => call.command)).toEqual([["bun", "add", "sinwan-ui-core@^2.0.0"]]);
  });

  test("the installed version decides; ranges it cannot read are left alone", async () => {
    const items = [...sampleItems(), item("menu", { dependencies: ["sinwan-ui-core@^2.0.0", "lucide@^0.544.0", "tw@^1.0.0"] })];
    const { project, installs, cli } = await setup({
      items,
      packageJson: { dependencies: { sinwan: "2", "sinwan-ui-core": "^1.0.0", lucide: "latest" }, devDependencies: { tw: "^0.9.0" } },
    });
    await project.write(CONFIG_FILE, JSON.stringify(CONFIG));
    await project.write("node_modules/sinwan-ui-core/package.json", JSON.stringify({ version: "2.0.3" }));
    const result = await cli("add", "menu");
    expect(result.out).not.toContain("Upgrading sinwan-ui-core");
    expect(result.out).toContain("Upgrading tw ^0.9.0 → ^1.0.0 (required by menu)");
    expect(installs.calls.map((call) => call.command)).toEqual([["bun", "add", "-D", "tw@^1.0.0"]]);
  });

  test("after installing, an unmet peer dependency is reported with the command to fix it", async () => {
    const items = [...sampleItems(), item("menu", { dependencies: ["sinwan-ui-core@^2.0.0"] })];
    const { project, cli } = await setup({ items, packageJson: { dependencies: { sinwan: "^2.5.0", "sinwan-ui-core": "^2.0.0" } } });
    await project.write(CONFIG_FILE, JSON.stringify(CONFIG));
    await project.write(
      "node_modules/sinwan-ui-core/package.json",
      JSON.stringify({
        version: "2.0.0",
        peerDependencies: { sinwan: ">=2.6.1 <3.0.0", "@floating-ui/dom": "^1.0.0" },
        peerDependenciesMeta: { "@floating-ui/dom": { optional: true } },
      }),
    );
    await project.write("node_modules/sinwan/package.json", JSON.stringify({ version: "2.5.4" }));
    const result = await cli("add", "menu");
    expect(result.code).toBe(0);
    expect(result.err).toContain(
      'warning: sinwan-ui-core 2.0.0 needs sinwan@">=2.6.1 <3.0.0" (found 2.5.4). Run: bun add "sinwan@>=2.6.1 <3.0.0"',
    );
    expect(result.err).not.toContain("@floating-ui/dom");
  });

  test("init reports an unmet peer dependency of sinwan-ui-core, which it installs itself", async () => {
    const { project, cli } = await setup({ packageJson: { dependencies: { sinwan: "^2.3.0" } } });
    await project.write(
      "node_modules/sinwan-ui-core/package.json",
      JSON.stringify({ version: "2.0.0", peerDependencies: { sinwan: ">=2.6.1 <3.0.0" } }),
    );
    await project.write("node_modules/sinwan/package.json", JSON.stringify({ version: "2.3.1" }));
    const result = await cli("init", "--yes");
    expect(result.code).toBe(0);
    expect(result.err).toContain(
      'warning: sinwan-ui-core 2.0.0 needs sinwan@">=2.6.1 <3.0.0" (found 2.3.1). Run: bun add "sinwan@>=2.6.1 <3.0.0"',
    );
  });
});

describe("2 — partial copies are installed", () => {
  test("an item with a missing file is listed, and diff reports the missing file", async () => {
    const items = [
      ...sampleItems(),
      item("kbd", { files: [{ path: "kbd.tsx", content: "export const kbd = 1;\n" }, { path: "llms.kbd.txt", content: "# kbd\n" }] }),
    ];
    const { project, cli } = await setup({ items });
    await project.write(CONFIG_FILE, JSON.stringify(CONFIG));
    await project.write("src/components/ui/kbd.tsx", "export const kbd = 1;\n");
    const list = await cli("list");
    expect(list.out).toMatch(/✓ kbd/);
    const diff = await cli("diff");
    expect(diff.code).toBe(1);
    expect(diff.out).toContain("kbd: src/components/ui/llms.kbd.txt (missing)");
  });
});

describe("3 — the theme needs its own file", () => {
  test("init stops before writing when tailwind.css is the app's own stylesheet", async () => {
    const { project, cli, installs } = await setup({ items: withTheme(sampleItems()) });
    await project.write("src/index.css", '@import "tailwindcss";\n\n.app { color: red; }\n');
    await project.write(CONFIG_FILE, JSON.stringify({ ...CONFIG, tailwind: { css: "src/index.css" } }));
    for (const argv of [["init"], ["init", "--overwrite"]]) {
      const result = await cli(...argv);
      expect(result.code).toBe(1);
      expect(result.err).toContain(
        'src/index.css is the app\'s own stylesheet, not the sinwan-ui theme; the theme needs a file of its own. Set "tailwind": { "css": "src/styles/global.css" } in sinwan-ui.json and run "sinwan-ui init" again.',
      );
    }
    expect(await project.read("src/index.css")).toBe('@import "tailwindcss";\n\n.app { color: red; }\n');
    expect(installs.calls.map((call) => call.command)).toEqual([]);
  });

  test("an edited sinwan-ui theme is still a theme (kept, not refused)", async () => {
    const { project, cli } = await setup({ items: withTheme(sampleItems()) });
    await project.write("src/styles/global.css", `${THEME}.mine { color: blue; }\n`);
    const result = await cli("init", "--yes");
    expect(result.code).toBe(0);
    expect(result.out).toContain("Skipped src/styles/global.css");
  });

  test("a theme that is itself an entry stylesheet gets no self-import hint", async () => {
    const { project, cli } = await setup({ items: withTheme(sampleItems()) });
    await project.write(CONFIG_FILE, JSON.stringify({ ...CONFIG, tailwind: { css: "src/index.css" } }));
    const result = await cli("init", "--yes");
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('@import "./index.css"');
    expect(result.out).toContain("src/index.css is the theme (it loads Tailwind); make sure the app imports it.");
  });
});

describe("4 — the Vite alias follows the tsconfig paths", () => {
  test("@/* → ./app/* gives a Vite alias to ./app", async () => {
    const { project, cli } = await setup({
      tsconfig: JSON.stringify({ compilerOptions: { paths: { "@/*": ["./app/*"] } } }),
    });
    await project.write("vite.config.ts", 'import { defineConfig } from "vite";\nexport default defineConfig({\n  plugins: [],\n});\n');
    const result = await cli("init", "--yes");
    expect(result.code).toBe(0);
    const vite = await project.read("vite.config.ts");
    expect(vite).toContain('"@": fileURLToPath(new URL("./app", import.meta.url))');
    expect(vite).not.toContain('"./src"');
  });

  test("custom aliases get their own Vite entry", async () => {
    const aliases = { components: "~/components", ui: "~/components/ui", lib: "~/lib", utils: "~/lib/utils", hooks: "~/hooks" };
    const { project, cli } = await setup({
      tsconfig: JSON.stringify({ compilerOptions: { paths: { "~/*": ["./source/*"] } } }),
    });
    await project.write(CONFIG_FILE, JSON.stringify({ ...CONFIG, aliases }));
    await project.write("vite.config.ts", 'import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n');
    const result = await cli("init", "--yes");
    expect(result.code).toBe(0);
    expect(await project.read("vite.config.ts")).toContain('"~": fileURLToPath(new URL("./source", import.meta.url))');
  });
});

describe("5 — item docs are printed", () => {
  test("add prints each added item's docs", async () => {
    const items = sampleItems().map((entry) =>
      entry.name === "spinner" ? { ...entry, docs: "Wrap the app in <SpinnerProvider>." } : entry,
    );
    const { project, cli } = await setup({ items });
    await project.write(CONFIG_FILE, JSON.stringify(CONFIG));
    const result = await cli("add", "spinner");
    expect(result.out).toContain("spinner: Wrap the app in <SpinnerProvider>.");
    const dry = await cli("add", "spinner", "--dry-run");
    expect(dry.out).toContain("spinner: Wrap the app in <SpinnerProvider>.");
  });
});

describe("6 — one item-name rule", () => {
  test("build refuses names add cannot use", async () => {
    const manifest = {
      name: "r",
      aliasRoots: { components: "src/components", ui: "src/ui", lib: "src/lib", hooks: "src/hooks" },
      items: [
        {
          name: "-x",
          type: "registry:lib" as const,
          description: "",
          files: [{ path: "src/lib/x.ts", type: "registry:lib" as const }],
          dependencies: [],
          devDependencies: [],
          registryDependencies: [],
        },
      ],
    };
    const files = { read: async () => "export const x = 1;\n", exists: async () => true };
    const error = await buildRegistry({ manifest, packageInfo: { version: "1.0.0", ranges: new Map() }, files, source: "registry.json" }).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error instanceof Error ? error.message : "").toContain('item name "-x" must match ^[a-z0-9][a-z0-9-]*$');
  });
});

describe("package planning edges", () => {
  test("rangeFloor, needsUpgrade, planPackages and peerProblems", async () => {
    const { rangeFloor, needsUpgrade, planPackages, peerProblems, readDeclaredPackages, installedVersion } = await import(
      "../src/install"
    );
    expect(["^1.2", "~0.9.3", ">=2.6.1 <3.0.0", "v3", "2.0.0-rc.1", "latest", "workspace:*", "*"].map(rangeFloor)).toEqual([
      "1.2.0",
      "0.9.3",
      "2.6.1",
      "3.0.0",
      "2.0.0-rc.1",
      null,
      null,
      null,
    ]);
    const project = await tempProject({ dependencies: { a: "^0.9.0", b: "latest", c: "^0.0.3" }, devDependencies: { a: "^9.0.0", d: 1 } });
    projects.push(project);
    const declared = await readDeclaredPackages(project.dir);
    expect(declared?.get("a")).toEqual({ range: "^0.9.0", dev: false });
    expect(declared?.get("d")).toEqual({ range: "", dev: true });
    expect(await needsUpgrade(project.dir, "a", { range: "^0.9.0", dev: false }, "^0.10.0")).toBe(true);
    expect(await needsUpgrade(project.dir, "a", { range: "^0.9.0", dev: false }, "^0.9.5")).toBe(false);
    expect(await needsUpgrade(project.dir, "c", { range: "^0.0.3", dev: false }, "^0.0.4")).toBe(true);
    expect(await needsUpgrade(project.dir, "b", { range: "latest", dev: false }, "^1.0.0")).toBe(false);

    const plan = await planPackages(
      project.dir,
      [
        { specifier: "a@^0.10.0", item: "x", dev: false },
        { specifier: "a@^0.10.0", item: "y", dev: false },
        { specifier: "a@^0.10.0", item: "y", dev: false },
        { specifier: "a", item: "z", dev: false },
        { specifier: "new@^1.0.0", item: "x", dev: false },
        { specifier: "new@^1.0.0", item: "y", dev: false },
      ],
      declared,
    );
    expect(plan).toEqual({
      packages: ["new@^1.0.0", "a@^0.10.0"],
      devPackages: [],
      upgrades: [{ name: "a", from: "^0.9.0", to: "^0.10.0", requiredBy: ["x", "y"], dev: false }],
    });

    await project.write("node_modules/broken/package.json", "{");
    await project.write("node_modules/plain/package.json", JSON.stringify({ name: "plain" }));
    await project.write("node_modules/needy/package.json", JSON.stringify({ peerDependencies: { missing: "^1.0.0", odd: 1 } }));
    expect(await installedVersion(project.dir, "broken")).toBeNull();
    expect(await peerProblems(project.dir, ["broken", "plain", "needy", "absent"])).toEqual([
      { dependent: "needy", dependentVersion: "?", peer: "missing", range: "^1.0.0", found: null },
    ]);
  });

  test("themeMarker reads the first worded line of the leading comment", async () => {
    const { themeMarker } = await import("../src/commands/install-items");
    expect(themeMarker("/* ===\n * sinwan-ui — theme\n */\n")).toBe("sinwan-ui — theme");
    expect(themeMarker("/* === */\n:root {}\n")).toBeNull();
    expect(themeMarker(':root {}\n/* sinwan-ui */\n')).toBeNull();
  });

  test("a missing peer is reported as not installed", async () => {
    const items = [...sampleItems(), item("menu", { dependencies: ["sinwan-ui-core@^2.0.0"] })];
    const { project, cli } = await setup({ items, packageJson: { dependencies: { sinwan: "^2.6.1", "sinwan-ui-core": "^2.0.0" } } });
    await project.write(CONFIG_FILE, JSON.stringify(CONFIG));
    await project.write("node_modules/sinwan-ui-core/package.json", JSON.stringify({ version: "2.0.0", peerDependencies: { sinwan: "^2.6.1" } }));
    const result = await cli("add", "menu");
    expect(result.err).toContain('warning: sinwan-ui-core 2.0.0 needs sinwan@"^2.6.1" (not installed). Run: bun add sinwan@^2.6.1');
    const dry = await cli("add", "menu", "--dry-run");
    expect(dry.err).not.toContain("needs sinwan");
  });
});
