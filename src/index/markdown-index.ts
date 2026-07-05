// src/index/markdown-index.ts
//
// Sync pipeline in two strictly separated phases:
//
//   PLAN   read-only: walk all files, decide every note_id, collect titles
//          and handles — no file write, no DB write. The complete target
//          state exists in memory and can be VALIDATED before anything is
//          touched (duplicate handles abort here when enforcement is on).
//
//   APPLY  only for a valid plan: file writes first, then one DB
//          transaction that mirrors the plan. A crash between the two
//          leaves only the benign partial state (files carrying ids the DB
//          does not know yet — the next sync inserts them); the reverse
//          order would leave rows whose ids no file carries, which would
//          re-mint identities on the next run.
//
// --dry-run runs PLAN + validation and reports what APPLY would do.

import fs from "fs/promises";
import path from "path";
import type { Database } from "sqlite";

import {
  walkMarkdownFiles,
  generateAstTree,
  decideNoteId,
  writeNoteId,
} from "../core/markdown-utils.js";

import { findRefs } from "../core/reference-utils.js";

/**
 * Normalize a single root or array of roots into a string[]. Convenience for
 * backward-compatible call-sites.
 */
function asRootDirs(input: string | string[]): string[] {
  return typeof input === "string" ? [input] : input;
}

/** One file's slice of the sync plan. */
export interface PlanEntry {
  /** Absolute file path. */
  path: string;
  /** note_id as it will appear in the file (original case). */
  noteId: string;
  /** Lowercased id — the DB key. */
  normId: string;
  /** True when the file does not carry this id yet and needs a write. */
  needsIdWrite: boolean;
  title: string | null;
  handle: string | null;
}

export interface SyncPlan {
  entries: PlanEntry[];
}

export interface SyncOptions {
  /** Plan + validate only; report what apply would do, write nothing. */
  dryRun?: boolean;
}

/**
 * Orchestrates plan -> validate -> apply across one or more root directories.
 *
 * Multi-root support: stores ABSOLUTE paths in markdown_files.path so files
 * from different roots remain disambiguated.
 *
 * With the UNIQUE handle index active, duplicate handles in the plan abort
 * BEFORE any file or DB mutation. On a legacy corpus (no index yet) they
 * are tolerated and reported after apply, exactly as before.
 */
export async function scanAndStoreMarkdownIds(
  rootDirs: string | string[],
  db: Database,
  ignorePatterns: string[] = [],
  options: SyncOptions = {}
): Promise<void> {
  const roots = asRootDirs(rootDirs);

  console.log("Phase 1 -- Planning (read-only)...");
  const plan = await planIndex(roots, db, ignorePatterns);
  const planDuplicates = findPlanDuplicateHandles(plan.entries);
  planDuplicates.push(...(await findReservedHandleConflicts(db, plan)));
  const enforcing = await handleUniqueIndexExists(db);

  if (planDuplicates.length > 0 && enforcing) {
    // Strict mode: fail while nothing has been touched yet.
    const listing = planDuplicates
      .map((d) => `  "${d.handle}":\n    ${d.paths.join("\n    ")}`)
      .join("\n");
    throw new Error(
      `Duplicate handle aliases in the plan — aborting before any write:\n` +
        `${listing}\n` +
        `Fix: keep the original alias on one note, disambiguate the other(s) ` +
        `in their frontmatter, then re-run sync.`
    );
  }

  const idWrites = plan.entries.filter((e) => e.needsIdWrite);
  const wouldPrune = await countPruneCandidates(db, plan);

  if (options.dryRun) {
    console.log(`\nDry-run — plan for ${plan.entries.length} note(s):`);
    console.log(`  note_id injections needed: ${idWrites.length}`);
    for (const e of idWrites.slice(0, 20)) {
      console.log(`    - ${e.path} <- ${e.noteId}`);
    }
    if (idWrites.length > 20) console.log(`    ... ${idWrites.length - 20} more`);
    console.log(`  stale DB rows that would be pruned: ${wouldPrune}`);
    warnDuplicates(planDuplicates);
    console.log("Nothing was written (dry-run).");
    return;
  }

  console.log("Phase 2 -- Applying...");
  const { missingRefs, duplicates, pruned } = await applyIndex(
    db,
    plan,
    roots,
    ignorePatterns
  );

  if (idWrites.length > 0) {
    console.log(`✍️  Injected note_id into ${idWrites.length} file(s).`);
  }
  if (pruned > 0) {
    console.log(`🧹 Pruned ${pruned} stale row(s) for files no longer present.`);
  }
  warnDuplicates(duplicates);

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
}

