// One-off (Phase 1 of the handle-standard rollout): convert the space-
// carrying handles the old verbatim-title create accumulated into
// grammar-conforming slugs. Frontmatter is edited via the shared editor;
// the DB is never touched — sync propagates the change.
//
// No aliases are written for the old values: a handle with a space was
// never referenceable ([A-Za-z0-9-]+), so no ref can break — and a spaced
// alias would itself violate the grammar.
//
// Usage: npx tsx tools/fix-space-handles.ts [--apply]
import fs from "fs/promises";
import path from "path";
import { open } from "sqlite";
import sqlite3 from "sqlite3";
import { setFrontmatterField } from "../src/core/markdown-utils.js";
import { slugifyHandle } from "../src/core/handle.js";

const DB_PATH = path.resolve(
  process.env.HOME!,
  "projects/armarium/noteweave/markdown_ids.db"
);
const WORK = path.resolve(process.env.HOME!, "work");

async function diskHandles(): Promise<Set<string>> {
  const handles = new Set<string>();
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) {
        await walk(full);
      } else if (entry.isFile() && /\.(md|qmd)$/.test(entry.name)) {
        try {
          const head = (await fs.readFile(full, "utf8")).slice(0, 1500);
          const m = head.match(/^handle:\s*(.+)$/m);
          if (m) handles.add(m[1]!.trim().replace(/^['"]|['"]$/g, "").toLowerCase());
        } catch {
          /* unreadable file: not a handle owner */
        }
      }
    }
  }
  await walk(WORK);
  return handles;
}

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const db = await open({ filename: DB_PATH, driver: sqlite3.Database });
  const rows = await db.all<{ handle: string; path: string }[]>(
    "SELECT handle, path FROM markdown_files " +
      "WHERE handle GLOB '*[ ]*' AND path IS NOT NULL ORDER BY path"
  );
  await db.close();

  const taken = await diskHandles();
  const claimed = new Set<string>();
  let fixed = 0;

  for (const row of rows) {
    let exists = true;
    try {
      await fs.access(row.path);
    } catch {
      exists = false;
    }
    if (!exists) {
      console.log(`SKIP (file gone, sync will prune): ${row.path}`);
      continue;
    }
    const slug = slugifyHandle(row.handle);
    if (!slug) {
      console.log(`SKIP (empty slug): ${row.path} <- ${JSON.stringify(row.handle)}`);
      continue;
    }
    const oldLower = row.handle.toLowerCase();
    if ((taken.has(slug) && slug !== oldLower) || claimed.has(slug)) {
      console.log(
        `COLLISION (pick by hand): ${row.path} <- ${JSON.stringify(row.handle)} -> "${slug}"`
      );
      continue;
    }
    claimed.add(slug);
    console.log(`${apply ? "FIX" : "would fix"}: ${row.path}\n  ${JSON.stringify(row.handle)} -> "${slug}"`);
    if (apply) {
      await setFrontmatterField(row.path, "handle", slug);
      fixed += 1;
    }
  }

  console.log(
    apply
      ? `\n${fixed} handle(s) rewritten. Run sync to propagate.`
      : `\n(dry-run; re-run with --apply to write)`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
