import { readFile } from "node:fs/promises";
import { CliError, errorMessage } from "./errors";
import { isRecord } from "./fs-utils";
import { isRegistryVersions, type RegistryVersionEntry, type RegistryVersions } from "./registry/schema";
import type { FetchLike } from "./registry-source";
import { CLI_VERSION, DEFAULT_REGISTRY_REF, defaultRegistryUrl, registryRoot, registryVersionsUrl, registryVersionUrl } from "./version";

/** How the default registry's version was chosen. */
export type RegistryVersionSource = "option" | "config" | "latest" | "fallback";

export interface RegistryChoice {
  /** The registry version used, or `null` for the fallback tag (`v<CLI version>`). */
  version: string | null;
  /** The registry build to read: `<root>/v<version>/public/r`. */
  location: string;
  source: RegistryVersionSource;
  /** A newer version this CLI can install, when the version is pinned below it. */
  newer?: string;
  /** Set for the fallback: why `versions.json` could not be used. */
  warning?: string;
}

export interface RegistryVersionOptions {
  /** `--registry-version`: a version (`1.1.0`, `v1.1.0`) or a range (`^1.1`). */
  requested: string | undefined;
  /** `sinwan-ui.json` `registryVersion`. */
  pinned: string | undefined;
  fetch: FetchLike;
  /** The registry root (`$SINWAN_UI_REGISTRY_ROOT` or GitHub); defaults to `registryRoot()`. */
  root?: string;
  /** This CLI's version; defaults to the package version. */
  cliVersion?: string;
  /** Fail when `versions.json` cannot be read instead of falling back (release checks). */
  strict?: boolean;
}

const EXACT_VERSION = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** `v1.1.0` → `1.1.0`; ranges are returned unchanged. */
export function normalizeVersionSpec(spec: string): string {
  const trimmed = spec.trim();
  return EXACT_VERSION.test(trimmed) ? trimmed.replace(/^v/, "") : trimmed;
}

function isPrerelease(version: string): boolean {
  return version.includes("-");
}

/** Whether `cliVersion` may install `entry` (any CLI when the entry declares no range). */
export function supportsCli(entry: RegistryVersionEntry, cliVersion: string): boolean {
  return entry.cli === undefined || Bun.semver.satisfies(cliVersion, entry.cli);
}

/** Versions newest first (semver order). */
export function sortVersions(entries: readonly RegistryVersionEntry[]): RegistryVersionEntry[] {
  return [...entries].sort((a, b) => Bun.semver.order(b.version, a.version));
}

/** The newest stable version this CLI supports (a prerelease only when nothing stable is). */
export function newestSupported(versions: RegistryVersions, cliVersion: string): RegistryVersionEntry | undefined {
  const supported = sortVersions(versions.versions).filter((entry) => supportsCli(entry, cliVersion));
  return supported.find((entry) => !isPrerelease(entry.version)) ?? supported[0];
}

function cliUpdateHint(entry: RegistryVersionEntry, cliVersion: string): string {
  return `registry ${entry.version} needs sinwan-ui ${entry.cli ?? "*"} (this is ${cliVersion}); run "bunx sinwan-ui@latest"`;
}

async function readVersions(url: string, fetch: FetchLike): Promise<RegistryVersions> {
  let text: string;
  if (/^https?:\/\//i.test(url)) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
  } else {
    text = await readFile(url, "utf8");
  }
  const value: unknown = JSON.parse(text);
  if (!isRegistryVersions(value)) throw new Error("not a registry versions file");
  return value;
}

function pick(versions: RegistryVersions, spec: string, cliVersion: string, from: string): RegistryVersionEntry {
  const matching = sortVersions(versions.versions).filter((entry) => Bun.semver.satisfies(entry.version, spec));
  if (matching.length === 0) {
    const available = sortVersions(versions.versions)
      .map((entry) => entry.version)
      .join(", ");
    throw new CliError(`No registry version matches "${spec}" (${from}). Available: ${available || "none"}.`);
  }
  const supported = matching.find((entry) => supportsCli(entry, cliVersion));
  const [newestMatch] = matching;
  if (!supported) {
    throw new CliError(`Cannot use registry ${spec} (${from}): ${newestMatch ? cliUpdateHint(newestMatch, cliVersion) : ""}.`);
  }
  return supported;
}

/**
 * Chooses the default registry's version: `--registry-version`, else `sinwan-ui.json`
 * `registryVersion`, else the newest version this CLI supports, all from the registry's
 * `versions.json`. When that file cannot be read, an exact requested version is used as is,
 * and without one the tag matching this CLI (`v<CLI version>`) is used with a warning.
 */
export async function resolveRegistryVersion(options: RegistryVersionOptions): Promise<RegistryChoice> {
  const root = options.root ?? registryRoot();
  const cliVersion = options.cliVersion ?? CLI_VERSION;
  const requested = options.requested?.trim() ? normalizeVersionSpec(options.requested) : undefined;
  const pinned = options.pinned?.trim() ? normalizeVersionSpec(options.pinned) : undefined;
  const spec = requested ?? pinned;
  const source: RegistryVersionSource = requested ? "option" : pinned ? "config" : "latest";
  const from = requested ? "--registry-version" : 'sinwan-ui.json "registryVersion"';
  const url = registryVersionsUrl(root);

  let versions: RegistryVersions;
  try {
    versions = await readVersions(url, options.fetch);
  } catch (error) {
    if (options.strict) throw new CliError(`Cannot read ${url}: ${errorMessage(error)}.`);
    const reason = `cannot read ${url}: ${errorMessage(error)}`;
    if (spec !== undefined && EXACT_VERSION.test(spec)) {
      return { version: spec, location: registryVersionUrl(spec, root), source };
    }
    if (spec !== undefined) throw new CliError(`Cannot resolve registry version "${spec}" (${from}): ${reason}.`);
    return {
      version: null,
      location: defaultRegistryUrl(DEFAULT_REGISTRY_REF, root),
      source: "fallback",
      warning: `${reason}; using the registry tag ${DEFAULT_REGISTRY_REF}.`,
    };
  }

  if (spec !== undefined) {
    const chosen = pick(versions, spec, cliVersion, from);
    const newest = newestSupported(versions, cliVersion);
    const newer =
      source === "config" && newest && Bun.semver.order(newest.version, chosen.version) > 0 ? newest.version : undefined;
    return { version: chosen.version, location: registryVersionUrl(chosen.version, root), source, ...(newer ? { newer } : {}) };
  }
  const newest = newestSupported(versions, cliVersion);
  if (!newest) {
    const [latest] = sortVersions(versions.versions);
    throw new CliError(
      latest
        ? `No registry version supports sinwan-ui ${cliVersion}: ${cliUpdateHint(latest, cliVersion)}.`
        : `${url} lists no registry versions.`,
    );
  }
  return { version: newest.version, location: registryVersionUrl(newest.version, root), source };
}

/** `registryVersion` of the project's `sinwan-ui.json`, read leniently (the command reports an invalid file itself). */
export async function readPinnedRegistryVersion(configPath: string): Promise<string | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(configPath, "utf8"));
    return isRecord(value) && typeof value.registryVersion === "string" ? value.registryVersion : undefined;
  } catch {
    return undefined;
  }
}
