// Structural enforcement of the handle invariant:
//  - a clean corpus activates the partial UNIQUE index automatically
//  - a legacy corpus with duplicates stays warn-only (no index, sync succeeds)
//  - once the index exists, syncing a new duplicate fails loudly
import fs from "fs/promises";
import path from "path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import { scanAndStoreMarkdownIds } from "../src/index/markdown-index.js";

let tmpDir: string;
let dbPath: string;

async function writeNote(name: string, handle: string): Promise<string> {
  const filePath = path.join(tmpDir, name);
  await fs.writeFile(
    filePath,
    `---\ntitle: ${name}\nhandle: ${handle}\n---\n\nbody\n`,
    "utf8"
  );
  return filePath;
}

async function indexExists(db: Awaited<ReturnType<typeof getDbConnection>>): Promise<boolean> {
  const row = await db.get(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'ux_markdown_files_handle'"
  );
  return row !== undefined;
}

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/unique-index");
  dbPath = path.join(tmpDir, "test.db");
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await closeDb();
});

test("clean corpus activates the UNIQUE index", async () => {
  await writeNote("a.md", "uniq20");
  await writeNote("b.md", "other21");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  expect(await indexExists(db)).toBe(true);
});

test("legacy duplicates stay warn-only: sync succeeds, no index", async () => {
  await writeNote("a.md", "dup15");
  await writeNote("b.md", "dup15");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  expect(await indexExists(db)).toBe(false);
  expect((await db.all("SELECT * FROM markdown_files")).length).toBe(2);
});

test("with the index active, a new duplicate fails the sync loudly", async () => {
  await writeNote("a.md", "taken19");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  expect(await indexExists(db)).toBe(true);

  await writeNote("b.md", "taken19");
  await expect(scanAndStoreMarkdownIds(tmpDir, db, [])).rejects.toThrow(
    /handle/
  );
});

test("duplicates resolved by disambiguation activate the index on the next sync", async () => {
  await writeNote("a.md", "dup15");
  const b = await writeNote("b.md", "dup15");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  expect(await indexExists(db)).toBe(false);

  await fs.writeFile(
    b,
    `---\ntitle: b\nhandle: dup15-fixed\n---\n\nbody\n`,
    "utf8"
  );
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  expect(await indexExists(db)).toBe(true);
});
