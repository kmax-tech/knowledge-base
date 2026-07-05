// Guards for the handle uniqueness invariant:
//  - sync-side: findDuplicateHandles reports aliases used by >1 note
//  - resolve-side: getInfoForRefs / updateMarkdownFile refuse ambiguous refs
import fs from "fs/promises";
import path from "path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import {
  scanAndStoreMarkdownIds,
  findDuplicateHandles,
} from "../src/index/markdown-index.js";
import { getInfoForRefs } from "../src/core/reference-db.js";
import { updateMarkdownFile } from "../src/update/update-markdown-references.js";

let tmpDir: string;
let dbPath: string;

async function writeNote(
  name: string,
  handle: string,
  body = "body"
): Promise<string> {
  const filePath = path.join(tmpDir, name);
  await fs.writeFile(
    filePath,
    `---\ntitle: ${name}\nhandle: ${handle}\n---\n\n${body}\n`,
    "utf8"
  );
  return filePath;
}

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/title-short-guards");
  dbPath = path.join(tmpDir, "test.db");
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await closeDb();
});

test("findDuplicateHandles reports aliases shared by multiple notes", async () => {
  await writeNote("a.md", "dup15");
  await writeNote("b.md", "dup15");
  await writeNote("c.md", "uniq20");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const dups = await findDuplicateHandles(db);
  expect(dups).toHaveLength(1);
  expect(dups[0]!.handle).toBe("dup15");
  expect(dups[0]!.paths).toHaveLength(2);
  expect(dups[0]!.paths[0]).toContain("a.md");
  expect(dups[0]!.paths[1]).toContain("b.md");
});

test("getInfoForRefs throws on an ambiguous handle ref", async () => {
  await writeNote("a.md", "dup15");
  await writeNote("b.md", "dup15");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  await expect(getInfoForRefs(dbPath, ["dup15"], tmpDir)).rejects.toThrow(
    /Ambiguous reference/
  );
  await expect(getInfoForRefs(dbPath, ["dup15"], tmpDir)).rejects.toThrow(
    /a\.md/
  );
});

test("getInfoForRefs resolves a unique handle normally", async () => {
  await writeNote("a.md", "dup15");
  await writeNote("b.md", "dup15");
  await writeNote("c.md", "uniq20");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  // Duplicates exist in the DB, but the *requested* ref is unambiguous.
  const infoMap = await getInfoForRefs(dbPath, ["uniq20"], tmpDir);
  expect(infoMap["uniq20"]).toBeDefined();
  expect(infoMap["uniq20"]!.url).toContain("c.md");
});

test("updateMarkdownFile refuses a file referencing an ambiguous alias", async () => {
  await writeNote("a.md", "dup15");
  await writeNote("b.md", "dup15");
  const referrer = await writeNote(
    "referrer.md",
    "referrer25",
    "See [dup15] for details."
  );

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  await expect(updateMarkdownFile(referrer, dbPath)).rejects.toThrow(
    /Ambiguous reference/
  );
});

test("legacy title_short frontmatter is read as handle (transition fallback)", async () => {
  const filePath = path.join(tmpDir, "legacy.md");
  await fs.writeFile(
    filePath,
    `---\ntitle: legacy\ntitle_short: legacy15\n---\n\nbody\n`,
    "utf8"
  );

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const row = await db.get<{ handle: string }>(
    "SELECT handle FROM markdown_files WHERE path = ?",
    path.resolve(filePath)
  );
  expect(row?.handle).toBe("legacy15");
});
