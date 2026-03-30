#!/usr/bin/env tsx
import { createCommand, createIdOnlyCommand } from "./commands/creater.js";
import { updateLinksCommand } from "./commands/linker.js";
import { main as syncCommand } from "./commands/indexer.js";
import { serverCommand } from "./commands/server.js";
import { loadConfig } from "../core/config.js";
import { getDbConnection, closeDb, initDb } from "../core/db.js";

async function main() {
  const [, , command, ...args] = process.argv;

  // Load configuration and open shared DB connection (if needed)
  const config = await loadConfig();
  const db = await getDbConnection(config.dbPath);

  // Ensure DB schema exists for any command that touches it
  await initDb(db);

  try {
    switch (command) {
      /**
       * === Create Command (Full Registration) ===
       * Creates a markdown file and registers both ID + path in DB.
       */
      case "create": {
        const stdout = args.includes("--stdout");
        const positional = args.filter((a) => !a.startsWith("--"));
        const [title, titleShort, dir] = positional;
        if (!title) {
          console.error(
            "❌ Usage: tsx src/cli/index.ts create <title> [titleShort] [dir] [--stdout]"
          );
          process.exit(1);
        }
        await createCommand(title, titleShort, dir, { stdout });
        break;
      }

      /**
       * === Create-ID Command (ID Only) ===
       * Creates a markdown file and registers only the ID (path filled later by sync).
       */
      case "create-id": {
        const stdout = args.includes("--stdout");
        const positional = args.filter((a) => !a.startsWith("--"));
        const [title, titleShort, dir] = positional;
        if (!title) {
          console.error(
            "❌ Usage: tsx src/cli/index.ts create-id <title> [titleShort] [dir] [--stdout]"
          );
          process.exit(1);
        }
        await createIdOnlyCommand(title, titleShort, dir, { stdout });
        break;
      }

      /**
       * === Sync Command ===
       * Scans all markdowns, ensures IDs, updates DB records.
       */
      case "sync": {
        await syncCommand();
        break;
      }

      /**
       * === Update Links Command ===
       * Updates internal markdown [id] links based on DB mappings.
       *
       * Usage:
       *   tsx src/cli/index.ts update-links <file-or-dir> [--debug]
       */
      case "update-links": {
        const [rawTarget, ...flags] = args;
        if (!rawTarget) {
          console.error(
            "❌ Usage: tsx src/cli/index.ts update-links <file-or-dir> [--debug]"
          );
          process.exit(1);
        }

        const targetPath = rawTarget.trim();
        const debug = flags.includes("--debug");

        await updateLinksCommand(targetPath, config.dbPath, { debug });
        break;
      }

      /**
       * === Server Command ===
       * Starts a Unix socket server for fast programmatic access.
       */
      case "server": {
        const socketPath = args[0];
        await serverCommand(socketPath);
        break;
      }

      /**
       * === Default: Help Message ===
       */
      default: {
        console.log(`
🪶 Markdown CLI

Usage:
  tsx src/cli/index.ts <command> [options]

Commands:
  create <title> [short]       Create a markdown file + register path in DB
  create-id <title> [short]    Create markdown file + register only ID (path later)
  sync                         Scan and sync markdown files with the database
  update-links <file-or-dir>   Update internal [id] links in Markdown files
  server [socket-path]         Start Unix socket server (default: /tmp/remark-refs.sock)

Options:
  --stdout                     Print generated markdown to stdout instead of writing a file
  --debug                      Write results to <file>-debug.md instead of overwriting

Examples:
  tsx src/cli/index.ts create "My New Note"
  tsx src/cli/index.ts create "My New Note" --stdout
  tsx src/cli/index.ts create-id "Quick Draft"
  tsx src/cli/index.ts sync
  tsx src/cli/index.ts update-links ./notes/example.md --debug
  tsx src/cli/index.ts server /tmp/remark-refs.sock
`);
        process.exit(0);
      }
    } // ✅ closes switch
  } finally {
    await closeDb();
  } // ✅ closes try/finally
}

main().catch((err) => {
  console.error("❌ CLI Error:", err);
  process.exit(1);
});
