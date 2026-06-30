import fs from "fs/promises";
import path from "path";
import yaml from "js-yaml";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import { createMarkdownFile, reserveId } from "../src/core/create-markdown.js";
import type { Database } from "sqlite";

let tmpDir: string;
let dbPath: string;
let db: Database;

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/create-markdown");
  dbPath = path.join(tmpDir, "test.db");

  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
  await closeDb();

  db = await getDbConnection(dbPath);
});

afterEach(async () => {
  await closeDb();
});

test("createMarkdownFile with registerPath=true stores path in DB", async () => {
  const { id, filePath, content } = await createMarkdownFile(
    db, tmpDir, "Test Note", "test-note", undefined, { registerPath: true }
  );

  // File exists
  const text = await fs.readFile(filePath, "utf8");
  expect(text).toBe(content);

  // YAML header correct
  const match = text.match(/^---\n([\s\S]*?)\n---/);
  expect(match).toBeTruthy();
  const header = yaml.load(match![1]!) as Record<string, unknown>;
  expect(header.note_id).toBe(id);
  expect(header.title).toBe("Test Note");
  expect(header.title_short).toBe("test-note");

  // DB has path
  const row = await db.get<{ id: string; path: string }>(
    "SELECT id, path FROM markdown_files WHERE id = ?", id
  );
  expect(row).toBeTruthy();
  expect(row!.path).toBeTruthy();
  expect(row!.path).toContain("test-note.md");
});

test("createMarkdownFile with registerPath=false stores NULL path", async () => {
  const { id } = await createMarkdownFile(
    db, tmpDir, "Draft Note", undefined, undefined, { registerPath: false }
  );

  const row = await db.get<{ id: string; path: string | null }>(
    "SELECT id, path FROM markdown_files WHERE id = ?", id
  );
  expect(row).toBeTruthy();
  expect(row!.path).toBeNull();
});

test("createMarkdownFile with includeHeading adds title heading", async () => {
  const { filePath } = await createMarkdownFile(
    db, tmpDir, "With Heading", undefined, undefined, { includeHeading: true }
  );

  const text = await fs.readFile(filePath, "utf8");
  expect(text).toContain("# With Heading");
});

test("createMarkdownFile without includeHeading has no heading", async () => {
  const { filePath } = await createMarkdownFile(
    db, tmpDir, "No Heading", undefined, undefined, { includeHeading: false }
  );

  const text = await fs.readFile(filePath, "utf8");
  expect(text).not.toContain("# No Heading");
});

test("createMarkdownFile generates unique IDs for duplicate titles", async () => {
  const r1 = await createMarkdownFile(db, tmpDir, "Same Title");
  const r2 = await createMarkdownFile(db, tmpDir, "Same Title");

  expect(r1.id).not.toBe(r2.id);
});

test("createMarkdownFile sanitizes special chars in filename", async () => {
  const { filePath } = await createMarkdownFile(
    db, tmpDir, "Hello! @World #2024"
  );

  const filename = path.basename(filePath);
  expect(filename).toBe("hello-world-2024.md");
  expect(filename).not.toMatch(/[!@#]/);
});

test("reserveId registers ID in DB without creating a file", async () => {
  const { id, header } = await reserveId(db, "Reserved Note", "reserved");

  expect(id).toBeTruthy();
  expect(header.title).toBe("Reserved Note");
  expect(header.title_short).toBe("reserved");

  // DB entry exists with NULL path
  const row = await db.get<{ id: string; path: string | null }>(
    "SELECT id, path FROM markdown_files WHERE id = ?", id
  );
  expect(row).toBeTruthy();
  expect(row!.path).toBeNull();

  // No file created
  const files = await fs.readdir(tmpDir);
  const mdFiles = files.filter(f => f.endsWith(".md"));
  expect(mdFiles).toHaveLength(0);
});

test("reserveId uses generateUniqueId (no collisions)", async () => {
  const ids = new Set<string>();
  for (let i = 0; i < 20; i++) {
    const { id } = await reserveId(db, `Note ${i}`);
    expect(ids.has(id)).toBe(false);
    ids.add(id);
  }
});
