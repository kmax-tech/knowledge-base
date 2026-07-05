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
    // Pre-prune rows whose file is gone from disk BEFORE indexing: a moved
    // note re-enters under its new path with the same note_id/handle, and the
    // stale old-path row would otherwise trip the UNIQUE handle index mid-pass.
    const dead = await pruneDeadPaths(db);
    if (dead > 0) {
      console.log(`🧹 Pruned ${dead} row(s) whose file no longer exists.`);
    }

    console.log("Pass 1 -- Collecting IDs...");
    const allIds = await indexAllMarkdownFiles(roots, db, ignorePatterns);

    const pruned = await pruneStaleRows(db, new Set(allIds.keys()));
    if (pruned > 0) {
      console.log(`🧹 Pruned ${pruned} stale row(s) for files no longer present.`);
    }

    console.log("Pass 2 -- Resolving references...");
    const { missingRefs } = await indexMarkdownReferences(
      roots,
      db,
      allIds,
      ignorePatterns
    );

    const duplicates = await findDuplicateHandles(db);
    if (duplicates.length === 0) {
      // Corpus is clean -> activate structural enforcement. From here on a
      // duplicate handle fails the insert in pass 1 instead of being
      // tolerated and warned about.
      await ensureHandleUniqueIndex(db);
    }

    await db.exec("COMMIT");

    if (duplicates.length > 0) {
      console.warn(
        `\n⚠️ Duplicate handle aliases — [refs] to these are ambiguous ` +
          `and update-links will refuse them:`
      );
      for (const dup of duplicates) {
        console.warn(`  "${dup.handle}":`);
        for (const p of dup.paths) console.warn(`    - ${p}`);
      }
      console.warn(
        `Fix: keep the original alias on one note, disambiguate the other(s), ` +
          `then re-run sync.\n`
      );
    }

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

const HANDLE_UNIQUE_INDEX = "ux_markdown_files_handle";

/**
 * Create the partial UNIQUE index on handle (idempotent).
 *
 * Called by sync only once the corpus has no duplicate aliases, so legacy
 * databases keep working (warn-only) until they are clean — at which point
 * enforcement activates automatically and permanently. Returns true if the
 * index was newly created.
 */
export async function ensureHandleUniqueIndex(db: Database): Promise<boolean> {
  const existing = await db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?",
    HANDLE_UNIQUE_INDEX
  );
  if (existing) return false;
  await db.exec(
    `CREATE UNIQUE INDEX ${HANDLE_UNIQUE_INDEX}
     ON markdown_files(handle)
     WHERE handle IS NOT NULL AND TRIM(handle) != ''`
  );
  console.log(
    "🔒 handle UNIQUE index created — future duplicates fail at insert."
  );
  return true;
}

/**
 * Remove rows whose recorded file no longer exists on disk.
 *
 * Runs BEFORE pass 1 (unlike pruneStaleRows, which needs the scan result):
 * a moved note keeps note_id and handle but changes path, so its stale
 * old-path row must be gone before the new path is inserted — otherwise the
 * UNIQUE handle index rejects the insert mid-pass. Rows with a NULL path
 * (pending create-id registrations) are untouched.
 *
 * Returns the number of pruned rows.
 */
export async function pruneDeadPaths(db: Database): Promise<number> {
  const rows = await db.all<{ id: string; path: string }[]>(
    "SELECT id, path FROM markdown_files WHERE path IS NOT NULL"
  );
  let pruned = 0;
  for (const r of rows) {
    try {
      await fs.access(r.path);
    } catch {
      await db.run("DELETE FROM markdown_files WHERE id = ?", r.id);
      pruned++;
    }
  }
  return pruned;
}

/**
 * Remove markdown_files rows whose id was not seen by the current scan.
 *
 * The DB is a derived mirror of the scanned roots: a row for a deleted file —
 * or for a file whose note_id was replaced — must not survive the sync that no
 * longer yields its id; it would otherwise haunt duplicate checks and [ref]
 * resolution indefinitely. Rows with a NULL path are kept: those are pending
 * `create-id` registrations whose file does not exist yet by design.
 * (file_links needs no treatment here; pass 2 rebuilds it from scratch.)
 *
 * Returns the number of pruned rows.
 */
export async function pruneStaleRows(
  db: Database,
  seenIds: Set<string>
): Promise<number> {
  const rows = await db.all<{ id: string }[]>(
    "SELECT id FROM markdown_files WHERE path IS NOT NULL"
  );
  const stale = rows.filter((r) => !seenIds.has(r.id));
  for (const r of stale) {
    await db.run("DELETE FROM markdown_files WHERE id = ?", r.id);
  }
  return stale.length;
}

export interface HandleDuplicate {
  handle: string;
  paths: string[];
}

/**
 * Find handle values shared by more than one row in markdown_files.
 *
 * These make [alias] references ambiguous (see assertUnambiguousRefs in
 * reference-db.ts). Note: markdown_files rows are never garbage-collected, so
 * a duplicate can also stem from a stale row of a deleted file.
 */
export async function findDuplicateHandles(
  db: Database
): Promise<HandleDuplicate[]> {
  const rows = await db.all<{ handle: string; paths: string }[]>(`
    SELECT handle, GROUP_CONCAT(path, char(10)) AS paths
    FROM markdown_files
    WHERE handle IS NOT NULL AND TRIM(handle) != ''
    GROUP BY handle
    HAVING COUNT(*) > 1
    ORDER BY handle
  `);
  return rows.map((r) => ({
    handle: r.handle,
    paths: r.paths.split("\n").sort(),
  }));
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

      // Upsert on id only. Deliberately NOT `INSERT OR REPLACE`: with the
      // UNIQUE handle index active, REPLACE would silently DELETE the
      // other note's row on an alias conflict — this form raises instead.
      try {
        await db.run(
          `INSERT INTO markdown_files (id, path, title, handle)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             path = excluded.path,
             title = excluded.title,
             handle = excluded.handle`,
          normId,
          absPath,
          header.title || null,
          // Fallback: notes not yet migrated still carry the legacy
          // `title_short` field (renamed to `handle` 2026-07).
          header.handle || header.title_short || null
        );
      } catch (err) {
        throw new Error(
          `Failed to index ${absPath}: ${err instanceof Error ? err.message : err}` +
            ` (a UNIQUE failure on handle means this alias is already taken ` +
            `by another note — disambiguate it in the frontmatter)`,
          { cause: err }
        );
      }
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
