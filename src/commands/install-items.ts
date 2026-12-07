import { mkdir, writeFile } from "node:fs/promises";
import { dirname, relative } from "node:path";
import type { SinwanUiConfig } from "../config";
import { mergeCssVars } from "../css-vars";
import { CliError, errorMessage } from "../errors";
import { readTextIfExists, resolveInside } from "../fs-utils";
import {
  installCommand,
  type InstallResult,
  packageName,
  type PackageRequirement,
  type PackageUpgrade,
  peerProblems,
  planPackages,
  readDeclaredPackages,
} from "../install";
import type { ProjectPaths } from "../project-paths";
import type { ResolvedItem } from "../resolve";
import { type InstallTargets, planFiles, type PlannedFile, writePlannedFiles } from "../write-files";
import type { CommandContext } from "./context";
import { fetchResolvedItems } from "./items";
import { usesSpinner, withProgress } from "./progress";

export interface InstallPlan {
  /** Items with dependencies first. */
  items: ResolvedItem[];
  targets: InstallTargets;
  files: PlannedFile[];
  /** npm specifiers to install: packages the project does not declare yet, and upgrades. */
  packages: string[];
  devPackages: string[];
  /** Declared packages whose version does not satisfy an item's range. */
  upgrades: PackageUpgrade[];
  /** Every package the items and the command require (`init` adds sinwan-ui-core); their peers are checked after installing. */
  required: string[];
}

/** `--path <dir>` (project-relative) or the `ui` alias directory. */
export function installTargets(context: CommandContext, paths: ProjectPaths): InstallTargets {
  const option = context.options.path;
  if (option === undefined) return { paths, uiDir: paths.dirs.ui };
  const uiDir = resolveInside(paths.projectDir, option, true);
  if (uiDir === null) throw new CliError(`--path must be a relative directory inside the project (got "${option}").`);
  return { paths, uiDir };
}

/**
 * Resolves `inputs` with their transitive registry dependencies, then fetches, validates, rewrites
 * and plans every file. Nothing is written.
 */
export async function planInstall(
  context: CommandContext,
  config: SinwanUiConfig,
  paths: ProjectPaths,
  inputs: readonly string[],
  extraPackages: readonly string[] = [],
): Promise<InstallPlan> {
  const targets = installTargets(context, paths);
  const items = await fetchResolvedItems(context, config, inputs);
  const requirements: PackageRequirement[] = [
    ...extraPackages.map((specifier) => ({ specifier, item: "sinwan-ui", dev: false })),
    ...items.flatMap(({ item }) => item.dependencies.map((specifier) => ({ specifier, item: item.name, dev: false }))),
    ...items.flatMap(({ item }) => item.devDependencies.map((specifier) => ({ specifier, item: item.name, dev: true }))),
  ];
  const packages = await planPackages(context.projectDir, requirements, await readDeclaredPackages(context.projectDir));
  const files = await planFiles(
    items.map(({ item }) => item),
    targets,
    config,
  );
  assertThemeFile(files, items, targets.paths.css, context.projectDir);
  const required = [...new Set(requirements.map((requirement) => packageName(requirement.specifier)))];
  return { items, targets, files, ...packages, required };
}

/** First line with words in the stylesheet's leading comment (`sinwan-ui — global stylesheet`), or `null`. */
export function themeMarker(css: string): string | null {
  const comment = /^\s*\/\*([\s\S]*?)\*\//.exec(css)?.[1];
  if (comment === undefined) return null;
  for (const line of comment.split("\n")) {
    const text = line.replace(/^[\s*]+/, "").trim();
    if (/[A-Za-z]{3}/.test(text)) return text;
  }
  return null;
}

/**
 * The theme needs a file of its own: refuses (before anything is written) when `tailwind.css`
 * is an existing stylesheet that differs from the registry theme and does not carry the theme's
 * header — the app's own stylesheet, which `init` would otherwise skip or, with `--overwrite`, replace.
 */
function assertThemeFile(files: readonly PlannedFile[], items: readonly ResolvedItem[], css: string, projectDir: string): void {
  const theme = files.find((file) => file.target === css);
  if (!theme || theme.status !== "conflict" || theme.local === null) return;
  const isStyle = items.some(({ item }) => item.files.some((file) => file.type === "registry:style"));
  const marker = themeMarker(theme.content);
  if (!isStyle || marker === null || theme.local.includes(marker)) return;
  const shown = relative(projectDir, css);
  throw new CliError(
    `${shown} is the app's own stylesheet, not the sinwan-ui theme; the theme needs a file of its own. ` +
      `Set "tailwind": { "css": "src/styles/global.css" } in sinwan-ui.json and run "sinwan-ui init" again.`,
  );
}