/**
 * PLAN phase — strictly read-only.
 *
 * Walks all roots, decides every note_id (moves keep their identity, copies
 * and in-plan id collisions get fresh ones — see decideNoteId) and collects
 * title/handle per file. No file or DB write happens here.
 */
export async function planIndex(
  rootDirs: string | string[],
  db: Database,
  ignorePatterns: string[] = []
): Promise<SyncPlan> {
  const roots = asRootDirs(rootDirs);
  const plannedIds = new Set<string>();
  const entries: PlanEntry[] = [];

  for (const rootDir of roots) {
    for await (const fullPath of walkMarkdownFiles(rootDir, { ignorePatterns })) {
      const decision = await decideNoteId(fullPath, db, plannedIds);
      if (!decision) continue;

      const normId = String(decision.id).toLowerCase();
      plannedIds.add(normId);
      entries.push({
        path: path.resolve(fullPath),
        noteId: decision.id,
        normId,
        needsIdWrite: decision.needsIdWrite,
        title: decision.header.title || null,
        // Fallback: notes not yet migrated still carry the legacy
        // `title_short` field (renamed to `handle` 2026-07).
        handle: decision.header.handle || decision.header.title_short || null,
      });
    }
  }

  return { entries };
}

/**
 * APPLY phase — only called with a validated plan.
 *
 * Order matters: file writes first, then one DB transaction that mirrors the
 * plan (prune stale rows BEFORE the upserts so a dead/renamed file's row
 * cannot trip the UNIQUE handle index, then upserts, link rebuild, and index
 * activation once the corpus is clean).
 *
 * Side effects: rewrites files that need a note_id; mutates the DB.
 */
export async function applyIndex(
  db: Database,
  plan: SyncPlan,
  rootDirs: string | string[],
  ignorePatterns: string[] = []
): Promise<{
  missingRefs: Array<{ file: string; ref: string }>;
  duplicates: HandleDuplicate[];
  pruned: number;
}> {
  const roots = asRootDirs(rootDirs);

  // 1. Files first: a crash after this point leaves ids the DB does not know
  //    yet — the self-healing partial state (the next sync inserts them).
  for (const entry of plan.entries) {
    if (entry.needsIdWrite) {
      await writeNoteId(entry.path, entry.noteId);
    }
  }

  // 2. DB mirrors the plan, atomically.
  await db.exec("BEGIN TRANSACTION");
  try {
    const planIds = new Set(plan.entries.map((e) => e.normId));
    const pruned = await pruneStaleRows(db, planIds);

    // The plan is valid as a FINAL state, but upserting row by row can pass
    // through invalid intermediate states: note A takes the handle that
    // note B's not-yet-updated row still holds (e.g. after a handle was
    // reassigned between two files). Clearing the handles of all surviving
    // rows first makes every intermediate state conflict-free — the partial
    // UNIQUE index ignores NULL, and the upserts below set the final values.
    // (A crash here leaves NULL handles; the next sync rewrites them — the
    // usual self-healing derived state.)
    await db.run(
      "UPDATE markdown_files SET handle = NULL WHERE path IS NOT NULL"
    );

    for (const entry of plan.entries) {
      // Upsert on id only. Deliberately NOT `INSERT OR REPLACE`: with the
      // UNIQUE handle index active, REPLACE would silently DELETE the other
      // note's row on an alias conflict — this form raises instead (the
      // plan validation should have caught it; this is the double bottom).
      try {
        await db.run(
          `INSERT INTO markdown_files (id, path, title, handle)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             path = excluded.path,
             title = excluded.title,
             handle = excluded.handle`,
          entry.normId,
          entry.path,
          entry.title,
          entry.handle
        );
      } catch (err) {
        throw new Error(
          `Failed to index ${entry.path}: ${err instanceof Error ? err.message : err}` +
            ` (a UNIQUE failure on handle means this alias is already taken ` +
            `by another note — disambiguate it in the frontmatter)`,
          { cause: err }
        );
      }
    }

    const fileIds = new Map(plan.entries.map((e) => [e.normId, e.path]));
    const { missingRefs } = await indexMarkdownReferences(
      roots,
      db,
      fileIds,
      ignorePatterns
    );

    const duplicates = await findDuplicateHandles(db);
    if (duplicates.length === 0) {
      // Corpus is clean -> activate structural enforcement. From here on a
      // duplicate handle aborts the sync in the plan phase instead of being
      // tolerated and warned about.
      await ensureHandleUniqueIndex(db);
    }

    await db.exec("COMMIT");
    return { missingRefs, duplicates, pruned };
  } catch (err) {
    await db.exec("ROLLBACK");
    throw err;
  }
}

