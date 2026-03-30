import fs from "fs/promises";
import path from "path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import { scanAndStoreMarkdownIds } from "../src/index/markdown-index.js";

const fixturesRoot = path.resolve("tests/fixtures/indexing");

let tmpDir: string;
let dbPath: string;

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/indexing");
  dbPath = path.join(tmpDir, "test.db");

  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });

  // copy markdown fixture files (including directories)
  const files = await fs.readdir(fixturesRoot);
  for (const f of files) {
    const src = path.join(fixturesRoot, f);
    const dest = path.join(tmpDir, f);
    await fs.cp(src, dest, { recursive: true });
  }
});

afterEach(async () => {
  await closeDb();
});

test("indexes markdown files and assigns IDs", async () => {
  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const rows = await db.all("SELECT * FROM markdown_files");
  expect(rows.length).toBeGreaterThan(0);

  const one = rows.find((r: any) => r.path.endsWith(".md"));
  expect(one).toHaveProperty("id");
  expect(one.id).toMatch(/^[A-Za-z0-9_-]{8}$/);

  await closeDb();
});
