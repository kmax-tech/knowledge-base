import type { Database } from "sqlite";
import type { Config } from "../../core/config.js";
import { scanAndStoreMarkdownIds } from "../../index/markdown-index.js";

/**
 * Scans all markdown files under the configured root directories,
 * ensures each has a YAML ID, and syncs them with the database.
 * With dryRun, plans and validates only — nothing is written.
 */
export async function syncCommand(
  db: Database,
  config: Config,
  options: { dryRun?: boolean } = {}
): Promise<void> {
  if (config.rootDirs.length === 1) {
    console.log(`📁 Scanning markdown root: ${config.rootDirs[0]}`);
  } else {
    console.log(`📁 Scanning ${config.rootDirs.length} markdown roots:`);
    for (const r of config.rootDirs) console.log(`   - ${r}`);
  }
  if (config.ignore.length > 0) console.log(`🚫 Ignoring: ${config.ignore.join(", ")}`);

  await scanAndStoreMarkdownIds(config.rootDirs, db, config.ignore, options);
  if (!options.dryRun) {
    console.log(`✅ Markdown IDs synced with ${config.dbPath}`);
  }
}
