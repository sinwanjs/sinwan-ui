import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PackageManager } from "./config";
import { CliError, errorMessage } from "./errors";
import { isRecord, pathExists } from "./fs-utils";

export interface InstallResult {
  exitCode: number;
  /** Captured stdout and stderr when run quietly; empty otherwise. */
  output: string;
}

/** Runs `command` in `cwd`. `quiet` captures its output (behind a spinner) instead of inheriting stdio. */
export type InstallRunner = (command: readonly string[], cwd: string, quiet: boolean) => Promise<InstallResult>;

const ADD_COMMANDS: Record<PackageManager, readonly string[]> = {
  bun: ["bun", "add"],
  npm: ["npm", "install"],
  pnpm: ["pnpm", "add"],
  yarn: ["yarn", "add"],
};

export function installCommand(packageManager: PackageManager, packages: readonly string[], dev = false): string[] {
  return [...ADD_COMMANDS[packageManager], ...(dev ? ["-D"] : []), ...packages];
}

/** `echarts@^6.1.0` → `echarts`, `@floating-ui/dom@^1.8.0` → `@floating-ui/dom`. */
export function packageName(specifier: string): string {
  const versionAt = specifier.indexOf("@", specifier.startsWith("@") ? 1 : 0);
  return versionAt > 0 ? specifier.slice(0, versionAt) : specifier;
}

/** Names declared in the project's `dependencies` and `devDependencies`, or `null` without a `package.json`. */
export async function readProjectDependencies(projectDir: string): Promise<Set<string> | null> {
  const declared = await readDeclaredPackages(projectDir);
  return declared === null ? null : new Set(declared.keys());
}

/** A package the project declares: its range and the `package.json` field it is in. */
export interface DeclaredPackage {
  range: string;
  dev: boolean;
}

/** `dependencies` and `devDependencies` of the project's `package.json` (dependencies win), or `null` without one. */
export async function readDeclaredPackages(projectDir: string): Promise<Map<string, DeclaredPackage> | null> {
  const path = join(projectDir, "package.json");
  if (!(await pathExists(path))) return null;
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new CliError(`Cannot parse ${path}: ${errorMessage(error)}`);
  }
  const declared = new Map<string, DeclaredPackage>();
  if (!isRecord(manifest)) return declared;
  for (const [field, dev] of [[manifest.dependencies, false], [manifest.devDependencies, true]] as const) {
    if (!isRecord(field)) continue;
    for (const [name, range] of Object.entries(field)) {
      if (!declared.has(name)) declared.set(name, { range: typeof range === "string" ? range : "", dev });
    }
  }
  return declared;
}

/** The range part of `name@range` (`""` without one). */
export function specifierRange(specifier: string): string {
  return specifier.slice(packageName(specifier).length + 1);
}

