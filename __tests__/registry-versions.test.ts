import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRegistry } from "../src/build/build";
import { nextVersions, serializeVersions } from "../src/build/output";
import { CONFIG_FILE, configProblems } from "../src/config";
import { run } from "../src/index";
import type { RegistryItem, RegistryVersions } from "../src/registry/schema";
import { createRegistrySource } from "../src/registry-source";
import {
  newestSupported,
  normalizeVersionSpec,
  readPinnedRegistryVersion,
  resolveRegistryVersion,
  supportsCli,
} from "../src/registry-version";
import {
  CLI_VERSION,
  DEFAULT_REGISTRY_ROOT,
  REGISTRY_ROOT_ENV,
  registryRoot,
  registryVersionsUrl,
  registryVersionUrl,
} from "../src/version";
import {
  captureIo,
  CONFIG,
  indexOf,
  mockFetch,
  PLAIN_COLORS,
  type Project,
  recordInstalls,
  registryFiles,
  sampleItems,
  tempProject,
  writeLocalRegistry,
} from "./fixtures/cli/helpers";

const projects: Project[] = [];
const temps: string[] = [];
afterEach(async () => {
  await Promise.all(projects.splice(0).map((entry) => entry.cleanup()));
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

const VERSIONS: RegistryVersions = {
  name: "sinwan-ui",
  latest: "1.2.0",
  versions: [
    { version: "2.0.0", cli: ">=99.0.0" },
    { version: "1.3.0-beta.1" },
    { version: "1.2.0", cli: ">=0.0.1 <99.0.0" },
    { version: "1.1.0" },
    { version: "1.0.0" },
  ],
};

function versionsFetch(versions: unknown = VERSIONS) {
  return mockFetch(new Map([["versions.json", JSON.stringify(versions)]]), `${DEFAULT_REGISTRY_ROOT}/main/public/r`).fetch;
}

const failingFetch = async () => new Response("nope", { status: 404 });

describe("version helpers", () => {
  test("registry root, URLs and the environment override", () => {
    expect(registryRoot({})).toBe(DEFAULT_REGISTRY_ROOT);
    expect(registryRoot({ [REGISTRY_ROOT_ENV]: " https://mirror.test/ui// " })).toBe("https://mirror.test/ui");
    expect(registryVersionsUrl("https://m.test")).toBe("https://m.test/main/public/r/versions.json");
    expect(registryVersionUrl("1.1.0", "/srv/ui")).toBe(join("/srv/ui", "v1.1.0", "public", "r"));
  });

  test("normalizeVersionSpec, supportsCli, newestSupported", () => {
    expect(normalizeVersionSpec(" v1.2.0 ")).toBe("1.2.0");
    expect(normalizeVersionSpec("^1.1")).toBe("^1.1");
    expect(supportsCli({ version: "1.0.0" }, "1.0.0")).toBe(true);
    expect(supportsCli({ version: "1.0.0", cli: ">=2.0.0" }, "1.5.0")).toBe(false);
    expect(newestSupported(VERSIONS, "1.1.0")?.version).toBe("1.2.0");
    expect(newestSupported({ name: "r", latest: "1.0.0-rc.1", versions: [{ version: "1.0.0-rc.1" }] }, "1.0.0")?.version).toBe("1.0.0-rc.1");
  });
});

describe("resolveRegistryVersion", () => {
  const base = { requested: undefined, pinned: undefined, root: DEFAULT_REGISTRY_ROOT, cliVersion: "1.1.0" };

  test("without a choice: the newest stable version this CLI supports", async () => {
    const choice = await resolveRegistryVersion({ ...base, fetch: versionsFetch() });
    expect(choice).toEqual({ version: "1.2.0", location: registryVersionUrl("1.2.0", DEFAULT_REGISTRY_ROOT), source: "latest" });
  });

  test("--registry-version and the config pin pick a matching version; a pin below the newest reports it", async () => {
    expect(await resolveRegistryVersion({ ...base, requested: "v1.1.0", pinned: "1.0.0", fetch: versionsFetch() })).toMatchObject({
      version: "1.1.0",
      source: "option",
    });
    expect(await resolveRegistryVersion({ ...base, pinned: "1.0.0", fetch: versionsFetch() })).toMatchObject({
      version: "1.0.0",
      source: "config",
      newer: "1.2.0",
    });
    expect(await resolveRegistryVersion({ ...base, pinned: "^1.1", fetch: versionsFetch() })).toEqual({
      version: "1.2.0",
      location: registryVersionUrl("1.2.0", DEFAULT_REGISTRY_ROOT),
      source: "config",
    });
    expect((await resolveRegistryVersion({ ...base, pinned: "  ", fetch: versionsFetch() })).source).toBe("latest");
  });

  test("unknown and unsupported versions are errors with the available versions or the CLI to install", async () => {
    await expect(resolveRegistryVersion({ ...base, requested: "9.9.9", fetch: versionsFetch() })).rejects.toThrow(
      'No registry version matches "9.9.9" (--registry-version). Available: 2.0.0, 1.3.0-beta.1, 1.2.0, 1.1.0, 1.0.0.',
    );
    await expect(resolveRegistryVersion({ ...base, pinned: "2.0.0", fetch: versionsFetch() })).rejects.toThrow(
      'Cannot use registry 2.0.0 (sinwan-ui.json "registryVersion"): registry 2.0.0 needs sinwan-ui >=99.0.0 (this is 1.1.0); run "bunx sinwan-ui@latest".',
    );
    await expect(
      resolveRegistryVersion({ ...base, fetch: versionsFetch({ name: "r", latest: "2.0.0", versions: [{ version: "2.0.0", cli: ">=99.0.0" }] }) }),
    ).rejects.toThrow("No registry version supports sinwan-ui 1.1.0: registry 2.0.0 needs sinwan-ui >=99.0.0");
    await expect(resolveRegistryVersion({ ...base, fetch: versionsFetch({ name: "r", latest: "", versions: [] }) })).rejects.toThrow(
      "lists no registry versions",
    );
    await expect(resolveRegistryVersion({ ...base, requested: "9.9.9", fetch: versionsFetch({ name: "r", latest: "", versions: [] }) })).rejects.toThrow(
      "Available: none.",
    );
  });

  test("an unreadable versions.json: an exact version is used as is, a range fails, nothing falls back to the CLI's tag", async () => {
    expect(await resolveRegistryVersion({ ...base, requested: "1.1.0", fetch: failingFetch })).toEqual({
      version: "1.1.0",
      location: registryVersionUrl("1.1.0", DEFAULT_REGISTRY_ROOT),
      source: "option",
    });
    await expect(resolveRegistryVersion({ ...base, pinned: "^1", fetch: failingFetch })).rejects.toThrow(
      `Cannot resolve registry version "^1" (sinwan-ui.json "registryVersion"): cannot read ${registryVersionsUrl(DEFAULT_REGISTRY_ROOT)}: HTTP 404.`,
    );
    const fallback = await resolveRegistryVersion({ ...base, fetch: versionsFetch({ not: "versions" }) });
    expect(fallback).toMatchObject({ version: null, source: "fallback" });
    expect(fallback.location).toBe(`${DEFAULT_REGISTRY_ROOT}/v${CLI_VERSION}/public/r`);
    expect(fallback.warning).toContain("not a registry versions file; using the registry tag");
  });

  test("a local mirror directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "registry-root-"));
    temps.push(root);
    await writeLocalRegistry(join(root, "main", "public", "r"), new Map([["versions.json", JSON.stringify(VERSIONS)]]));
    const choice = await resolveRegistryVersion({ ...base, root, fetch: failingFetch });
    expect(choice.location).toBe(join(root, "v1.2.0", "public", "r"));
    expect((await resolveRegistryVersion({ ...base, root: join(root, "missing"), fetch: failingFetch })).source).toBe("fallback");
  });

  test("readPinnedRegistryVersion is lenient", async () => {
    const project = await tempProject();
    projects.push(project);
    const path = join(project.dir, CONFIG_FILE);
    expect(await readPinnedRegistryVersion(path)).toBeUndefined();
    await project.write(CONFIG_FILE, "{");
    expect(await readPinnedRegistryVersion(path)).toBeUndefined();
    await project.write(CONFIG_FILE, JSON.stringify({ registryVersion: 1 }));
    expect(await readPinnedRegistryVersion(path)).toBeUndefined();
    await project.write(CONFIG_FILE, JSON.stringify({ registryVersion: "1.1.0" }));
    expect(await readPinnedRegistryVersion(path)).toBe("1.1.0");
  });

  test("config validation and an index whose cli range excludes this CLI", async () => {
    expect(configProblems({ ...CONFIG, registryVersion: "" })).toContain(
      '"registryVersion" must be a non-empty string (a version such as "1.1.0", or a range)',
    );
    expect(configProblems({ ...CONFIG, registryVersion: "^1.1" })).toEqual([]);
    const files = new Map([["index.json", JSON.stringify({ ...indexOf(sampleItems()), cli: ">=99.0.0" })]]);
    const source = createRegistrySource({ registry: "https://r.test", ref: undefined, cwd: "/", fetch: mockFetch(files, "https://r.test").fetch });
    await expect(source.getIndex()).rejects.toThrow(
      `Registry sinwan-ui 0.1.0 needs sinwan-ui >=99.0.0 (this is ${CLI_VERSION}). Run "bunx sinwan-ui@latest", or pick an older registry with --registry-version.`,
    );
  });
});

function versionedRegistry(versions: Record<string, RegistryItem[]>) {
  const entries = Object.keys(versions).map((version) => ({ version }));
  const versionsFile = JSON.stringify({ name: "sinwan-ui", latest: entries[0]?.version ?? "", versions: entries });
  const others = new Map<string, ReadonlyMap<string, string>>();
  others.set(`${DEFAULT_REGISTRY_ROOT}/main/public/r`, new Map([["versions.json", versionsFile]]));
  for (const [version, items] of Object.entries(versions)) {
    const files = registryFiles(items);
    files.set("index.json", JSON.stringify(indexOf(items, version)));
    others.set(registryVersionUrl(version, DEFAULT_REGISTRY_ROOT), files);
  }
  return mockFetch(new Map(), "https://unused.test", others);
}

async function versionedCli(versions: Record<string, RegistryItem[]>) {
  const project = await tempProject();
  projects.push(project);
  const mock = versionedRegistry(versions);
  const installs = recordInstalls();
  const cli = async (...argv: string[]) => {
    const io = captureIo();
    const code = await run(argv, io, { fetch: mock.fetch, colors: PLAIN_COLORS, isTTY: false, install: installs.install, cwd: project.dir });
    return { code, out: io.out(), err: io.err() };
  };
  return { project, cli, urls: mock.urls };
}

describe("commands on the versioned default registry", () => {
  const v110 = sampleItems().map((entry) => (entry.name === "utils" ? { ...entry, files: [{ ...entry.files[0]!, content: "// 1.1.0\n" }] } : entry));
  const v100 = sampleItems();

  test("init pins the version it used; later commands keep it and report a newer one", async () => {
    const { project, cli } = await versionedCli({ "1.0.0": v100 });
    expect((await cli("init", "--yes")).code).toBe(0);
    expect(JSON.parse(await project.read(CONFIG_FILE)).registryVersion).toBe("1.0.0");

    const newer = await versionedCli({ "1.1.0": v110, "1.0.0": v100 });
    await newer.project.write(CONFIG_FILE, JSON.stringify({ ...CONFIG, registryVersion: "1.0.0" }));
    const list = await newer.cli("list");
    expect(list.out).toContain("sinwan-ui 1.0.0 (https://raw.githubusercontent.com/sinwanjs/sinwan-ui-registry/v1.0.0/public/r)");
    expect(list.out).toContain(
      'Registry 1.1.0 is available (this project uses 1.0.0, from sinwan-ui.json "registryVersion"). Compare with "sinwan-ui diff --registry-version 1.1.0", then set "registryVersion": "1.1.0".',
    );
    await newer.cli("add", "utils");
    expect(await newer.project.read("src/lib/utils.ts")).toBe("export const cn = () => '';\n");
    const diff = await newer.cli("diff", "utils", "--registry-version", "1.1.0");
    expect(diff.code).toBe(1);
    expect(diff.out).toContain("+// 1.1.0");
    expect(diff.out).not.toContain("is available");
    expect((await newer.cli("diff")).out).toContain("Registry 1.1.0 is available");
  });

  test("--registry-version cannot be combined with --registry or --ref; build never resolves a version", async () => {
    const { cli, urls } = await versionedCli({ "1.0.0": v100 });
    for (const extra of [["--registry", "https://x.test"], ["--ref", "main"]]) {
      const result = await cli("list", "--registry-version", "1.0.0", ...extra);
      expect(result.code).toBe(1);
      expect(result.err).toContain("--registry-version applies to the default registry; remove it when using --registry or --ref.");
    }
    await cli("build", "--dry-run");
    expect(urls.some((url) => url.endsWith("versions.json"))).toBe(false);
  });

  test("an unreadable versions.json falls back to the CLI's tag with a warning", async () => {
    const project = await tempProject();
    projects.push(project);
    const io = captureIo();
    await run(["search", "button"], io, { fetch: failingFetch, colors: PLAIN_COLORS, isTTY: false, cwd: project.dir });
    expect(io.err()).toContain(`warning: cannot read ${registryVersionsUrl()}: HTTP 404; using the registry tag v${CLI_VERSION}.`);
  });
});

describe("build writes versions.json", () => {
  test("nextVersions merges, sorts and picks the newest stable as latest", () => {
    const index = { ...indexOf([], "1.2.0"), cli: ">=1.1.0" };
    expect(nextVersions(undefined, index)).toEqual({ name: "sinwan-ui", latest: "1.2.0", versions: [{ version: "1.2.0", cli: ">=1.1.0" }] });
    const previous = { name: "sinwan-ui", latest: "1.1.0", versions: [{ version: "1.2.0", cli: "old" }, { version: "1.1.0" }, { version: "1.3.0-rc.1" }] };
    expect(nextVersions(previous, index)).toEqual({
      name: "sinwan-ui",
      latest: "1.2.0",
      versions: [{ version: "1.3.0-rc.1" }, { version: "1.2.0", cli: ">=1.1.0" }, { version: "1.1.0" }],
    });
    expect(nextVersions({ ...previous, name: "other" }, indexOf([], "0.1.0")).versions).toEqual([{ version: "0.1.0" }]);
    expect(nextVersions(undefined, indexOf([], "2.0.0-rc.1")).latest).toBe("2.0.0-rc.1");
  });

  test("serializeVersions reads the earlier file; the manifest's cli reaches index.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "versions-out-"));
    temps.push(dir);
    await writeLocalRegistry(dir, new Map([["versions.json", JSON.stringify({ name: "sinwan-ui", latest: "1.0.0", versions: [{ version: "1.0.0" }] })]]));
    const content = JSON.parse(await serializeVersions(dir, indexOf([], "1.1.0")));
    expect(content.versions.map((entry: { version: string }) => entry.version)).toEqual(["1.1.0", "1.0.0"]);
    expect(JSON.parse(await serializeVersions(join(dir, "none"), indexOf([], "1.1.0"))).versions).toEqual([{ version: "1.1.0" }]);

    const manifest = {
      name: "acme",
      cli: ">=1.1.0 <2.0.0",
      aliasRoots: { components: "src/components", ui: "src/ui", lib: "src/lib", hooks: "src/hooks" },
      items: [],
    };
    const built = await buildRegistry({
      manifest,
      packageInfo: { version: "1.1.0", ranges: new Map() },
      files: { read: async () => undefined, exists: async () => false },
      source: "registry.json",
    });
    expect(built.index.cli).toBe(">=1.1.0 <2.0.0");
  });
});
