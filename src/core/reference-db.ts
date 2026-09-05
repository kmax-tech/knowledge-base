// src/core/db-lookup.ts

import { getDbConnection } from "./db.js";
import path from "path";
import type { DbEntry } from "./types.js";
import type { RefInfoMap } from "./types.js";

/**
 * Bulk-resolves all reference identifiers at once using the database.
 *
 * Matches, in this order of precedence:
 *   - markdown_files.id
 *   - markdown_files.handle
 *   - handle_aliases.alias (retired handles that keep resolving — rename
 *     safety, see docs/handle-standard.md)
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
  let aliasRows: AliasRow[];

  if (referenceIds.length === 0) {
    rows = await db.all<DbEntry[]>(
      "SELECT id, path, handle FROM markdown_files"
    );
    aliasRows = await db.all<AliasRow[]>(ALIAS_QUERY_ALL);
  } else {
    const placeholders = idsExact.map(() => "?").join(",");
    const query = `
      SELECT id, path, handle
      FROM markdown_files
      WHERE id IN (${placeholders})
         OR handle IN (${placeholders})
    `;
    rows = await db.all<DbEntry[]>(query, [...idsExact, ...idsExact]);
    aliasRows = await db.all<AliasRow[]>(
      `${ALIAS_QUERY_ALL} WHERE ha.alias IN (${placeholders})`,
      idsExact
    );
  }

  // Refuse to guess: a requested ref whose handle is shared by several
  // notes — or that matches both a handle and another note's alias —
  // would silently resolve to whichever row the DB returned first.
  assertUnambiguousRefs(rows, aliasRows, idsExact);

  return rowsToRefInfoMap(rows, aliasRows, currentFileDir);
}

interface AliasRow {
  alias: string;
  id: string;
  path: string | null;
  handle: string | null;
}

const ALIAS_QUERY_ALL = `
  SELECT ha.alias AS alias, mf.id AS id, mf.path AS path, mf.handle AS handle
  FROM handle_aliases ha
  JOIN markdown_files mf ON mf.id = ha.id
`;

/**
 * Throws if any requested identifier matches a handle that is used by
 * more than one indexed note (distinct paths). The uniqueness invariant is
 * normally enforced at note creation (scrinium) and reported by `sync`; this
 * is the last line of defense so an ambiguous [alias] never silently links
 * to an arbitrary note.
 */
function assertUnambiguousRefs(
  rows: DbEntry[],
  aliasRows: AliasRow[],
  requestedIds: string[]
): void {
  if (requestedIds.length === 0) return;

  const pathsByHandle = new Map<string, Set<string>>();
  const claim = (token: string, notePath: string | null) => {
    if (!token || !notePath) return;
    if (!pathsByHandle.has(token)) pathsByHandle.set(token, new Set());
    pathsByHandle.get(token)!.add(path.resolve(notePath));
  };
  for (const row of rows) {
    claim(row.handle?.trim() ?? "", row.path);
  }
  // An alias that points at a different note than a same-named handle makes
  // the token ambiguous too (sync reports this as a plan finding; this is
  // the double bottom at lookup time).
  for (const row of aliasRows) {
    claim(row.alias.trim().toLowerCase(), row.path);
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
function rowsToRefInfoMap(
  rows: DbEntry[],
  aliasRows: AliasRow[],
  currentFileDir: string
): RefInfoMap {
  const infoMap: RefInfoMap = {};

  // Aliases resolve like handles but never shadow one: id and handle
  // entries win (added below), alias keys only fill remaining gaps —
  // and they display as the note's CURRENT handle, so a [[old-name]]
  // renders with the new name after a rename.
  const aliasEntries: AliasRow[] = aliasRows;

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

  for (const row of aliasEntries) {
    const aliasRef = row.alias.trim().toLowerCase();
    if (infoMap[aliasRef] || !row.path) continue;

    const absPath = path.resolve(row.path);
    let relPath = path.relative(currentFileDir, absPath);
    relPath = relPath.split(path.sep).join("/");
    if (!relPath.startsWith(".") && !relPath.startsWith("/")) {
      relPath = "./" + relPath;
    }
    const baseName = path.basename(row.path, path.extname(row.path));
    const fileTitle = baseName.replace(/[-_]+/g, " ").trim();
    const display = row.handle?.trim() || fileTitle || row.id;

    infoMap[aliasRef] = { title: display, handle: display, url: relPath };
  }

  return infoMap;
}