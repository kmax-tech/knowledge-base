import net from "net";
import fs from "fs";
import path from "path";
import type { Database } from "sqlite";
import { loadConfig } from "../../core/config.js";
import { getDbConnection, closeDb } from "../../core/db.js";
import {
  createMarkdownFile,
  reserveId,
} from "../../core/create-markdown.js";
import { scanAndStoreMarkdownIds } from "../../index/markdown-index.js";

interface CreateRequest {
  command: "create" | "create-id";
  title: string;
  handle?: string;
  dir?: string;
  /** File extension without the dot (default "md"); "qmd" for Quarto notes. */
  ext?: string;
  /** Slug appended to the filename stem: "erklaert" -> foo-erklaert.qmd */
  nameSuffix?: string;
  /** Frontmatter tags, e.g. ["erklaert"] — a note's own classification. */
  tags?: string[];
}

interface ReserveIdRequest {
  command: "reserve-id";
  title: string;
  handle?: string;
}

interface PingRequest {
  command: "ping";
}

type Request = CreateRequest | ReserveIdRequest | PingRequest;

interface CreateResponse {
  ok: true;
  id: string;
  filePath: string;
  content: string;
}

interface ReserveIdResponse {
  ok: true;
  id: string;
  header: Record<string, unknown>;
}

interface PongResponse {
  ok: true;
  pong: true;
}

interface ErrorResponse {
  ok: false;
  error: string;
}

type Response =
  | CreateResponse
  | ReserveIdResponse
  | PongResponse
  | ErrorResponse;

async function handleRequest(
  db: Database,
  rootDir: string,
  req: Request
): Promise<Response> {
  switch (req.command) {
    case "ping": {
      return { ok: true, pong: true };
    }
    case "create": {
      const outDir = req.dir || path.join(rootDir, "notes");
      const { id, filePath, content } = await createMarkdownFile(
        db,
        outDir,
        req.title,
        req.handle,
        req.tags,
        // Conditional spread, not `ext: req.ext`: with
        // exactOptionalPropertyTypes an explicit `undefined` is not the same
        // as an absent key, and only the absent key falls back to the default.
        {
          registerPath: true,
          ...(req.ext ? { ext: req.ext } : {}),
          ...(req.nameSuffix ? { nameSuffix: req.nameSuffix } : {}),
        }
      );
      return { ok: true, id, filePath, content };
    }
    case "create-id": {
      const outDir = req.dir || path.join(rootDir, "notes");
      const { id, filePath, content } = await createMarkdownFile(
        db,
        outDir,
        req.title,
        req.handle,
        req.tags,
        {
          registerPath: false,
          includeHeading: true,
          ...(req.ext ? { ext: req.ext } : {}),
          ...(req.nameSuffix ? { nameSuffix: req.nameSuffix } : {}),
        }
      );
      return { ok: true, id, filePath, content };
    }
    case "reserve-id": {
      const { id, header } = await reserveId(
        db,
        req.title,
        req.handle
      );
      return { ok: true, id, header };
    }
    default:
      return { ok: false, error: `Unknown command: ${(req as any).command}` };
  }
}

export async function serverCommand(socketPath?: string) {
  const config = await loadConfig();

  // Check if DB file exists before opening (opening creates it)
  const isNewDb = !fs.existsSync(config.dbPath);

  const db = await getDbConnection(config.dbPath);

  // Index existing markdown files on first run
  if (isNewDb) {
    console.log("No existing database found. Indexing markdown files...");
    await scanAndStoreMarkdownIds(config.rootDirs, db, config.ignore);
  }

  const sock = socketPath || "/tmp/noteweave.sock";

  // Remove stale socket file
  try {
    fs.unlinkSync(sock);
  } catch {}

  // allowHalfOpen keeps OUR writable side open after the client half-closes its
  // write side (SHUT_WR). Without it, Node auto-ends our side on the peer's FIN,
  // so an async handler (DB/file I/O) resolves too late and the reply is dropped.
  const server = net.createServer({ allowHalfOpen: true }, (conn) => {
    // A client may fully close the socket on stdin EOF (e.g. macOS `nc -U`)
    // before/while we reply. Swallow the resulting EPIPE/ECONNRESET so one
    // client can never crash the daemon.
    conn.on("error", () => {});

    let data = "";
    let handled = false;

    // Respond as soon as a COMPLETE JSON request has arrived — do not wait for
    // the connection's half-close. This makes the protocol work with clients
    // that send-then-fully-close (macOS nc) as well as half-closing ones.
    const tryHandle = async () => {
      if (handled) return;
      let req: Request;
      try {
        req = JSON.parse(data);
      } catch {
        return; // not a complete JSON object yet — wait for more data
      }
      handled = true;

      let response: Response;
      try {
        if (!req.command) {
          response = { ok: false, error: "Missing 'command'" };
        } else if (req.command !== "ping" && !(req as { title?: string }).title) {
          response = { ok: false, error: "Missing 'title'" };
        } else {
          response = await handleRequest(db, config.rootDir, req);
        }
      } catch (err: any) {
        response = { ok: false, error: err.message || String(err) };
      }

      if (conn.writable) conn.write(JSON.stringify(response));
      conn.end();
    };

    conn.on("data", (chunk) => {
      data += chunk.toString();
      void tryHandle();
    });
    conn.on("end", () => {
      void tryHandle();
    });
  });

  // Block until the daemon is shut down. Without this, serverCommand would
  // return as soon as the (event-driven) server starts listening, and main.ts's
  // `finally { closeDb() }` would close the DB out from under the live server —
  // leaving create/reserve-id failing with "Database is closed".
  await new Promise<never>(() => {
    server.listen(sock, () => {
      console.log(`Listening on ${sock}`);
    });

    const shutdown = async () => {
      server.close();
      try {
        fs.unlinkSync(sock);
      } catch {}
      await closeDb();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}
