// src/cli/commands/linker.ts
import path from "path";
import { updateMarkdownTarget } from "../../update/update-markdown-references.js";

export async function updateLinksCommand(
  targetPath: string,
  dbPath: string,
  options: { debug?: boolean; ignorePatterns?: string[] } = {}
): Promise<void> {
  await updateMarkdownTarget(targetPath, dbPath, options);
}

// CLI entry point
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.length < 4) {
    console.error("Usage: tsx linker.ts <file-or-dir> <dbPath> [--debug]");
    process.exit(1);
  }

  const [, , rawTarget = "", rawDbPath = "", ...rest] = process.argv;
  const targetPath = path.resolve(rawTarget);
  const dbPath = path.resolve(rawDbPath);
  const debug = rest.includes("--debug");

  updateMarkdownTarget(targetPath, dbPath, { debug }).catch((err) => {
    console.error("❌ Error updating markdown:", err);
    process.exit(1);
  });
}
