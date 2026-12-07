import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };

export const CLI_VERSION: string = packageJson.version;

/** The tag used when the registry's `versions.json` cannot be read: the one matching this CLI. */
export const DEFAULT_REGISTRY_REF = `v${CLI_VERSION}`;

/** The agent docs of this CLI version (`agents/llms.txt`, shipped in the package). */
export const AGENT_DOCS_URL = `https://unpkg.com/sinwan-ui@${CLI_VERSION}/agents/llms.txt`;

/** Root of the default registry's Git refs: `<root>/<ref>/public/r`. */
export const DEFAULT_REGISTRY_ROOT = "https://raw.githubusercontent.com/sinwanjs/sinwan-ui-registry";

/** Environment variable that replaces `DEFAULT_REGISTRY_ROOT` (a URL or a directory laid out the same way, for mirrors). */
export const REGISTRY_ROOT_ENV = "SINWAN_UI_REGISTRY_ROOT";

/** The ref whose `public/r/versions.json` lists the released registry versions. */
export const VERSIONS_REF = "main";

export const VERSIONS_FILE = "versions.json";

/** `$SINWAN_UI_REGISTRY_ROOT` (trailing slashes removed) or `DEFAULT_REGISTRY_ROOT`. */
export function registryRoot(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const custom = env[REGISTRY_ROOT_ENV]?.trim();
  return custom ? custom.replace(/\/+$/, "") : DEFAULT_REGISTRY_ROOT;
}

function joinRoot(root: string, ...parts: string[]): string {
  return /^https?:\/\//i.test(root) ? [root, ...parts].join("/") : join(root, ...parts);
}

/** The registry build (`index.json`, `<name>.json`) at a Git ref of the default registry. */
export function defaultRegistryUrl(ref: string, root: string = registryRoot()): string {
  return joinRoot(root, ref, "public", "r");
}

/** The build of a released registry version (tag `v<version>`). */
export function registryVersionUrl(version: string, root: string = registryRoot()): string {
  return defaultRegistryUrl(`v${version}`, root);
}

/** Where the default registry lists its released versions. */
export function registryVersionsUrl(root: string = registryRoot()): string {
  return joinRoot(defaultRegistryUrl(VERSIONS_REF, root), VERSIONS_FILE);
}
