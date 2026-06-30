#!/usr/bin/env tsx
import { createCommand, createIdOnlyCommand } from "./commands/creater.js";
import { updateLinksCommand } from "./commands/linker.js";
import { syncCommand } from "./commands/indexer.js";
import { serverCommand } from "./commands/server.js";
import { loadConfig } from "../core/config.js";
import { getDbConnection, closeDb } from "../core/db.js";

async function main() {
  const [, , command, ...args] = process.argv;

  const config = await loadConfig();
  const db = await getDbConnection(config.dbPath);

  try {
    switch (command) {
      case "create": {
        const stdout = args.includes("--stdout");
        const positional = args.filter((a) => !a.startsWith("--"));
        const [title, titleShort, dir] = positional;
        if (!title) {
          console.error("❌ Usage: tsx src/cli/main.ts create <title> [titleShort] [dir] [--stdout]");
          process.exit(1);
        }
        await createCommand(db, config, title, titleShort, dir, { stdout });
        break;
      }

      case "create-id": {
        const stdout = args.includes("--stdout");
        const positional = args.filter((a) => !a.startsWith("--"));
        const [title, titleShort, dir] = positional;
        if (!title) {
          console.error("❌ Usage: tsx src/cli/main.ts create-id <title> [titleShort] [dir] [--stdout]");
          process.exit(1);
        }
        await createIdOnlyCommand(db, config, title, titleShort, dir, { stdout });
        break;
      }

      case "sync": {
        await syncCommand(db, config);
        break;
      }

      case "update-links": {
        const [rawTarget, ...flags] = args;
        if (!rawTarget) {
          console.error("❌ Usage: tsx src/cli/main.ts update-links <file-or-dir> [--debug]");
          process.exit(1);
        }
        const debug = flags.includes("--debug");
        await updateLinksCommand(rawTarget.trim(), config.dbPath, { debug });
        break;
      }

      case "server": {
        const socketPath = args[0];
        await serverCommand(socketPath);
        break;
      }

      default: {
        console.log(`
🕸️ noteweave

Usage:
  tsx src/cli/main.ts <command> [options]

Commands:
  create <title> [short] [dir]   Create a markdown file + register path in DB
  create-id <title> [short] [dir] Create markdown file + register only ID (path later)
  sync                           Scan and sync markdown files with the database
  update-links <file-or-dir>     Update internal [id] links in Markdown files
  server [socket-path]           Start Unix socket server (default: /tmp/noteweave.sock)

Options:
  --stdout    Print generated markdown to stdout instead of writing a file
  --debug     Write results to <file>-debug.md instead of overwriting
`);
        process.exit(0);
      }
    }
  } finally {
    await closeDb();
  }
}

main().catch((err) => {
  console.error("❌ CLI Error:", err);
  process.exit(1);
});
