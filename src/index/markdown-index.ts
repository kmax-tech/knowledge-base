// src/index/markdown-index.ts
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
 * Normalize a single root or array of roots into a string[]. Convenience for
 * backward-compatible call-sites.
 */
function asRootDirs(input: string | string[]): string[] {
  return typeof input === "string" ? [input] : input;
}

/**
 * Runs the full two-pass indexing pipeline across one or more root directories.
 *
 * Multi-root support: stores ABSOLUTE paths in markdown_files.path so files
 * from different roots remain disambiguated.
 */
export async function scanAndStoreMarkdownIds(
  rootDirs: string | string[],
  db: Database,
  ignorePatterns: string[] = []
): Promise<void> {
  const roots = asRootDirs(rootDirs);
  await db.exec("BEGIN TRANSACTION");

  try {
    console.log("Pass 1 -- Collecting IDs...");
    const allIds = await indexAllMarkdownFiles(roots, db, ignorePatterns);

    console.log("Pass 2 -- Resolving references...");
    const { missingRefs } = await indexMarkdownReferences(
      roots,
      db,
      allIds,
      ignorePatterns
    );

    await db.exec("COMMIT");

    if (missingRefs.length > 0) {
      console.log("\nMissing References:");
      for (const { file, ref } of missingRefs) {
        console.log(`  - ${file}: "[${ref}]" has no matching markdown ID`);
      }
      console.log(`Total missing: ${missingRefs.length}\n`);
    } else {
      console.log("No missing references.");
    }

    console.log("Indexing complete.");
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * FIRST PASS:
 * - walk all .md files across all root directories
 * - ensure YAML ID exists
 * - collect metadata
 * - write/update markdown_files table (ABSOLUTE paths)
 * - return a map of all IDs (lowercase) → absolute path
 */
export async function indexAllMarkdownFiles(
  rootDirs: string | string[],
  db: Database,
  ignorePatterns: string[] = []
): Promise<Map<string, string>> {
  const roots = asRootDirs(rootDirs);
  const fileIds = new Map<string, string>();

  for (const rootDir of roots) {
    for await (const fullPath of walkMarkdownFiles(rootDir, { ignorePatterns })) {
      const absPath = path.resolve(fullPath);

      // Ensure YAML ID + get metadata
      const result = await ensureYamlId(fullPath, db);
      if (!result) continue;

      const { id, header } = result;

      // Normalize ID to lowercase always — coerce to string in case YAML returned a number
      const normId = String(id).toLowerCase();

      fileIds.set(normId, absPath);

      await db.run(
        `INSERT OR REPLACE INTO markdown_files (id, path, title, title_short)
         VALUES (?, ?, ?, ?)`,
        normId,
        absPath,
        header.title || null,
        header.title_short || null
      );
    }
  }

  return fileIds;
}

/**
 * SECOND PASS:
 * - parse each markdown file (AST) across all roots
 * - extract reference-style links
 * - resolve references to known IDs (case-insensitive)
 * - store file_links with lowercase IDs
 * - record missing references
 */
export async function indexMarkdownReferences(
  rootDirs: string | string[],
  db: Database,
  fileIds: Map<string, string>,
  ignorePatterns: string[] = []
): Promise<{ missingRefs: Array<{ file: string; ref: string }> }> {
  const roots = asRootDirs(rootDirs);
  const idLookup = new Map<string, string>();
  for (const id of fileIds.keys()) {
    idLookup.set(id.toLowerCase(), id);
  }

  // Clear existing link table
  await db.exec("DELETE FROM file_links");

  const missingRefs: Array<{ file: string; ref: string }> = [];

  for (const rootDir of roots) {
    for await (const fullPath of walkMarkdownFiles(rootDir, { ignorePatterns })) {
      const absPath = path.resolve(fullPath);
      const markdownText = await fs.readFile(fullPath, "utf8");
      const ast = await generateAstTree(markdownText);
      const { usages } = findRefs(ast);

      // Look up file ID (path stored as absolute)
      const row = await db.get<{ id: string }>(
        "SELECT id FROM markdown_files WHERE path = ?",
        absPath
      );
      if (!row) continue;

      const sourceId = row.id.toLowerCase();

      for (const usage of usages) {
        const refId = usage.ref.trim().toLowerCase();

        const targetRealId = idLookup.get(refId);

        if (targetRealId) {
          await db.run(
            `INSERT OR IGNORE INTO file_links (source_id, target_id)
             VALUES (?, ?)`,
            sourceId,
            targetRealId
          );
        } else {
          missingRefs.push({
            file: absPath,
            ref: usage.ref,
          });
        }
      }
    }
  }

  return { missingRefs };
}
