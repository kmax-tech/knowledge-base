import fs from "fs/promises";
import path from "path";
import yaml from "js-yaml";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import { createMarkdownFile, reserveId } from "../src/core/create-markdown.js";
import { ensureHandleUniqueIndex } from "../src/index/markdown-index.js";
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
  expect(header.handle).toBe("test-note");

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
  expect(header.handle).toBe("reserved");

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

// ── Creating a note must never destroy one ───────────────────────────────────
// Before firstFreePath + the "wx" flag, a second note whose title slugged to an
// existing filename silently TRUNCATED that file (fs.writeFile) while the DB
// kept pointing at the original id: the text was gone and the row desynced in
// one step. Both shell producers had carried a collision loop for exactly this
// reason; folding them into this writer is what made its absence reachable.

test("a colliding filename gets a suffix instead of overwriting the note", async () => {
  const first = await createMarkdownFile(
    db, tmpDir, "Same Title", "same-title-one", undefined, { registerPath: true }
  );
  await fs.appendFile(first.filePath, "\nprecious content from the user\n", "utf8");

  const second = await createMarkdownFile(
    db, tmpDir, "Same Title", "same-title-two", undefined, { registerPath: true }
  );

  expect(second.filePath).not.toBe(first.filePath);
  expect(path.basename(second.filePath)).toBe("same-title-1.md");

  const survivor = await fs.readFile(first.filePath, "utf8");
  expect(survivor).toContain("precious content from the user");
  expect(survivor).toContain(first.id);
});

test("a colliding handle writes no file at all", async () => {
  // Enforcement lives on the partial UNIQUE index, which sync creates once the
  // corpus is clean (see ensureHandleUniqueIndex). The production DB has it;
  // a fresh test DB does not, so the guard under test has to be switched on.
  await ensureHandleUniqueIndex(db);

  await createMarkdownFile(
    db, tmpDir, "Handle Clash", "handle-clash", undefined, { registerPath: true }
  );
  const before = (await fs.readdir(tmpDir)).filter((f) => f.endsWith(".md"));

  // The UNIQUE handle index must reject this — and because the row goes in
  // before the bytes, the rejection must leave the directory untouched.
  await expect(
    createMarkdownFile(
      db, tmpDir, "Different Title", "handle-clash", undefined, { registerPath: true }
    )
  ).rejects.toThrow();

  const after = (await fs.readdir(tmpDir)).filter((f) => f.endsWith(".md"));
  expect(after).toEqual(before);
});

test("ext and nameSuffix shape the filename, not the handle", async () => {
  const { filePath } = await createMarkdownFile(
    db, tmpDir, "Warum ist das so", undefined, undefined,
    { registerPath: true, ext: "qmd", nameSuffix: "erklaert" }
  );
  expect(path.basename(filePath)).toBe("warum-ist-das-so-erklaert.qmd");

  const header = yaml.load(
    (await fs.readFile(filePath, "utf8")).match(/^---\n([\s\S]*?)\n---/)![1]!
  ) as Record<string, unknown>;
  expect(header.handle).toBe("warum-ist-das-so");
});

test("umlauts survive into the filename as digraphs", async () => {
  const { filePath } = await createMarkdownFile(
    db, tmpDir, "Groesse fuer Masse", undefined, undefined, { registerPath: true }
  );
  expect(path.basename(filePath)).toBe("groesse-fuer-masse.md");

  const umlaut = await createMarkdownFile(
    db, tmpDir, "Größe für Maße", undefined, undefined, { registerPath: true }
  );
  // Same slug as the spelled-out form, so it collides and gets the suffix —
  // what must NOT happen is the shell slugifier's "gr-e-f-r-ma-e".
  expect(path.basename(umlaut.filePath)).toBe("groesse-fuer-masse-1.md");
});
