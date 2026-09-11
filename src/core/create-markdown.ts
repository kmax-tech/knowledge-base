import fs from "fs/promises";
import path from "path";
import yaml from "js-yaml";
import type { Database } from "sqlite";
import { generateUniqueId } from "./markdown-utils.js";
import { isValidHandle, slugifyHandle } from "./handle.js";

/**
 * Build a filesystem-safe filename from a title — same slug rule as the
 * handle grammar, so filename and derived handle stay aligned.
 */
function toSafeFilename(
  title: string,
  fallbackId: string,
  ext: string = "md",
  nameSuffix: string = ""
): string {
  const base = slugifyHandle(title) || fallbackId;
  const suffix = nameSuffix ? `-${slugifyHandle(nameSuffix)}` : "";
  return `${base}${suffix}.${ext.replace(/^\./, "")}`;
}

/**
 * First free name in `dir`, appending -1, -2, … on collision.
 *
 * Creating a note must never destroy one. Before this existed, a second note
 * with the same title silently overwrote the first one's FILE (fs.writeFile
 * truncates) while the DB kept pointing at the original id — losing the text
 * and desynchronising the row in one step. Both shell producers (new-note,
 * new-erklaert-note) had carried this loop for exactly that reason; folding
 * them into this writer is what made its absence reachable.
 */
async function firstFreePath(dir: string, filename: string): Promise<string> {
  const ext = path.extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  let candidate = path.join(dir, filename);
  for (let n = 1; ; n++) {
    try {
      await fs.access(candidate);
    } catch {
      return candidate;          // does not exist — take it
    }
    candidate = path.join(dir, `${stem}-${n}${ext}`);
  }
}

/**
 * Build the standard YAML header object.
 *
 * The handle is DERIVED from the title (docs/handle-standard.md), never the
 * title verbatim — that is how 31 space-carrying, unreferenceable handles
 * accumulated. An explicit handle must already conform; it is rejected (with
 * the conforming slug as a suggestion) rather than silently rewritten,
 * because the caller asked for something specific.
 */
function buildHeader(
  title: string,
  id: string,
  handle?: string,
  tags?: string[]
): Record<string, unknown> {
  if (handle !== undefined && !isValidHandle(handle)) {
    const suggestion = slugifyHandle(handle);
    throw new Error(
      `Invalid handle ${JSON.stringify(handle)} — must match the handle ` +
        `grammar (lowercase kebab, 2-40 chars, see docs/handle-standard.md)` +
        (suggestion ? `. Suggestion: "${suggestion}"` : "")
    );
  }
  return {
    title,
    handle: handle || slugifyHandle(title) || slugifyHandle(id),
    note_id: id,
    created_at: new Date().toISOString(),
    tags: tags || [],
  };
}

export interface CreateOptions {
  /** Print to stdout instead of writing a file */
  stdout?: boolean;
  /** Register file path in DB (false = path filled later by sync) */
  registerPath?: boolean;
  /** Append a `# Title` heading as body */
  includeHeading?: boolean;
  /** File extension without the dot (default "md"); "qmd" for Quarto notes */
  ext?: string;
  /** Slug appended to the filename stem, e.g. "erklaert" → foo-erklaert.qmd */
  nameSuffix?: string;
}

/**
 * Create a new Markdown file and register it in the DB.
 *
 * - registerPath=true (default): stores the relative path in DB immediately
 * - registerPath=false: stores path=NULL (filled on next sync)
 *
 * Order of operations is deliberate: the DB row goes in FIRST, so that a
 * colliding handle (UNIQUE index) aborts before a single byte is written. The
 * file is then created with the "wx" flag, which fails rather than truncates —
 * two independent guards against the same accident, because the caller is a
 * thought-catcher and destroying an existing note is worse than refusing a new
 * one. If the write does fail, the row is rolled back so no orphan remains.
 */
export async function createMarkdownFile(
  db: Database,
  dir: string,
  title: string,
  handle?: string,
  tags?: string[],
  options: CreateOptions = {}
): Promise<{ id: string; filePath: string; content: string }> {
  const {
    stdout = false,
    registerPath = true,
    includeHeading = false,
    ext = "md",
    nameSuffix = "",
  } = options;

  const id = await generateUniqueId(db);
  const header = buildHeader(title, id, handle, tags);

  let content = `---\n${yaml.dump(header)}---\n\n`;
  if (includeHeading) {
    content += `# ${title}\n\n`;
  }

  if (stdout) {
    process.stdout.write(content);
    return { id, filePath: "", content };
  }

  await fs.mkdir(dir, { recursive: true });
  const filePath = await firstFreePath(dir, toSafeFilename(title, id, ext, nameSuffix));
  const relPath = path.relative(process.cwd(), filePath);

  if (registerPath) {
    // Upsert on id only (not INSERT OR REPLACE): with the UNIQUE handle
    // index active, an alias conflict must raise, not silently replace the
    // other note's row.
    await db.run(
      `INSERT INTO markdown_files (id, path, title, handle)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         path = excluded.path,
         title = excluded.title,
         handle = excluded.handle`,
      id,
      relPath,
      header.title,
      header.handle
    );
  } else {
    await db.run(
      `INSERT INTO markdown_files (id, path, title, handle)
       VALUES (?, NULL, ?, ?)`,
      id,
      header.title,
      header.handle
    );
  }

  // "wx": create, never truncate. firstFreePath already picked a free name, so
  // reaching EEXIST here means another process won the race in between — which
  // must lose the note it would have destroyed, not the file that was there.
  try {
    await fs.writeFile(filePath, content, { encoding: "utf8", flag: "wx" });
  } catch (err) {
    await db.run(`DELETE FROM markdown_files WHERE id = ?`, id);
    throw err;
  }
  console.log(`📝 Created: ${filePath}`);

  return { id, filePath, content };
}

/**
 * Reserve a unique ID and return the header fields.
 * No file is created — the caller writes the content.
 */
export async function reserveId(
  db: Database,
  title: string,
  handle?: string,
  tags?: string[]
): Promise<{ id: string; header: Record<string, unknown> }> {
  const id = await generateUniqueId(db);
  const header = buildHeader(title, id, handle, tags);

  const result = await db.run(
    `INSERT INTO markdown_files (id, path, title, handle)
     VALUES (?, NULL, ?, ?)`,
    id,
    header.title,
    header.handle
  );

  if (result.changes === 0) {
    throw new Error(`Failed to reserve ID '${id}': insert had no effect`);
  }

  return { id, header };
}
