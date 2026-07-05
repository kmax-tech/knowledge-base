// src/core/db-lookup.ts

import { getDbConnection } from "./db.js";
import path from "path";
import type { DbEntry } from "./types.js";
import type { RefInfoMap } from "./types.js";

/**
 * Bulk-resolves all reference identifiers at once using the database.
 *
 * Matches both:
 *   - markdown_files.id
 *   - markdown_files.handle
 * case-insensitive.
 *
 * Returns a dictionary:
 *   {
 *     refId: { title, url }
 *   }
 */
export async function getInfoForRefs(
  dbPath: string,
  referenceIds: string[],
  currentFileDir: string
): Promise<RefInfoMap> {
  const db = await getDbConnection(dbPath);

  // keep IDs exactly as provided
  const idsExact = referenceIds;

  let rows: DbEntry[];

  if (referenceIds.length === 0) {
    rows = await db.all<DbEntry[]>(
      "SELECT id, path, handle FROM markdown_files"
    );
  } else {
    const placeholders = idsExact.map(() => "?").join(",");
    const query = `
      SELECT id, path, handle
      FROM markdown_files
      WHERE id IN (${placeholders})
         OR handle IN (${placeholders})
    `;
    rows = await db.all<DbEntry[]>(query, [...idsExact, ...idsExact]);
  }

  // Refuse to guess: a requested ref whose handle is shared by several
  // notes would silently resolve to whichever row the DB returned first.
  assertUnambiguousRefs(rows, idsExact);

  return rowsToRefInfoMap(rows, currentFileDir);
}

/**
 * Throws if any requested identifier matches a handle that is used by
 * more than one indexed note (distinct paths). The uniqueness invariant is
 * normally enforced at note creation (scrinium) and reported by `sync`; this
 * is the last line of defense so an ambiguous [alias] never silently links
 * to an arbitrary note.
 */
function assertUnambiguousRefs(rows: DbEntry[], requestedIds: string[]): void {
  if (requestedIds.length === 0) return;

  const pathsByHandle = new Map<string, Set<string>>();
  for (const row of rows) {
    const alias = row.handle?.trim();
    if (!alias || !row.path) continue;
    if (!pathsByHandle.has(alias)) pathsByHandle.set(alias, new Set());
    pathsByHandle.get(alias)!.add(path.resolve(row.path));
  }

  const conflicts: string[] = [];
  for (const ref of new Set(requestedIds)) {
    const paths = pathsByHandle.get(ref);
    if (paths && paths.size > 1) {
      conflicts.push(
        `  [${ref}] matches ${paths.size} notes:\n    ${[...paths].sort().join("\n    ")}`
      );
    }
  }

  if (conflicts.length > 0) {
    throw new Error(
      `Ambiguous reference(s) — handle is not unique, refusing to guess:\n` +
        `${conflicts.join("\n")}\n` +
        `Fix: keep the original alias on one note, disambiguate the other(s) ` +
        `in their frontmatter, then re-run sync.`
    );
  }
}

/**
 * Converts DB rows into a unified RefInfoMap
 *
 * Example output:
 * {
 *    "foo": { title: "Foo", url: "./path/foo.md" },
 *    "bar": { title: "Bar Title", url: "../bar/index.md" }
 * }
 */
function rowsToRefInfoMap(rows: DbEntry[], currentFileDir: string): RefInfoMap {
  const infoMap: RefInfoMap = {};

  for (const row of rows) {
    if (!row.id || !row.path) continue;

    const refId = row.id;

    const absPath = path.resolve(row.path);
    let relPath = path.relative(currentFileDir, absPath);
    relPath = relPath.split(path.sep).join("/");

    if (!relPath.startsWith(".") && !relPath.startsWith("/")) {
      relPath = "./" + relPath;
    }

    // ALWAYS produce a valid title
    const baseName = path.basename(row.path, path.extname(row.path));
    const fileTitle = baseName.replace(/[-_]+/g, " ").trim();

    const title = row.handle?.trim() || fileTitle || refId;

    // handle is now guaranteed to be a string too
    const handle = row.handle?.trim() || title;

    infoMap[refId] = {
      title,
      handle,
      url: relPath,
    };

    // Also support referencing by handle
    if (row.handle) {
      const shortRef = row.handle.trim();
      if (!infoMap[shortRef]) {
        infoMap[shortRef] = {
          title,
          handle,
          url: relPath,
        };
      }
    }
  }

  return infoMap;
}