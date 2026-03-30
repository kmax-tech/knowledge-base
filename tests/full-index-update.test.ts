import fs from "fs/promises";
import path from "path";
import { beforeEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import { scanAndStoreMarkdownIds } from "../src/index/markdown-index.js";
import { updateMarkdownTarget } from "../src/update/update-markdown-references.js";
import { walkMarkdownFiles } from "../src/core/markdown-utils.js";

const fixturesRoot = path.resolve("tests/fixtures/indexing");

let tmpDir: string;
let dbPath: string;

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/update-links");
  dbPath = path.join(tmpDir, "test.db");

  // Reset temporary directory (delete + recreate)
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });

  // Delete DB files manually (VERY important with SQLite + singleton)
  for (const ext of ["", "-wal", "-shm"]) {
    try {
      await fs.rm(dbPath + ext, { force: true });
    } catch (_) {}
  }

  // Reset singleton instance in your DB module
  await closeDb(); // closes the previous connection if any
  // (dbInstance will be set to null in your helper)

  // Copy fixture markdown files
  const files = await fs.readdir(fixturesRoot);
  for (const f of files) {
    const src = path.join(fixturesRoot, f);
    const dest = path.join(tmpDir, f);
    await fs.cp(src, dest, { recursive: true });
  }

  // Create a completely fresh DB and schema
  const db = await getDbConnection(dbPath);

  // Ensure schema is clean
  await db.exec("DELETE FROM markdown_files");
  await db.exec("DELETE FROM file_links");

  // Now run your indexer to populate `markdown_files`
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  await closeDb();
});

test("updates markdown references using DB data (debug mode)", async () => {
  await updateMarkdownTarget(tmpDir, dbPath, { debug: true });

  for await (const file of walkMarkdownFiles(tmpDir)) {
    const debugFile = file.replace(/\.md$/, "-debug.md");

    // Debug file must exist
    const exists = await fs
      .access(debugFile)
      .then(() => true)
      .catch(() => false);

    expect(exists).toBe(true);

    const text = await fs.readFile(debugFile, "utf8");

    // Accept both inline links and reference-style (AST stringify may produce either)
    expect(text).toMatch(/\]\(.*\.md\)|\[.*?\]:\s*\.?\/?.*\.md/);
  }
});
