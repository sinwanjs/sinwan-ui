# Changelog

All notable changes to **sinwan-ui** are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/) and sinwan-ui adheres to [Semantic Versioning](https://semver.org/).

## [1.1.0] — Registry Versions, Version-Aware Installs, Agent Docs

### Changed

- **The registry is versioned on its own.** sinwan-ui-registry no longer shares the CLI's version number: its releases are listed in `main/public/r/versions.json` (each with the CLI range that can install it), and version `X` is read from tag `vX`. Registry commands pick the version from `--registry-version <version-or-range>` (new), else `sinwan-ui.json` `"registryVersion"` (new; `init` writes the version it used), else the newest version this CLI supports. Offline, an exact version is used as is and no version falls back to the tag of the CLI's own version with a warning. `list` and `diff` say when a newer supported version exists than the project's pin. 1.0.0 always read tag `v<CLI version>`.
- **`index.json` may declare `"cli"`** (a semver range): a CLI outside it stops with a hint to update or to pick an older registry version.
- `--ref` reads the default registry at a Git ref instead of a released version; `--registry-version` cannot be combined with `--ref` or `--registry`.
- **A CLI release no longer needs a registry tag with its own number.** The release workflow runs `bun run check:registry` (new): the registry's `versions.json` must offer a version this CLI installs, its tag must be pushed, and its `index.json` must accept the CLI. It honours `SINWAN_UI_REGISTRY_ROOT`, so a mirror directory can be checked before pushing. `resolveRegistryVersion` takes `strict: true` for this check, which fails instead of falling back when `versions.json` cannot be read.

### Added

- **`SINWAN_UI_REGISTRY_ROOT`**: a mirror of the default registry's refs (a URL or a directory laid out as `<root>/main/public/r/versions.json`, `<root>/v<version>/public/r`).
- **`build` writes `versions.json`** next to `index.json` (earlier entries kept, this version added or replaced, newest first, `latest` = newest stable) and copies the manifest's optional `cli` range to `index.json` and `versions.json`.
- **Agent docs, shipped in the package (`agents/`)**: plain-text docs for coding agents, one per task — `llms.txt` (rules and an index), `cli`, `config`, `init`, `add`, `javascript`, `registries`, `browse`, `diff`, `build`; every example is a tested shell session. The CLI usually runs through `bunx`, so `sinwan-ui --help` ends with the docs URL for its version and `dist/cli.js` names them on its second line. `bun run check:agents` (CI, release, tests, `prepublishOnly`) checks that every source file belongs to a doc and that every command and option is documented.

### Fixed (found while writing the agent docs)

- **`init` installed `sinwan-ui-core@^1.0.0`**, while the components need 2.x, and **`add` never upgraded a declared package**: `init` installs `^2.0.0`; `add`/`init` upgrade a declared package whose version (installed in `node_modules`, else the declared range when it cannot reach the required one) does not satisfy an item's range (`Upgrading … → … (required by …)`, in the field it is declared in), and warn about unmet non-optional peer dependencies of every package they require (for `init`, `sinwan-ui-core` too) with the command to run.
- **Copies missing a newer file of their item were not "installed"** (every item gained an `llms.<item>.txt` doc), so `list` dropped their ✓ and `diff` reported everything as matching: an item is installed when any of its files exists, and `diff` lists missing files as `(missing)`.
- **A theme path pointing at the app's own stylesheet**: `init` skipped the theme, asked to import the file into itself and said "Done."; `--overwrite` replaced the stylesheet. It now stops before writing anything (an existing file without the theme's header comment is the app's), and a theme that is itself an entry stylesheet gets a "make sure the app imports it" hint.
- **The Vite alias was always `"@"` → `./src`**: it now follows the tsconfig `paths` of each alias prefix in `sinwan-ui.json` (`"@/*": ["./app/*"]` → `./app`; custom prefixes such as `~` get their own entry).
- **Item `docs` notes were never printed**: `add` and `init` print them last (`<item>: <note>`).
- **`build` accepted item names `add` refuses** (a leading `-`): both use `^[a-z0-9][a-z0-9-]*$`.

## [1.0.0]

`sinwan-ui` is now only the CLI of the sinwan-ui component registry, like the `shadcn` package. Components are no longer installed from npm: they are copied into your app from [`sinwan-ui-registry`](https://github.com/sinwanjs/sinwan-ui-registry), and their headless behaviour comes from the new [`sinwan-ui-core`](https://www.npmjs.com/package/sinwan-ui-core) package.

### Added

- **`sinwan-ui` CLI** (`bunx sinwan-ui`), with no runtime dependencies (`dist/cli.js`, runtime built-ins only):
  - `init`: creates `sinwan-ui.json`, makes sure the `@/*` alias resolves through tsconfig/jsconfig `paths` (and adds the `@` entry to `resolve.alias` in `vite.config.*`, asking first in a terminal, or prints the snippet when the config cannot be edited safely), installs `sinwan-ui-core`, writes `utils` and the theme and links the theme into your entry stylesheet.
  - `add [items...]`: names, `@namespace/name`, URLs or local JSON files, with registry dependencies; `--all`, `--path`, `--overwrite`, `--dry-run`, and an interactive picker without items. Imports are rewritten to your configured aliases, and only the npm packages the copied files import are installed.
  - `list`, `search <query>`, `view <items...>`, and `diff [item]` (installed items that differ upstream, or a unified diff for one item).
  - `build [registry.json]`: builds `public/r/*.json` and `index.json` for your own registry, detecting npm and registry dependencies from imports.
- **JavaScript projects**: with `"tsx": false` (picked automatically for projects with only a `jsconfig.json`), copied files become `.jsx`/`.js` with the JSX and Sinwan compiler comments kept. A conversion is written only if it compiles to the same code as the TypeScript source (adjacent text children stay separate nodes).
- **Namespaced registries** through `registries` in `sinwan-ui.json`.

### Removed

- **Every component, primitive and helper export** (`sinwan-ui`, `sinwan-ui/<component>`, `sinwan-ui/styles.css`, …) and the runtime dependencies. Migrate:
  - Run `bunx sinwan-ui init`, then `bunx sinwan-ui add <items...>` for the components you use, and import them from your alias (e.g. `import { Button } from "@/components/ui/button"`).
  - Primitives (`Presence`, `UiPortal`, overlays, floating, dismiss, menu-sub, `Slot`, `ThemeProvider`, `DirectionProvider`) now come from `sinwan-ui-core/<module>`.
  - Toasts are the `sonner` item; the stylesheet is the `style` item that `init` adds.