/** Group the plan's handles and return those claimed by more than one file. */
export function findPlanDuplicateHandles(entries: PlanEntry[]): HandleDuplicate[] {
  const byHandle = new Map<string, string[]>();
  for (const e of entries) {
    const alias = e.handle?.trim();
    if (!alias) continue;
    if (!byHandle.has(alias)) byHandle.set(alias, []);
    byHandle.get(alias)!.push(e.path);
  }
  return [...byHandle.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([handle, paths]) => ({ handle, paths: paths.sort() }))
    .sort((a, b) => a.handle.localeCompare(b.handle));
}

/**
 * Handles claimed by the plan that are already held by path-NULL rows
 * (pending `create-id` reservations). Those rows survive pruning by design,
 * so a colliding plan entry would hit the UNIQUE index during apply — the
 * plan validation must see them too.
 */
async function findReservedHandleConflicts(
  db: Database,
  plan: SyncPlan
): Promise<HandleDuplicate[]> {
  const reserved = await db.all<{ id: string; handle: string }[]>(
    "SELECT id, handle FROM markdown_files " +
      "WHERE path IS NULL AND handle IS NOT NULL AND TRIM(handle) != ''"
  );
  if (reserved.length === 0) return [];
  const byHandle = new Map(reserved.map((r) => [r.handle.trim(), r.id]));
  const conflicts: HandleDuplicate[] = [];
  for (const e of plan.entries) {
    const alias = e.handle?.trim();
    if (!alias) continue;
    const reservedId = byHandle.get(alias);
    if (reservedId) {
      conflicts.push({
        handle: alias,
        paths: [e.path, `(create-id reservation: ${reservedId})`],
      });
    }
  }
  return conflicts;
}

/** How many DB rows the apply phase would prune for this plan. */
async function countPruneCandidates(db: Database, plan: SyncPlan): Promise<number> {
  const planIds = new Set(plan.entries.map((e) => e.normId));
  const rows = await db.all<{ id: string }[]>(
    "SELECT id FROM markdown_files WHERE path IS NOT NULL"
  );
  return rows.filter((r) => !planIds.has(r.id)).length;
}

function warnDuplicates(duplicates: HandleDuplicate[]): void {
  if (duplicates.length === 0) return;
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

const HANDLE_UNIQUE_INDEX = "ux_markdown_files_handle";

/** True once the partial UNIQUE index on handle exists (enforcement active). */
export async function handleUniqueIndexExists(db: Database): Promise<boolean> {
  const existing = await db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?",
    HANDLE_UNIQUE_INDEX
  );
  return Boolean(existing);
}

/**
 * Create the partial UNIQUE index on handle (idempotent).
 *
 * Called by sync only once the corpus has no duplicate aliases, so legacy
 * databases keep working (warn-only) until they are clean — at which point
 * enforcement activates automatically and permanently. Returns true if the
 * index was newly created.
 */
export async function ensureHandleUniqueIndex(db: Database): Promise<boolean> {
  if (await handleUniqueIndexExists(db)) return false;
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
 * Remove markdown_files rows whose id is not part of the current plan.
 *
 * The DB is a derived mirror of the scanned roots: a row for a deleted or
 * moved-away file — or for a file whose note_id was replaced — must not
 * survive the sync that no longer yields its id. Runs BEFORE the upserts so
 * a stale row can never trip the UNIQUE handle index against a live note.
 * Rows with a NULL path are kept: those are pending `create-id`
 * registrations whose file does not exist yet by design.
 * (file_links needs no treatment here; the link rebuild recreates it.)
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
 * reference-db.ts).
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
 * Link rebuild (runs inside the apply transaction):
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