/** `version` of `node_modules/<name>/package.json`, or `null` when it is not installed there. */
export async function installedVersion(projectDir: string, name: string): Promise<string | null> {
  const path = join(projectDir, "node_modules", name, "package.json");
  if (!(await pathExists(path))) return null;
  try {
    const manifest: unknown = JSON.parse(await readFile(path, "utf8"));
    return isRecord(manifest) && typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

/** The lowest version a declared range allows (`^1.2` → `1.2.0`), or `null` for ranges it cannot read (`latest`, `workspace:*`, URLs). */
export function rangeFloor(range: string): string | null {
  const match = /^\s*(?:[\^~]|>=|=)?\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(-[0-9A-Za-z.-]+)?\s*(?:$|\s|<)/.exec(range);
  if (!match) return null;
  return `${match[1]}.${match[2] ?? "0"}.${match[3] ?? "0"}${match[4] ?? ""}`;
}

/** The part of a version a caret range keeps: the major (`2`), the minor on 0.x (`0.9`), all of 0.0.x. */
function compatibilityKey(version: string): string {
  const [major = "", minor = "", patch = ""] = version.split("-")[0]?.split(".") ?? [];
  if (major !== "0") return major;
  return minor !== "0" ? `0.${minor}` : `0.0.${patch}`;
}

/**
 * Whether the declared package must be upgraded to satisfy `required`: the installed version
 * (`node_modules`) decides when there is one; otherwise only a declared range that cannot reach
 * `required` (another major, or another minor on 0.x) is upgraded. Unreadable ranges never are.
 */
export async function needsUpgrade(
  projectDir: string,
  name: string,
  declared: DeclaredPackage,
  required: string,
): Promise<boolean> {
  const installed = await installedVersion(projectDir, name);
  if (installed !== null) return !Bun.semver.satisfies(installed, required);
  const floor = rangeFloor(declared.range);
  const wanted = rangeFloor(required);
  if (floor === null || wanted === null || Bun.semver.satisfies(floor, required)) return false;
  return compatibilityKey(floor) !== compatibilityKey(wanted);
}

export interface PackageUpgrade {
  name: string;
  from: string;
  to: string;
  /** Items that require `to`. */
  requiredBy: string[];
  dev: boolean;
}

export interface PackagePlan {
  /** Specifiers to install as dependencies (new packages and upgrades declared there). */
  packages: string[];
  /** Specifiers to install as devDependencies. */
  devPackages: string[];
  upgrades: PackageUpgrade[];
}

/** A requirement `specifier` of `item`; `dev` for an item's `devDependencies`. */
export interface PackageRequirement {
  specifier: string;
  item: string;
  dev: boolean;
}

/**
 * Decides what to install: packages the project does not declare (deduplicated by name, first
 * requirement wins), and declared packages whose current version does not satisfy a required range
 * (upgraded in the field they are declared in). Versions that cannot be read are left alone.
 */
export async function planPackages(
  projectDir: string,
  requirements: readonly PackageRequirement[],
  declared: ReadonlyMap<string, DeclaredPackage> | null,
): Promise<PackagePlan> {
  const plan: PackagePlan = { packages: [], devPackages: [], upgrades: [] };
  const planned = new Set<string>();
  const upgrades = new Map<string, PackageUpgrade>();
  for (const { specifier, item, dev } of requirements) {
    const name = packageName(specifier);
    const own = declared?.get(name);
    if (!own) {
      if (planned.has(name)) continue;
      planned.add(name);
      (dev ? plan.devPackages : plan.packages).push(specifier);
      continue;
    }
    const range = specifierRange(specifier);
    const upgrade = upgrades.get(name);
    if (upgrade) {
      if (upgrade.to === range && !upgrade.requiredBy.includes(item)) upgrade.requiredBy.push(item);
      continue;
    }
    if (range === "" || !(await needsUpgrade(projectDir, name, own, range))) continue;
    upgrades.set(name, { name, from: own.range, to: range, requiredBy: [item], dev: own.dev });
  }
  for (const upgrade of upgrades.values()) {
    plan.upgrades.push(upgrade);
    (upgrade.dev ? plan.devPackages : plan.packages).push(`${upgrade.name}@${upgrade.to}`);
  }
  return plan;
}

/** An unmet, non-optional peer dependency of an installed package. */
export interface PeerProblem {
  dependent: string;
  dependentVersion: string;
  peer: string;
  range: string;
  /** The peer's installed version, or `null` when it is not installed. */
  found: string | null;
}

/** Unmet peer dependencies of the installed `names` (read from `node_modules`). */
export async function peerProblems(projectDir: string, names: readonly string[]): Promise<PeerProblem[]> {
  const problems: PeerProblem[] = [];
  for (const name of new Set(names)) {
    const path = join(projectDir, "node_modules", name, "package.json");
    if (!(await pathExists(path))) continue;
    let manifest: unknown;
    try {
      manifest = JSON.parse(await readFile(path, "utf8"));
    } catch {
      continue;
    }
    if (!isRecord(manifest) || !isRecord(manifest.peerDependencies)) continue;
    const meta = isRecord(manifest.peerDependenciesMeta) ? manifest.peerDependenciesMeta : {};
    const version = typeof manifest.version === "string" ? manifest.version : "?";
    for (const [peer, range] of Object.entries(manifest.peerDependencies)) {
      if (typeof range !== "string") continue;
      const peerMeta = meta[peer];
      if (isRecord(peerMeta) && peerMeta.optional === true) continue;
      const found = await installedVersion(projectDir, peer);
      if (found !== null && Bun.semver.satisfies(found, range)) continue;
      problems.push({ dependent: name, dependentVersion: version, peer, range, found });
    }
  }
  return problems;
}

export const runInstallCommand: InstallRunner = async (command, cwd, quiet) => {
  if (!quiet) {
    const child = Bun.spawn([...command], { cwd, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
    return { exitCode: await child.exited, output: "" };
  }
  const child = Bun.spawn([...command], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, output: `${stdout}${stderr}` };
};
