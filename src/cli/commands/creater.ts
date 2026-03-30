import path from "path";
import type { Database } from "sqlite"; // ✅ for type clarity
import { loadConfig } from "../../core/config.js";
import { getDbConnection, closeDb } from "../../core/db.js";
import {
  createMarkdownFile,
  createMarkdownFileRegisterIdOnly,
} from "../../core/create-markdown.js";

/**
 * === Full creation ===
 * Creates a markdown file and registers both ID + path in DB.
 */
export async function createCommand(
  title: string,
  titleShort?: string,
  dir?: string
) {
  const config = await loadConfig();
  const db: Database = await getDbConnection(config.dbPath);

  const outDir = dir || path.join(config.rootDir, "notes");
  const filePath = await createMarkdownFile(db, outDir, title, titleShort);

  console.log(`✅ Created: ${filePath}`);
  await closeDb();
}

/**
 * === ID-only creation ===
 * Creates the markdown file but only registers its ID in the DB (no path yet).
 * Useful for manual workflows or pre-registration.
 */
export async function createIdOnlyCommand(
  title: string,
  titleShort?: string,
  dir?: string
) {
  const config = await loadConfig();
  const db: Database = await getDbConnection(config.dbPath);

  const outDir = dir || path.join(config.rootDir, "notes");
  const { id, filePath, content } = await createMarkdownFileRegisterIdOnly(
    db,
    outDir,
    title,
    titleShort
  );

  console.log(`\n✅ Created: ${filePath}`);
  console.log(`🆔 Registered ID: ${id} (path pending sync)`);
  console.log("\n📋 Markdown content:\n");
  console.log(content);

  await closeDb();
}
