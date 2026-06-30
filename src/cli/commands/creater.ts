import path from "path";
import type { Database } from "sqlite";
import type { Config } from "../../core/config.js";
import { createMarkdownFile } from "../../core/create-markdown.js";

/**
 * Full creation: creates markdown file + registers ID and path in DB.
 */
export async function createCommand(
  db: Database,
  config: Config,
  title: string,
  titleShort?: string,
  dir?: string,
  options?: { stdout?: boolean }
) {
  const outDir = dir || path.join(config.rootDir, "notes");
  await createMarkdownFile(db, outDir, title, titleShort, undefined, {
    stdout: options?.stdout ?? false,
    registerPath: true,
  });
}

/**
 * ID-only creation: creates markdown file, registers only ID (path filled by sync).
 */
export async function createIdOnlyCommand(
  db: Database,
  config: Config,
  title: string,
  titleShort?: string,
  dir?: string,
  options?: { stdout?: boolean }
) {
  const outDir = dir || path.join(config.rootDir, "notes");
  await createMarkdownFile(db, outDir, title, titleShort, undefined, {
    stdout: options?.stdout ?? false,
    registerPath: false,
    includeHeading: true,
  });
}
