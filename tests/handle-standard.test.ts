// The handle standard (docs/handle-standard.md):
//  - slugifyHandle matches the shared parity fixtures (TS/Python twins)
//  - create derives the handle from the title, rejects invalid explicit ones
//  - sync plan: invalid shapes become findings (note stays indexed by id),
//    handles are stored lowercase, frontmatter-less files get a block
//  - aliases: resolve like handles, never shadow one, collisions are found
import fs from "fs/promises";
import path from "path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import {
  scanAndStoreMarkdownIds,
  planIndex,
  findAliasCollisions,
} from "../src/index/markdown-index.js";
import { createMarkdownFile } from "../src/core/create-markdown.js";
import { getInfoForRefs } from "../src/core/reference-db.js";
import { setFrontmatterField } from "../src/core/markdown-utils.js";
import { isValidHandle, slugifyHandle } from "../src/core/handle.js";

let tmpDir: string;
let dbPath: string;

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/handle-standard");
  dbPath = path.join(tmpDir, "test.db");
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
});

afterEach(async () => {
  await closeDb();
});

async function write(name: string, content: string): Promise<string> {
  const filePath = path.join(tmpDir, name);
  await fs.writeFile(filePath, content, "utf8");
  return filePath;
}

// --- grammar + slugifier -------------------------------------------------

test("slugifyHandle matches the shared parity fixtures", async () => {
  const raw = await fs.readFile(
    path.resolve("tests/fixtures/slug-parity.json"),
    "utf8"
  );
  const { cases } = JSON.parse(raw) as {
    cases: Array<{ input: string; slug: string }>;
  };
  for (const c of cases) {
    expect(slugifyHandle(c.input), JSON.stringify(c.input)).toBe(c.slug);
  }
});

test("grammar accepts kebab, rejects spaces, underscore, case, extremes", () => {
  expect(isValidHandle("bar-haim20")).toBe(true);
  expect(isValidHandle("entity-relationship")).toBe(true);
  expect(isValidHandle("trec rag")).toBe(false);
  expect(isValidHandle("foo_bar")).toBe(false);
  expect(isValidHandle("Walton15")).toBe(false);
  expect(isValidHandle("x")).toBe(false); // below 2 chars
  expect(isValidHandle("-leading")).toBe(false);
  expect(isValidHandle("a".repeat(41))).toBe(false); // above 40
});

// --- create --------------------------------------------------------------

test("create derives the handle from a hostile title", async () => {
  const db = await getDbConnection(dbPath);
  const { filePath } = await createMarkdownFile(db, tmpDir, "Über Fzf & Picker");
  const text = await fs.readFile(filePath, "utf8");
  expect(text).toContain("handle: ueber-fzf-picker");
  const row = await db.get(
    "SELECT handle FROM markdown_files WHERE handle = 'ueber-fzf-picker'"
  );
  expect(row).toBeTruthy();
});

test("create rejects an invalid explicit handle and suggests the slug", async () => {
  const db = await getDbConnection(dbPath);
  await expect(
    createMarkdownFile(db, tmpDir, "Some Note", "Bad Handle")
  ).rejects.toThrow(/Suggestion: "bad-handle"/);
});

// --- sync plan validation ------------------------------------------------

test("invalid frontmatter handle: finding + note indexed without handle", async () => {
  await write("bad.md", `---\ntitle: Bad\nhandle: Bad Handle\n---\n\nbody\n`);
  const db = await getDbConnection(dbPath);
  const plan = await planIndex(tmpDir, db);
  expect(plan.invalidHandles).toHaveLength(1);
  expect(plan.invalidHandles[0]!.value).toBe("Bad Handle");
  expect(plan.entries).toHaveLength(1);
  expect(plan.entries[0]!.handle).toBeNull();
});

test("mixed-case frontmatter handle is stored lowercase and resolvable", async () => {
  await write("cased.md", `---\ntitle: Cased\nhandle: Walton15\n---\n\nbody\n`);
  const db = await getDbConnection(dbPath);
  const plan = await planIndex(tmpDir, db);
  // "Walton15" violates the grammar only by case — normalization fixes it
  // before validation, so it is NOT a finding.
  expect(plan.invalidHandles).toHaveLength(0);
  expect(plan.entries[0]!.handle).toBe("walton15");
});

test("a file without frontmatter gets a block and is indexed", async () => {
  const file = await write("README.md", `# Plain readme\n\nNo frontmatter.\n`);
  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db);
  const text = await fs.readFile(file, "utf8");
  expect(text.startsWith("---\nnote_id: ")).toBe(true);
  expect(text).toContain("# Plain readme");
  const rows = await db.all("SELECT * FROM markdown_files WHERE path IS NOT NULL");
  expect(rows).toHaveLength(1);
});

test("a leading horizontal rule is not mistaken for frontmatter", async () => {
  const file = await write("hr.md", `---\nJust a separator scene.\n\n---\n\nProse.\n`);
  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db);
  const text = await fs.readFile(file, "utf8");
  // A fresh block was prepended; the pseudo-yaml prose was left untouched.
  expect(text.startsWith("---\nnote_id: ")).toBe(true);
  expect(text).toContain("Just a separator scene.");
});

// --- aliases -------------------------------------------------------------

test("alias resolves via getInfoForRefs and displays the current handle", async () => {
  await write(
    "renamed.md",
    `---\ntitle: Renamed\nhandle: new-name\naliases: ["old-name"]\n---\n\nbody\n`
  );
  const db = await getDbConnection(dbPath);
  await scanAndStoreMarkdownIds(tmpDir, db);
  const info = await getInfoForRefs(dbPath, ["old-name"], tmpDir);
  expect(info["old-name"]).toBeTruthy();
  expect(info["old-name"]!.handle).toBe("new-name");
  expect(info["old-name"]!.url).toContain("renamed.md");
});

test("an alias shadowing another note's handle is a plan conflict", () => {
  const entry = (p: string, handle: string | null, aliases: string[]) => ({
    path: p,
    noteId: p,
    normId: p,
    needsIdWrite: false,
    title: null,
    handle,
    aliases,
  });
  const conflicts = findAliasCollisions([
    entry("/a.md", "taken20", []),
    entry("/b.md", "other21", ["taken20"]),
  ]);
  expect(conflicts).toHaveLength(1);
  expect(conflicts[0]!.handle).toBe("taken20");
});

// --- shared frontmatter editor -------------------------------------------

test("setFrontmatterField edits one line and preserves the rest verbatim", async () => {
  const file = await write(
    "quarto.qmd",
    `---\ntitle: Q\nformat:\n  html:\n    toc: true\nhandle: q-note\n---\n\nbody\n`
  );
  await setFrontmatterField(file, "handle", "q-note-2");
  const text = await fs.readFile(file, "utf8");
  expect(text).toContain('handle: "q-note-2"');
  expect(text).toContain("format:\n  html:\n    toc: true");
});

test("setFrontmatterField renders list values flow-style", async () => {
  const file = await write("aliased.md", `---\ntitle: A\nhandle: new-a\n---\n\nbody\n`);
  await setFrontmatterField(file, "aliases", ["old-a", "older-a"]);
  const text = await fs.readFile(file, "utf8");
  expect(text).toContain('aliases: ["old-a", "older-a"]');
});

test("update-links leaves task-list brackets alone", async () => {
  const { generateAstTree } = await import("../src/core/markdown-utils.js");
  const { rewriteReferences } = await import("../src/update/source-rewrite.js");
  const md = "- [x] done\n- [ ] open\n";
  const out = rewriteReferences(md, await generateAstTree(md), {}, "");
  expect(out).toBe(md);
});
