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
 *   - markdown_files.title_short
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
      "SELECT id, path, title_short FROM markdown_files"
    );
  } else {
    const placeholders = idsExact.map(() => "?").join(",");
    const query = `
      SELECT id, path, title_short
      FROM markdown_files
      WHERE id IN (${placeholders})
         OR title_short IN (${placeholders})
    `;
    rows = await db.all<DbEntry[]>(query, [...idsExact, ...idsExact]);
  }

  return rowsToRefInfoMap(rows, currentFileDir);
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

    const title = row.title_short?.trim() || fileTitle || refId;

    // title_short is now guaranteed to be a string too
    const title_short = row.title_short?.trim() || title;

    infoMap[refId] = {
      title,
      title_short,
      url: relPath,
    };

    // Also support referencing by title_short
    if (row.title_short) {
      const shortRef = row.title_short.trim();
      if (!infoMap[shortRef]) {
        infoMap[shortRef] = {
          title,
          title_short,
          url: relPath,
        };
      }
    }
  }

  return infoMap;
}