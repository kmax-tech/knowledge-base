// One-off (Folgeticket des Handle-Standards): remove the dead
// `id: unsynced-<8hex>` frontmatter lines scrinium used to write.
//
// The field was a preliminary local id from a two-phase design whose second
// phase (adoption into note_id) was never built — nothing reads it, nothing
// references it. scrinium stopped writing it; this removes the residue.
// Pure line deletion inside the frontmatter block, byte-preserving otherwise.
// lib doctor's "totes id: unsynced-Feld" INFO stays as the regression guard.
//
// Usage: npx tsx tools/strip-unsynced-ids.ts [--apply]
import fs from "fs/promises";
import path from "path";
import { walkMarkdownFiles } from "../src/core/markdown-utils.js";
import { loadConfig } from "../src/core/config.js";

const UNSYNCED_LINE = /^id: ['"]?unsynced-[0-9a-f]{8}['"]?\s*$/;

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const config = await loadConfig(
    path.resolve(process.env.HOME!, "projects/armarium/noteweave/config.yml")
  );

  let hits = 0;
  const touched: string[] = [];
  for (const root of config.rootDirs) {
    for await (const filePath of walkMarkdownFiles(root, {
      ignorePatterns: config.ignore,
    })) {
      const text = await fs.readFile(filePath, "utf8");
      const fm = text.match(/^---\n([\s\S]*?)\n---\n?/);
      if (!fm || !fm[1]!.split("\n").some((l) => UNSYNCED_LINE.test(l))) continue;

      const patched = fm[1]!
        .split("\n")
        .filter((l) => !UNSYNCED_LINE.test(l))
        .join("\n");
      hits += 1;
      touched.push(filePath);
      if (apply) {
        await fs.writeFile(
          filePath,
          `---\n${patched}\n---\n${text.slice(fm[0].length)}`,
          "utf8"
        );
      }
    }
  }

  for (const f of touched.slice(0, 10)) console.log(`  ${f}`);
  if (touched.length > 10) console.log(`  ... ${touched.length - 10} more`);
  console.log(
    apply
      ? `\nremoved the id: unsynced line from ${hits} note(s)`
      : `\n(dry-run: ${hits} note(s) carry the line; re-run with --apply)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
