/**
 * Release check for the CLI: the default registry must publish a version this
 * CLI installs. The registry is versioned on its own, so a CLI release does
 * not need a registry tag with its own number; it needs `versions.json` to
 * offer a compatible version (the one `sinwan-ui init` would pin) whose tag is
 * pushed and whose `index.json` agrees.
 */

import { errorMessage } from "../src/errors";
import { isRegistryIndex } from "../src/registry/schema";
import type { FetchLike } from "../src/registry-source";
import { resolveRegistryVersion } from "../src/registry-version";
import { registryRoot } from "../src/version";

/** The registry version a CLI release would install, or why it cannot be released. */
export type RegistryReleaseCheck = { ok: true; version: string } | { ok: false; problem: string };

/** Checks that `cliVersion` resolves to a published, compatible registry version under `root`. */
export async function registryReleaseCheck(
  cliVersion: string,
  fetch: FetchLike,
  root: string = registryRoot(),
): Promise<RegistryReleaseCheck> {
  let version: string;
  let location: string;
  try {
    const choice = await resolveRegistryVersion({
      requested: undefined,
      pinned: undefined,
      fetch,
      root,
      cliVersion,
      strict: true,
    });
    if (choice.version === null) return { ok: false, problem: choice.warning ?? "No registry version." };
    version = choice.version;
    location = choice.location;
  } catch (error) {
    return { ok: false, problem: errorMessage(error) };
  }

  const url = `${location}/index.json`;
  const read = await readIndexText(url, fetch);
  if ("missing" in read) {
    return {
      ok: false,
      problem: `Registry ${version} is in versions.json, but ${url} ${read.missing}: push the tag v${version} of sinwan-ui-registry.`,
    };
  }
  if ("problem" in read) return { ok: false, problem: read.problem };
  let index: unknown;
  try {
    index = JSON.parse(read.text);
  } catch {
    index = undefined;
  }
  if (!isRegistryIndex(index)) return { ok: false, problem: `${url} is not a registry index.` };
  if (index.cli !== undefined && !Bun.semver.satisfies(cliVersion, index.cli)) {
    return {
      ok: false,
      problem: `Registry ${version} index.json needs sinwan-ui ${index.cli}, but versions.json lists it for this CLI (${cliVersion}).`,
    };
  }
  return { ok: true, version };
}

/**
 * Reads `index.json` over http(s) with `fetch`, or from disk when the registry root is a
 * directory (`SINWAN_UI_REGISTRY_ROOT` mirror): its text, why it is missing, or a read error.
 */
async function readIndexText(
  url: string,
  fetch: FetchLike,
): Promise<{ text: string } | { missing: string } | { problem: string }> {
  if (!/^https?:\/\//i.test(url)) {
    const file = Bun.file(url);
    if (!(await file.exists())) return { missing: "does not exist" };
    return { text: await file.text() };
  }
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    return { problem: `Cannot read ${url}: ${errorMessage(error)}.` };
  }
  if (!response.ok) return { missing: `returned HTTP ${response.status}` };
  return { text: await response.text() };
}
