import fs from "fs/promises";
import path from "path";
import { beforeEach, afterEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import { ensureYamlId, walkMarkdownFiles } from "../src/core/markdown-utils.js";
import { updateMarkdownFile } from "../src/update/update-markdown-references.js";
import type { Database } from "sqlite";

let tmpDir: string;
let db: Database;

const QMD = `---
title: "ROC / AUC erklärt"
format:
  html:
    toc: true
    embed-resources: true
execute:
  echo: false
---

# ROC / AUC

Some body with \`code\`.
`;

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/qmd");
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
  await closeDb();
  db = await getDbConnection(path.join(tmpDir, "test.db"));
});

afterEach(async () => {
  await closeDb();
});

test("ensureYamlId injects note_id into a .qmd without reflowing the header", async () => {
  const file = path.join(tmpDir, "roc-auc.qmd");
  await fs.writeFile(file, QMD, "utf8");

  const result = await ensureYamlId(file, db);
  expect(result?.id).toBeTruthy();

  const after = await fs.readFile(file, "utf8");
  // note_id was added (quoted), as a top-level key
  expect(after).toMatch(/^note_id: ".+"$/m);
  expect(after).toContain(`note_id: "${result!.id}"`);
  // The Quarto frontmatter is preserved verbatim (no reordering / reflow)
  expect(after).toContain("format:\n  html:\n    toc: true\n    embed-resources: true");
  expect(after).toContain("execute:\n  echo: false");
  expect(after).toContain('title: "ROC / AUC erklärt"');
  // Body preserved exactly
  expect(after).toContain("# ROC / AUC\n\nSome body with `code`.");
});

test("ensureYamlId is idempotent on a .qmd (no rewrite once note_id present)", async () => {
  const file = path.join(tmpDir, "roc-auc.qmd");
  await fs.writeFile(file, QMD, "utf8");

  await ensureYamlId(file, db);
  const first = await fs.readFile(file, "utf8");
  await ensureYamlId(file, db);
  const second = await fs.readFile(file, "utf8");

  expect(second).toBe(first);
});

test("updateMarkdownFile leaves a .qmd untouched (guarded)", async () => {
  const file = path.join(tmpDir, "doc.qmd");
  const original = QMD + "\nSee also [some-ref] here.\n";
  await fs.writeFile(file, original, "utf8");

  await updateMarkdownFile(file, path.join(tmpDir, "test.db"));

  expect(await fs.readFile(file, "utf8")).toBe(original);
});

test("walkMarkdownFiles yields .qmd alongside .md, skips others", async () => {
  await fs.writeFile(path.join(tmpDir, "note.md"), "---\ntitle: a\n---\n", "utf8");
  await fs.writeFile(path.join(tmpDir, "doc.qmd"), QMD, "utf8");
  await fs.writeFile(path.join(tmpDir, "data.txt"), "x", "utf8");

  const found: string[] = [];
  for await (const f of walkMarkdownFiles(tmpDir)) found.push(path.basename(f));

  expect(found.sort()).toContain("note.md");
  expect(found).toContain("doc.qmd");
  expect(found).not.toContain("data.txt");
});
