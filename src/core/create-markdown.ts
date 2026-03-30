import fs from "fs/promises";
import path from "path";
import yaml from "js-yaml";
import { nanoid } from "nanoid";
import type { Database } from "sqlite";
import { generateUniqueId } from "./markdown-utils.js"; // ✅ from your core


/**
 * Create a new Markdown file and register it fully in the DB.
 * If `stdout` is true, prints content to stdout instead of writing a file.
 */
export async function createMarkdownFile(
  db: Database,
  dir: string,
  title: string,
  titleShort?: string,
  tags?: string[],
  options?: { stdout?: boolean }
): Promise<{ id: string; filePath: string; content: string }> {
  // generate a unique short ID and timestamp
  const mdId = await generateUniqueId(db);
  const createdAt = new Date().toISOString();

  // create a safe, filesystem-friendly filename
  const safeTitle = title
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();

  const filename = `${safeTitle || mdId}.md`;
  const filePath = path.join(dir, filename);

  // construct YAML header
  const header = {
    title,
    title_short: titleShort || title,
    id: mdId,
    created_at: createdAt,
    tags: tags || [],
  };

  const content = `---\n${yaml.dump(header)}---\n\n`;

  if (options?.stdout) {
    process.stdout.write(content);
  } else {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, content, "utf8");
    console.log(`📝 Created new Markdown file: ${filePath}`);
  }

  // store metadata in DB
  const relPath = options?.stdout ? null : path.relative(process.cwd(), filePath);
  await db.run(
    `INSERT OR REPLACE INTO markdown_files (id, path, title, title_short)
     VALUES (?, ?, ?, ?)`,
    mdId,
    relPath,
    header.title,
    header.title_short
  );

  return { id: mdId, filePath, content };
}

/**
 * Reserve a unique ID and return the base header fields.
 * Registers only the ID in the DB (path=NULL, filled later by sync).
 * No file is created — the caller is responsible for writing.
 */
export async function reserveId(
  db: Database,
  title: string,
  titleShort?: string,
  tags?: string[]
): Promise<{ id: string; header: Record<string, unknown> }> {
  const id = await generateUniqueId(db);
  const createdAt = new Date().toISOString();

  const header: Record<string, unknown> = {
    title,
    title_short: titleShort || title,
    id,
    created_at: createdAt,
    tags: tags || [],
  };

  await db.run(
    `INSERT OR IGNORE INTO markdown_files (id, path, title, title_short)
     VALUES (?, NULL, ?, ?)`,
    id,
    title,
    titleShort || title
  );

  return { id, header };
}

/**
 * Create a Markdown file and register only the ID in the DB.
 * If `stdout` is true, prints content to stdout instead of writing a file.
 */
export async function createMarkdownFileRegisterIdOnly(
  db: Database,
  dir: string,
  title: string,
  titleShort?: string,
  tags?: string[],
  options?: { stdout?: boolean }
): Promise<{ id: string; filePath: string; content: string }> {
  // create new short ID and timestamp
  const id = nanoid(8);
  const createdAt = new Date().toISOString();

  // generate filename
  const safeTitle = title
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();

  const filename = `${safeTitle || id}.md`;
  const filePath = path.join(dir, filename);

  // construct YAML header
  const header = {
    title,
    title_short: titleShort || title,
    id,
    created_at: createdAt,
    tags: tags || [],
  };

  const yamlHeader = `---\n${yaml.dump(header)}---\n\n`;
  const body = `# ${title}\n\n`;
  const content = yamlHeader + body;

  if (options?.stdout) {
    // print to stdout instead of writing a file
    process.stdout.write(content);
  } else {
    // ensure the directory exists and write the file
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, content, "utf8");
    console.log(`📝 Created note "${title}"`);
    console.log(`📦 Registered ID '${id}' in DB (path pending)`);
  }

  // register only ID + metadata (path can be updated later)
  await db.run(
    `INSERT OR IGNORE INTO markdown_files (id, path, title, title_short)
     VALUES (?, NULL, ?, ?)`,
    id,
    header.title,
    header.title_short
  );

  return { id, filePath, content };
}
