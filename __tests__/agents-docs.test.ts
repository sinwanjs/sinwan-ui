import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TEMPLATE_HEADINGS } from "../scripts/agents-map";
import { agentDocProblems, type DocsLayout } from "../scripts/check-agents";

describe("agent docs", () => {
  test("every source file, command and option is documented (check:agents)", () => {
    expect(agentDocProblems()).toEqual([]);
  });
});

const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function layout(files: Record<string, string>): Promise<DocsLayout> {
  const root = await mkdtemp(join(tmpdir(), "agents-check-"));
  temps.push(root);
  await mkdir(join(root, "agents"), { recursive: true });
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return {
    src: join(root, "src"),
    agents: join(root, "agents"),
    topics: { main: ["a.ts"] },
    commands: ["init"],
    options: ["dry-run"],
  };
}

const GOOD_DOC = `# t\n\n> Sources: src/a.ts\n\n${TEMPLATE_HEADINGS.join("\n\nx\n\n")}\n\nsinwan-ui init --dry-run\n`;

describe("agentDocProblems", () => {
  test("reports every kind of problem in a broken layout", async () => {
    const docs = await layout({
      "src/a.ts": "",
      "src/extra.ts": "",
      "agents/llms.main.txt": "no title\n## Usage\n",
      "agents/llms.stale.txt": "# old\n",
    });
    expect(agentDocProblems({ ...docs, topics: { main: ["a.ts"], other: ["a.ts", "b.ts"] } })).toEqual([
      'src/a.ts is listed by both "main" and "other"',
      'topic "other" lists src/b.ts, which does not exist',
      "src/extra.ts belongs to no topic in scripts/agents-map.ts",
      'agents/llms.main.txt: first line must be the "# " title',
      'agents/llms.main.txt: missing or out-of-order heading "## Purpose"',
      'agents/llms.main.txt: missing or out-of-order heading "## How it works"',
      'agents/llms.main.txt: missing or out-of-order heading "## Examples"',
      'agents/llms.main.txt: missing or out-of-order heading "## Pitfalls"',
      'agents/llms.main.txt: missing or out-of-order heading "## Related"',
      'agents/llms.main.txt: missing "> Sources: …" line',
      "agents/llms.main.txt: the Sources line does not list src/a.ts",
      "missing doc: agents/llms.other.txt",
      "orphan doc: agents/llms.stale.txt has no topic",
      "missing root index: agents/llms.txt",
      'command "init" is not documented',
      'option "--dry-run" is not documented',
    ]);
  });

  test("a complete layout has no problems; an unlinked doc is reported", async () => {
    const docs = await layout({ "src/a.ts": "", "agents/llms.main.txt": GOOD_DOC, "agents/llms.txt": "# root\n" });
    expect(agentDocProblems(docs)).toEqual(["agents/llms.txt does not link llms.main.txt"]);
    await writeFile(join(docs.agents, "llms.txt"), "# root\n\n- [main](llms.main.txt)\n");
    expect(agentDocProblems(docs)).toEqual([]);
  });
});
