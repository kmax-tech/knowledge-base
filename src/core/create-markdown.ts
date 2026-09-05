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
function toSafeFilename(title: string, fallbackId: string): string {
  return `${slugifyHandle(title) || fallbackId}.md`;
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
}

/**
 * Create a new Markdown file and register it in the DB.
 *
 * - registerPath=true (default): stores the relative path in DB immediately
 * - registerPath=false: stores path=NULL (filled on next sync)
 */
export async function createMarkdownFile(
  db: Database,
  dir: string,
  title: string,
  handle?: string,
  tags?: string[],
  options: CreateOptions = {}
): Promise<{ id: string; filePath: string; content: string }> {
  const { stdout = false, registerPath = true, includeHeading = false } = options;

  const id = await generateUniqueId(db);
  const header = buildHeader(title, id, handle, tags);

  const filename = toSafeFilename(title, id);
  const filePath = path.join(dir, filename);

  let content = `---\n${yaml.dump(header)}---\n\n`;
  if (includeHeading) {
    content += `# ${title}\n\n`;
  }

  if (stdout) {
    process.stdout.write(content);
  } else {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, content, "utf8");
    console.log(`📝 Created: ${filePath}`);
  }

  const relPath = stdout ? null : path.relative(process.cwd(), filePath);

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
