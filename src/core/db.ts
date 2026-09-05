import sqlite3 from "sqlite3";
import { open, type Database } from "sqlite";

let dbInstance: Database | null = null;

/**
 * === Initialize schema ===
 */
export async function initDb(db: Database): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS markdown_files (
      id TEXT PRIMARY KEY,
      path TEXT,
      title TEXT,
      handle TEXT
    );

    CREATE TABLE IF NOT EXISTS file_links (
      source_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      FOREIGN KEY (source_id) REFERENCES markdown_files(id) ON DELETE CASCADE,
      FOREIGN KEY (target_id) REFERENCES markdown_files(id) ON DELETE CASCADE,
      PRIMARY KEY (source_id, target_id)
    );

    -- Retired handles that must keep resolving (rename safety): a note's
    -- frontmatter "aliases:" list, mirrored here by sync. NOCASE so legacy
    -- mixed-case refs still hit; UNIQUE via PK guards alias<->alias only —
    -- alias<->handle shadowing is a sync plan finding.
    CREATE TABLE IF NOT EXISTS handle_aliases (
      alias TEXT PRIMARY KEY COLLATE NOCASE,
      id TEXT NOT NULL,
      FOREIGN KEY (id) REFERENCES markdown_files(id) ON DELETE CASCADE
    );
  `);
  await migrateTitleShortColumn(db);
}

/**
 * One-time schema migration: rename the legacy `title_short` column to
 * `handle` (renamed 2026-07 — the field never held a short title, but an
 * author-year alias). Idempotent: no-ops once the column is `handle`.
 * The old UNIQUE index is dropped; sync recreates it under the new name.
 */
async function migrateTitleShortColumn(db: Database): Promise<void> {
  const columns = await db.all<{ name: string }[]>(
    "PRAGMA table_info(markdown_files)"
  );
  const names = new Set(columns.map((c) => c.name));
  if (!names.has("title_short") || names.has("handle")) return;

  await db.exec("DROP INDEX IF EXISTS ux_markdown_files_title_short");
  await db.exec(
    "ALTER TABLE markdown_files RENAME COLUMN title_short TO handle"
  );
  console.log("🔁 DB migrated: markdown_files.title_short → handle");
}

/**
 * === Get or initialize database connection ===
 */
export async function getDbConnection(dbPath: string): Promise<Database> {
  if (dbInstance) return dbInstance;

  dbInstance = await open({
    filename: dbPath,
    driver: sqlite3.Database,
  });

  await initDb(dbInstance);

  return dbInstance;
}

/**
 * === Close the shared database connection ===
 */
export async function closeDb(): Promise<void> {
  if (dbInstance) {
    await dbInstance.close();
    dbInstance = null;
    console.log("🔒 Closed database connection.");
  }
}

/**
 * === Link helpers ===
 */
export async function addFileLink(db: Database, sourceId: string, targetId: string) {
  await db.run(
    `INSERT OR IGNORE INTO file_links (source_id, target_id)
     VALUES (?, ?)`,
    sourceId,
    targetId
  );
}

export async function getLinksFrom(db: Database, sourceId: string) {
  return db.all(
    `SELECT target_id FROM file_links WHERE source_id = ?`,
    sourceId
  );
}

export async function getLinksTo(db: Database, targetId: string) {
  return db.all(
    `SELECT source_id FROM file_links WHERE target_id = ?`,
    targetId
  );
}
