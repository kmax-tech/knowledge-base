/**
 * One-time migration: copy each noteweave-owned note's frontmatter `id` into a
 * dedicated `note_id` field, so noteweave stops sharing the `id` key with other
 * tools (e.g. scrinium writes its own `id` citation key into the same notes).
 *
 * Scope is taken from noteweave's own DB (markdown_files) — only files noteweave
 * already tracks are touched, never foreign notes. The on-disk `id` value is
 * preserved verbatim as the new note_id so existing [handle] links keep
 * resolving. The legacy `id` field is left in place (it may belong to another
 * tool); for noteweave-native notes it becomes a harmless duplicate.
 *
 * Dry-run by default. Re-run with --apply to write. Run this BEFORE the first
 * `sync` after the rename.
 *
 * Usage:
 *   npx tsx scripts/migrate-note-id.ts            # dry-run
 *   npx tsx scripts/migrate-note-id.ts --apply    # write changes
 */
import fs from "fs/promises";
import yaml from "js-yaml";
import { loadConfig } from "../src/core/config.js";
import { getDbConnection, closeDb } from "../src/core/db.js";

const apply = process.argv.includes("--apply");

async function main(): Promise<void> {
  const config = await loadConfig();
  const db = await getDbConnection(config.dbPath);

  const rows = await db.all<{ id: string; path: string }[]>(
    "SELECT id, path FROM markdown_files WHERE path IS NOT NULL"
  );

  let migrated = 0;
  let already = 0;
  let noId = 0;
  let missing = 0;

  for (const row of rows) {
    let text: string;
    try {
      text = await fs.readFile(row.path, "utf8");
    } catch {
      missing++;
      console.warn(`  ✗ missing file: ${row.path}`);
      continue;
    }

    const match = text.match(/^---\n([\s\S]*?)\n---\n?/);
    if (!match) {
      noId++;
      continue;
    }

    let header: Record<string, unknown>;
    try {
      header = (yaml.load(match[1]!) as Record<string, unknown>) || {};
    } catch (err) {
      console.warn(`  ✗ corrupt YAML: ${row.path} (${err instanceof Error ? err.message : err})`);
      continue;
    }

    if (typeof header.note_id === "string") {
      already++;
      continue;
    }
    if (typeof header.id !== "string") {
      noId++;
      continue;
    }

    header.note_id = header.id; // preserve the exact on-disk handle
    migrated++;

    if (apply) {
      const body = text.slice(match[0].length);
      const newText = `---\n${yaml.dump(header)}---\n\n` + body.trimStart() + "\n";
      await fs.writeFile(row.path, newText, "utf8");
    }

    console.log(`  ${apply ? "✓" : "•"} ${header.note_id}  ${row.path}`);
  }

  console.log(
    `\n${apply ? "Migrated" : "Would migrate"}: ${migrated}  |  already note_id: ${already}  |  no id: ${noId}  |  missing file: ${missing}`
  );
  if (!apply) {
    console.log("Dry-run — re-run with --apply to write changes.");
  }

  await closeDb();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