export async function applyFiles(context: CommandContext, plan: InstallPlan): Promise<void> {
  const { io, options } = context;
  io.stdout(`${context.deps.colors.heading("Items:")} ${plan.items.map(({ item }) => item.name).join(", ")}\n`);
  await writePlannedFiles(plan.files, {
    overwrite: options.overwrite,
    interactive: context.interactive,
    dryRun: options.dryRun,
    prompts: context.deps.prompts,
    colors: context.deps.colors,
    io,
  });
}

/** Merges every item's `cssVars` into `tailwind.css`; existing values change only with `--overwrite`. */
export async function applyCssVars(context: CommandContext, plan: InstallPlan): Promise<void> {
  const { io, options, projectDir } = context;
  const { colors } = context.deps;
  const scopes = plan.items.flatMap(({ item }) => (item.cssVars ? [item.cssVars] : []));
  if (scopes.length === 0) return;
  const { css } = plan.targets.paths;
  const display = relative(projectDir, css);
  const planned = plan.files.find((file) => file.target === css);
  const current = (await readTextIfExists(css)) ?? planned?.content ?? "";
  let content = current;
  let added = 0;
  let updated = 0;
  for (const cssVars of scopes) {
    const result = mergeCssVars(content, cssVars, options.overwrite);
    content = result.content;
    added += result.added;
    updated += result.updated;
  }
  if (content === current) {
    io.stdout(`${colors.dim(`CSS variables already in ${display}.`)}\n`);
    return;
  }
  const summary = `${added} added, ${updated} updated`;
  if (options.dryRun) {
    io.stdout(`Would update CSS variables in ${display} (${summary})\n`);
    return;
  }
  await mkdir(dirname(css), { recursive: true });
  await writeFile(css, content);
  io.stdout(`${colors.success("Updated")} CSS variables in ${display} (${summary})\n`);
}

async function runInstall(context: CommandContext, command: readonly string[], count: number): Promise<void> {
  const { io, options, projectDir } = context;
  const display = command.join(" ");
  if (options.dryRun) {
    io.stdout(`Would run: ${display}\n`);
    return;
  }
  const quiet = usesSpinner(context);
  if (!quiet) io.stdout(`Running: ${display}\n`);
  const install = async (): Promise<void> => {
    let result: InstallResult;
    try {
      result = await context.deps.install(command, projectDir, quiet);
    } catch (error) {
      throw new CliError(`Cannot run "${display}": ${errorMessage(error)}`);
    }
    if (result.exitCode !== 0) {
      const output = result.output.trim();
      throw new CliError(
        `"${display}" exited with code ${result.exitCode}; install the packages manually.${output ? `\n${output}` : ""}`,
      );
    }
  };
  await withProgress(context, `Running ${display}`, install, () => `Installed ${count} packages`);
}

/**
 * Installs the plan's npm packages (missing ones and upgrades): one command for dependencies, one
 * for devDependencies. Then warns about unmet peer dependencies of the items' packages.
 */
export async function installPackages(
  context: CommandContext,
  config: SinwanUiConfig,
  plan: InstallPlan,
): Promise<void> {
  const { io } = context;
  for (const upgrade of plan.upgrades) {
    io.stdout(`Upgrading ${upgrade.name} ${upgrade.from} → ${upgrade.to} (required by ${upgrade.requiredBy.join(", ")})\n`);
  }
  if (plan.packages.length === 0 && plan.devPackages.length === 0) {
    io.stdout("No new npm packages to install.\n");
  }
  if (plan.packages.length > 0) {
    await runInstall(context, installCommand(config.packageManager, plan.packages), plan.packages.length);
  }
  if (plan.devPackages.length > 0) {
    await runInstall(context, installCommand(config.packageManager, plan.devPackages, true), plan.devPackages.length);
  }
  if (!context.options.dryRun) await warnAboutPeers(context, config, plan);
}

/** Unmet peer dependencies of the packages the plan requires (the package manager may only warn, or not at all). */
async function warnAboutPeers(context: CommandContext, config: SinwanUiConfig, plan: InstallPlan): Promise<void> {
  const warning = context.deps.colors.warn("warning:");
  for (const problem of await peerProblems(context.projectDir, plan.required)) {
    const wanted = `${problem.peer}@${problem.range}`;
    const found = problem.found === null ? "not installed" : `found ${problem.found}`;
    const command = installCommand(config.packageManager, [wanted])
      .map((part) => (/\s/.test(part) ? `"${part}"` : part))
      .join(" ");
    context.io.stderr(
      `${warning} ${problem.dependent} ${problem.dependentVersion} needs ${problem.peer}@"${problem.range}" (${found}). Run: ${command}\n`,
    );
  }
}

/** Prints the `docs` note of every item in the plan (after the files and packages). */
export function printItemDocs(context: CommandContext, plan: InstallPlan): void {
  for (const { item } of plan.items) {
    if (item.docs) context.io.stdout(`${context.deps.colors.heading(`${item.name}:`)} ${item.docs}\n`);
  }
}
