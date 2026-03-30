import type { Database } from "sqlite";
import { loadConfig } from "../../core/config.js";
import { getDbConnection, closeDb } from "../../core/db.js";
import { scanAndStoreMarkdownIds } from "../../index/markdown-index.js";

/**
 * Scans all markdown files under the configured root directory,
 * ensures each has a YAML ID, and syncs them with the database.
 */
export async function main(): Promise<void> {
  const { rootDir, dbPath, ignore } = await loadConfig();

  console.log(`📁 Scanning markdown root: ${rootDir}`);
  if (ignore.length > 0) console.log(`🚫 Ignoring: ${ignore.join(", ")}`);

  // ✅ Use your unified DB connection helper
  const db: Database = await getDbConnection(dbPath);

  try {
    await scanAndStoreMarkdownIds(rootDir, db, ignore);
    console.log(`✅ Markdown IDs synced with ${dbPath}`);
  } finally {
    await closeDb();
  }
}
