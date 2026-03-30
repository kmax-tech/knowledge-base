// src/update/scan-and-store-markdown.ts
import fs from "fs/promises";
import path from "path";
import type { Database } from "sqlite";

import {
  walkMarkdownFiles,
  generateAstTree,
  ensureYamlId,
} from "../core/markdown-utils.js";

import { findRefs } from "../core/reference-utils.js";

/**
 * Runs the full two-pass indexing pipeline.
 */
export async function scanAndStoreMarkdownIds(
  rootDir: string,
  db: Database,
  ignorePatterns: string[] = []
): Promise<void> {
  console.log("📘 Pass 1 — Collecting IDs...");
  const allIds = await indexAllMarkdownFiles(rootDir, db, ignorePatterns);

  console.log("📗 Pass 2 — Resolving references...");
  const { missingRefs } = await indexMarkdownReferences(
    rootDir,
    db,
    allIds,
    ignorePatterns
  );

  if (missingRefs.length > 0) {
    console.log("\n⚠ Missing References:");
    for (const { file, ref } of missingRefs) {
      console.log(`  - ${file}: “[${ref}]” has no matching markdown ID`);
    }
    console.log(`⚠ Total missing: ${missingRefs.length}\n`);
  } else {
    console.log("✅ No missing references.");
  }

  console.log("✨ Indexing complete.");
}

/**
 * FIRST PASS:
 * - walk all .md files
 * - ensure YAML ID exists
 * - collect metadata
 * - write/update markdown_files table
 * - return a map of all IDs (lowercase only)
 */
export async function indexAllMarkdownFiles(
  rootDir: string,
  db: Database,
  ignorePatterns: string[] = []
): Promise<Map<string, string>> {
  const fileIds = new Map<string, string>(); // lowercase id → relativePath

  for await (const fullPath of walkMarkdownFiles(rootDir, { ignorePatterns })) {
    const relPath = path.relative(rootDir, fullPath);

    // Ensure YAML ID + get metadata
    const result = await ensureYamlId(fullPath, db);
    if (!result) continue;

    const { id, header } = result;

    // Normalize ID to lowercase always
    const normId = id.toLowerCase();

    // id → relativePath
    fileIds.set(normId, relPath);

    await db.run(
      `INSERT OR REPLACE INTO markdown_files (id, path, title, title_short)
       VALUES (?, ?, ?, ?)`,
      normId,
      relPath,
      header.title || null,
      header.title_short || null
    );
  }

  return fileIds;
}

/**
 * SECOND PASS:
 * - parse each markdown file (AST)
 * - extract reference-style links
 * - resolve references to known IDs (case-insensitive)
 * - store file_links with lowercase IDs
 * - record missing references
 */
export async function indexMarkdownReferences(
  rootDir: string,
  db: Database,
  fileIds: Map<string, string>, // lowercase id → path
  ignorePatterns: string[] = []
): Promise<{ missingRefs: Array<{ file: string; ref: string }> }> {
  // lowercase lookup: id → id
  const idLookup = new Map<string, string>();
  for (const id of fileIds.keys()) {
    idLookup.set(id.toLowerCase(), id);
  }

  // Clear existing link table
  await db.exec("DELETE FROM file_links");

  const missingRefs: Array<{ file: string; ref: string }> = [];

  for await (const fullPath of walkMarkdownFiles(rootDir, { ignorePatterns })) {
    const relPath = path.relative(rootDir, fullPath);
    const markdownText = await fs.readFile(fullPath, "utf8");
    const ast = await generateAstTree(markdownText);
    const { usages } = findRefs(ast);

    // Look up file ID (already stored lowercase)
    const row = await db.get<{ id: string }>(
      "SELECT id FROM markdown_files WHERE path = ?",
      relPath
    );
    if (!row) continue;

    const sourceId = row.id.toLowerCase(); // ensure normalized

    for (const usage of usages) {
      const refId = usage.ref.trim().toLowerCase(); // normalize always

      // resolve reference → real lowercase ID
      const targetRealId = idLookup.get(refId);

      if (targetRealId) {
        // Valid reference — store using lowercase ids
        await db.run(
          `INSERT OR IGNORE INTO file_links (source_id, target_id)
           VALUES (?, ?)`,
          sourceId,
          targetRealId
        );
      } else {
        // No matching ID → missing reference
        missingRefs.push({
          file: relPath,
          ref: usage.ref, // original casing for user display
        });
      }
    }
  }

  return { missingRefs };
}
