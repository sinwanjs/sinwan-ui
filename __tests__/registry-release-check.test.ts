import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RegistryIndex, RegistryVersions } from "../src/registry/schema";
import { registryVersionsUrl, registryVersionUrl } from "../src/version";
import { registryReleaseCheck } from "../scripts/check-registry";
import { mockFetch } from "./fixtures/cli/helpers";

const ROOT = "https://registry.test/sinwan-ui-registry";

/** A path below `ROOT`, as `mockFetch` serves it. */
function below(url: string): string {
  return url.slice(ROOT.length + 1);
}

function versionsFile(versions: RegistryVersions["versions"]): [string, string] {
  const body: RegistryVersions = { name: "sinwan-ui", latest: versions[0]?.version ?? "", versions };
  return [below(registryVersionsUrl(ROOT)), JSON.stringify(body)];
}

function indexFile(version: string, cli?: string): [string, string] {
  const body: RegistryIndex = { name: "sinwan-ui", version, ...(cli ? { cli } : {}), items: [] };
  return [below(`${registryVersionUrl(version, ROOT)}/index.json`), JSON.stringify(body)];
}

describe("release check: a published registry version must accept the CLI being released", () => {
  test("passes with the newest compatible version, whatever its number", async () => {
    const { fetch } = mockFetch(
      new Map([
        versionsFile([
          { version: "1.3.0", cli: ">=1.2.0 <2.0.0" },
          { version: "1.2.0", cli: ">=1.1.0 <2.0.0" },
          { version: "1.0.0" },
        ]),
        indexFile("1.2.0", ">=1.1.0 <2.0.0"),
      ]),
      ROOT,
    );
    expect(await registryReleaseCheck("1.1.1", fetch, ROOT)).toEqual({ ok: true, version: "1.2.0" });
  });

  test("a registry version without a cli range accepts any CLI", async () => {
    const { fetch } = mockFetch(new Map([versionsFile([{ version: "1.0.0" }]), indexFile("1.0.0")]), ROOT);
    expect(await registryReleaseCheck("1.4.0", fetch, ROOT)).toEqual({ ok: true, version: "1.0.0" });
  });

  test("fails when versions.json cannot be read (no fallback tag for a release)", async () => {
    const { fetch } = mockFetch(new Map(), ROOT);
    const result = await registryReleaseCheck("1.1.0", fetch, ROOT);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem).toContain(registryVersionsUrl(ROOT));
      expect(result.problem).toContain("HTTP 404");
    }
  });

  test("fails when no registry version accepts the CLI", async () => {
    const { fetch } = mockFetch(new Map([versionsFile([{ version: "2.0.0", cli: ">=2.0.0" }])]), ROOT);
    const result = await registryReleaseCheck("1.1.0", fetch, ROOT);
    expect(result).toEqual({
      ok: false,
      problem:
        'No registry version supports sinwan-ui 1.1.0: registry 2.0.0 needs sinwan-ui >=2.0.0 (this is 1.1.0); run "bunx sinwan-ui@latest".',
    });
  });

  test("fails when the chosen version is listed but its tag is not pushed", async () => {
    const { fetch } = mockFetch(new Map([versionsFile([{ version: "1.1.0" }])]), ROOT);
    const result = await registryReleaseCheck("1.1.0", fetch, ROOT);
    expect(result).toEqual({
      ok: false,
      problem: `Registry 1.1.0 is in versions.json, but ${registryVersionUrl("1.1.0", ROOT)}/index.json returned HTTP 404: push the tag v1.1.0 of sinwan-ui-registry.`,
    });
  });

  test("fails when the tag's index.json is not a registry index", async () => {
    const [path] = indexFile("1.1.0");
    const { fetch } = mockFetch(new Map([versionsFile([{ version: "1.1.0" }]), [path, '{"items":"none"}']]), ROOT);
    const result = await registryReleaseCheck("1.1.0", fetch, ROOT);
    expect(result).toEqual({
      ok: false,
      problem: `${registryVersionUrl("1.1.0", ROOT)}/index.json is not a registry index.`,
    });
  });

  test("fails when the tag's index.json is not JSON", async () => {
    const [path] = indexFile("1.1.0");
    const { fetch } = mockFetch(new Map([versionsFile([{ version: "1.1.0" }]), [path, "<html>404</html>"]]), ROOT);
    const result = await registryReleaseCheck("1.1.0", fetch, ROOT);
    expect(result).toEqual({
      ok: false,
      problem: `${registryVersionUrl("1.1.0", ROOT)}/index.json is not a registry index.`,
    });
  });

  test("fails when the tag's index.json rejects the CLI that versions.json accepts", async () => {
    const { fetch } = mockFetch(
      new Map([versionsFile([{ version: "1.1.0", cli: ">=1.0.0" }]), indexFile("1.1.0", ">=1.2.0")]),
      ROOT,
    );
    const result = await registryReleaseCheck("1.1.0", fetch, ROOT);
    expect(result).toEqual({
      ok: false,
      problem: 'Registry 1.1.0 index.json needs sinwan-ui >=1.2.0, but versions.json lists it for this CLI (1.1.0).',
    });
  });

  test("reports a network error on the tag's index.json", async () => {
    const versions = mockFetch(new Map([versionsFile([{ version: "1.1.0" }])]), ROOT);
    const fetch = async (url: string): Promise<Response> => {
      if (url.endsWith("/index.json")) throw new Error("connection reset");
      return versions.fetch(url);
    };
    const result = await registryReleaseCheck("1.1.0", fetch, ROOT);
    expect(result).toEqual({
      ok: false,
      problem: `Cannot read ${registryVersionUrl("1.1.0", ROOT)}/index.json: connection reset.`,
    });
  });
});

describe("release check against a mirror directory (SINWAN_UI_REGISTRY_ROOT)", () => {
  async function mirror(files: Array<[string, string]>): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "sinwan-ui-mirror-"));
    for (const [path, body] of files) {
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, body);
    }
    return root;
  }

  function at(root: string, [url, body]: [string, string]): [string, string] {
    return [url.replace(`${ROOT}/`, ""), body];
  }

  const unused = async (url: string): Promise<Response> => {
    throw new Error(`fetch called for ${url}`);
  };

  test("reads versions.json and the tag's index.json from the directory", async () => {
    const root = await mirror([
      at(ROOT, versionsFile([{ version: "1.1.1", cli: ">=1.1.0 <2.0.0" }])),
      at(ROOT, indexFile("1.1.1", ">=1.1.0 <2.0.0")),
    ]);
    try {
      expect(await registryReleaseCheck("1.1.0", unused, root)).toEqual({ ok: true, version: "1.1.1" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("a version without its directory is reported like an unpushed tag", async () => {
    const root = await mirror([at(ROOT, versionsFile([{ version: "1.1.1" }]))]);
    try {
      const result = await registryReleaseCheck("1.1.0", unused, root);
      expect(result).toEqual({
        ok: false,
        problem: `Registry 1.1.1 is in versions.json, but ${registryVersionUrl("1.1.1", root)}/index.json does not exist: push the tag v1.1.1 of sinwan-ui-registry.`,
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
