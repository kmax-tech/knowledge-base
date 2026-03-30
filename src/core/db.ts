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
      path TEXT NOT NULL,
      title TEXT,
      title_short TEXT
    );

    CREATE TABLE IF NOT EXISTS file_links (
      source_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      FOREIGN KEY (source_id) REFERENCES markdown_files(id) ON DELETE CASCADE,
      FOREIGN KEY (target_id) REFERENCES markdown_files(id) ON DELETE CASCADE,
      PRIMARY KEY (source_id, target_id)
    );
  `);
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
