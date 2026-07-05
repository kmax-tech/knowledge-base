// Mirror semantics of sync: the DB reflects exactly what the scan saw.
// Rows for deleted/moved files are pruned instead of surviving forever.
import fs from "fs/promises";
import path from "path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import {
  scanAndStoreMarkdownIds,
  findDuplicateHandles,
} from "../src/index/markdown-index.js";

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

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/mirror-sync");
  dbPath = path.join(tmpDir, "test.db");
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await closeDb();
});

test("sync prunes rows for deleted files", async () => {
  const a = await writeNote("a.md", "keep20");
  await writeNote("b.md", "gone21");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  expect((await db.all("SELECT * FROM markdown_files")).length).toBe(2);

  await fs.rm(path.join(tmpDir, "b.md"));
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const rows = await db.all<{ path: string }[]>(
    "SELECT path FROM markdown_files"
  );
  expect(rows.length).toBe(1);
  expect(rows[0]!.path).toBe(path.resolve(a));
});

test("deleting one of two duplicate-alias files clears the duplicate on re-sync", async () => {
  await writeNote("a.md", "dup15");
  await writeNote("b.md", "dup15");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  expect((await findDuplicateHandles(db)).length).toBe(1);

  await fs.rm(path.join(tmpDir, "b.md"));
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  expect((await findDuplicateHandles(db)).length).toBe(0);
});

test("moving a note keeps note_id and handle (no UNIQUE violation)", async () => {
  const oldPath = await writeNote("moveme.md", "move15");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  const before = await db.get<{ id: string }>(
    "SELECT id FROM markdown_files WHERE handle = 'move15'"
  );

  const subDir = path.join(tmpDir, "sub");
  await fs.mkdir(subDir, { recursive: true });
  const newPath = path.join(subDir, "moveme.md");
  await fs.rename(oldPath, newPath);

  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const rows = await db.all<{ id: string; path: string }[]>(
    "SELECT id, path FROM markdown_files WHERE handle = 'move15'"
  );
  expect(rows.length).toBe(1);
  expect(rows[0]!.id).toBe(before!.id);
  expect(rows[0]!.path).toBe(path.resolve(newPath));
});

test("a real copy (both files exist) gets a fresh identity, not a stolen one", async () => {
  const orig = await writeNote("orig.md", "copy15");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  // Copy carries the same note_id but a different handle (no UNIQUE clash).
  const copyPath = path.join(tmpDir, "copy.md");
  await fs.copyFile(orig, copyPath);
  let content = await fs.readFile(copyPath, "utf8");
  content = content.replace("handle: copy15", "handle: copy15-fork");
  await fs.writeFile(copyPath, content, "utf8");

  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const ids = await db.all<{ id: string }[]>(
    "SELECT id FROM markdown_files WHERE handle IN ('copy15', 'copy15-fork')"
  );
  expect(ids.length).toBe(2);
  expect(ids[0]!.id).not.toBe(ids[1]!.id);
});
