// Plan/Apply semantics of sync:
//  - dry-run touches neither files nor DB
//  - a plan conflict (duplicate handles, enforcement active) aborts BEFORE
//    any file or DB mutation
//  - two unsynced files claiming the same note_id (copy before first sync)
//    get distinct identities instead of silently sharing a row
import fs from "fs/promises";
import path from "path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import { scanAndStoreMarkdownIds } from "../src/index/markdown-index.js";

let tmpDir: string;
let dbPath: string;

async function writeNote(
  name: string,
  handle: string,
  extraFrontmatter = ""
): Promise<string> {
  const filePath = path.join(tmpDir, name);
  await fs.writeFile(
    filePath,
    `---\ntitle: ${name}\nhandle: ${handle}\n${extraFrontmatter}---\n\nbody\n`,
    "utf8"
  );
  return filePath;
}

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/plan-apply");
  dbPath = path.join(tmpDir, "test.db");
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await closeDb();
});

test("dry-run mutates neither files nor DB", async () => {
  const file = await writeNote("fresh.md", "fresh20");
  const before = await fs.readFile(file, "utf8");

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, [], { dryRun: true });

  expect(await fs.readFile(file, "utf8")).toBe(before); // no note_id injected
  expect((await db.all("SELECT * FROM markdown_files")).length).toBe(0);
});

test("plan conflict aborts before any file or DB write (enforcement active)", async () => {
  await writeNote("first.md", "solo19");
  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []); // clean corpus -> index active

  const a = await writeNote("dup-a.md", "clash21");
  const b = await writeNote("dup-b.md", "clash21");
  const aBefore = await fs.readFile(a, "utf8");
  const bBefore = await fs.readFile(b, "utf8");

  await expect(scanAndStoreMarkdownIds(tmpDir, db, [])).rejects.toThrow(
    /before any write/
  );

  // The conflicting files were never touched — no note_id injected.
  expect(await fs.readFile(a, "utf8")).toBe(aBefore);
  expect(await fs.readFile(b, "utf8")).toBe(bBefore);
  // And the DB still only knows the original note.
  const rows = await db.all<{ handle: string }[]>(
    "SELECT handle FROM markdown_files"
  );
  expect(rows.length).toBe(1);
  expect(rows[0]!.handle).toBe("solo19");
});

test("two unsynced files sharing a note_id get distinct identities", async () => {
  await writeNote("orig.md", "twin20", 'note_id: "SameId99"\n');
  await writeNote("copy.md", "twin20-fork", 'note_id: "SameId99"\n');

  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const rows = await db.all<{ id: string; handle: string }[]>(
    "SELECT id, handle FROM markdown_files ORDER BY handle"
  );
  expect(rows.length).toBe(2);
  expect(rows[0]!.id).not.toBe(rows[1]!.id);
});

test("a handle reassigned between files syncs despite transient conflicts", async () => {
  // b.md owns "wander19"; later a NEW file a.md claims it while b.md moves
  // to a fresh alias. The final state is valid, but naive row-by-row upserts
  // hit the UNIQUE index (a.md is inserted before b.md's row is updated).
  const b = await writeNote("b.md", "wander19");
  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []); // index active

  let content = await fs.readFile(b, "utf8");
  await fs.writeFile(b, content.replace("handle: wander19", "handle: wander19-old"), "utf8");
  await writeNote("a.md", "wander19");

  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const rows = await db.all<{ handle: string; path: string }[]>(
    "SELECT handle, path FROM markdown_files ORDER BY handle"
  );
  expect(rows.map((r) => r.handle)).toEqual(["wander19", "wander19-old"]);
});

test("swapping two handles between files syncs cleanly", async () => {
  const a = await writeNote("a.md", "swap-x");
  const b = await writeNote("b.md", "swap-y");
  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const [ca, cb] = await Promise.all([fs.readFile(a, "utf8"), fs.readFile(b, "utf8")]);
  await fs.writeFile(a, ca.replace("handle: swap-x", "handle: swap-y"), "utf8");
  await fs.writeFile(b, cb.replace("handle: swap-y", "handle: swap-x"), "utf8");

  await scanAndStoreMarkdownIds(tmpDir, db, []);

  const rowA = await db.get<{ handle: string }>(
    "SELECT handle FROM markdown_files WHERE path = ?", path.resolve(a)
  );
  expect(rowA?.handle).toBe("swap-y");
});
