/** `bun run check:registry`: exits 1 unless the default registry publishes a version this CLI installs. */
import { CLI_VERSION } from "../src/version";
import { registryReleaseCheck } from "./check-registry";

const result = await registryReleaseCheck(CLI_VERSION, fetch);
if (!result.ok) {
  console.error(`sinwan-ui ${CLI_VERSION} cannot be released: ${result.problem}`);
  process.exit(1);
}
console.log(`Registry OK: sinwan-ui ${CLI_VERSION} installs registry ${result.version}.`);
